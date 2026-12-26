import {asyncSqlite} from '../../apps/server/src/sqlite-async.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {Administration} from '../../apps/server/src/administration/service.ts';
import {AccessService} from '../../apps/server/src/access.ts';
import {FolderMoves} from '../../apps/server/src/administration/folder-move.ts';
import {documentSourceVisible} from '../../apps/server/src/document-visibility.ts';
import {PostgresDatabase} from '../../apps/server/src/postgres/runtime.ts';
import type {Database} from '../../apps/server/src/database.ts';

const require=createRequire(new URL('../../apps/server/package.json',import.meta.url));
const Sqlite=require('better-sqlite3');
const policy=JSON.stringify({
  owner:{read:true,write:true},group:{read:true,write:true},everyone:{read:true,write:false},
});
for (const dialect of ['sqlite','postgres']) test(dialect+' library sibling query count stays bounded and permission decisions match existing services',{
  skip:dialect==='postgres'&&!process.env.YOURWIKI_TEST_PROVIDER_POSTGRES_URL,
},async ()=>{
  const raw=dialect==='postgres'?new PostgresDatabase(process.env.YOURWIKI_TEST_PROVIDER_POSTGRES_URL!):asyncSqlite(new Sqlite(':memory:'));
  const db=raw as Database;
  try {
    const temp=dialect==='postgres'?'TEMPORARY ':'';
    for (const columns of [
      'app_state(id bigint PRIMARY KEY,acl_epoch bigint,default_policy text,export_disabled bigint)',
      'users(id text PRIMARY KEY,active bigint,admin_role text)',
      'memberships(user_id text,group_id text)',
      'yourspace_registrations(user_id text)',
      'resources(id text PRIMARY KEY,kind text,parent_id text,owner_id text,group_id text,policy text,group_policies text,user_policies text,inherit_permissions bigint,export_disabled bigint,trashed bigint)',
      'folder_names(resource_id text,name text)',
      'provider_google_folders(resource_id text,title text)',
      'documents(id text,title text,format text,local_revision bigint,published_revision bigint)',
      'dashboard_local_file(document_id text,previous_document_id text)',
      'provider_connections(id text,enabled bigint)',
      'provider_source_bindings(document_id text,connection_id text,confirmed_revision bigint,fingerprint text,reference text)'
      ,'rclone_drive_entries(connection_id text,reference text,metadata text)',
      'provider_mounts(connection_id text,folder_id text)',
      'rclone_cutovers(connection_id text)',
      'rclone_native_migrations(document_id text,connection_id text,original_reference text)',
      'rclone_cutover_exclusions(connection_id text,original_reference text)',
    ]) (await db.exec('CREATE '+temp+'TABLE '+columns));
    (await db.prepare('INSERT INTO app_state VALUES(1,1,?,0)').run(policy));
    (await db.exec("INSERT INTO users VALUES('admin',1,'giga'),('member',1,'member'),('other',1,'member');INSERT INTO memberships VALUES('member','team')"));
    (await db.prepare('INSERT INTO resources VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(
      'parent','folder',null,'admin','team',policy,'{}','{}',0,0,0,
    ));
    (await db.prepare('INSERT INTO folder_names VALUES(?,?)').run('parent','Parent'));
    (await db.exec("INSERT INTO provider_connections VALUES('provider',1);INSERT INTO provider_mounts VALUES('provider','item-002')"));
    const add=async (i:number)=>{
      const id='item-'+String(i).padStart(3,'0');
      const kind=i<3?'folder':'document';
      const overrides=i===1?JSON.stringify({member:{read:false,write:false}}):'{}';
      const owner=i===4?'member':'other';
      (await db.prepare('INSERT INTO resources VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(id,kind,'parent',owner,'team',policy,'{}',overrides,1,0,0));
      if(kind==='folder') (await db.prepare('INSERT INTO folder_names VALUES(?,?)').run(id,'Folder '+i));
      else {
        const published=i===3||i===4||i===5?null:1;
        (await db.prepare('INSERT INTO documents VALUES(?,?,?,?,?)').run(id,'Document '+i,'md',1,published));
        if(i===5) (await db.prepare('INSERT INTO provider_source_bindings(document_id,connection_id,confirmed_revision,fingerprint) VALUES(?,?,?,?)').run(id,'provider',1,'regular'));
        if(i===6){
          (await db.prepare('INSERT INTO provider_source_bindings(document_id,connection_id,confirmed_revision,fingerprint) VALUES(?,?,?,?)').run(id,'provider',1,'["rclone-drive-native-v1","x"]'));
          (await db.prepare('INSERT INTO rclone_cutovers VALUES(?)').run('provider'));
        }
      }
    };
    for(let i=0;i<13;i++)(await add(i));
    const count={selects:0};
    const wrapped=new Proxy(db,{
      get(target,key){
        if(key==='prepare')return (sql:string)=>{
          const stmt=target.prepare(sql);
          if(!/^\s*(?:SELECT|WITH)\b/i.test(sql))return stmt;
          return new Proxy(stmt,{get(statement,method){
            const value=Reflect.get(statement,method,statement);
            if(typeof value==='function'&&['get','all','iterate'].includes(String(method)))
              return (...args:unknown[])=>{count.selects++;return value.apply(statement,args);};
            return typeof value==='function'?value.bind(statement):value;
          }});
        };
        const value=Reflect.get(target,key,target);
        return typeof value==='function'?value.bind(target):value;
      },
    }) as Database;
    const run=async (actor:string)=>{
      count.selects=0;
      const result=(await new Administration(wrapped).library(actor,'parent'));
      const selects=count.selects;
      const access=new AccessService(db),moves=new FolderMoves(db);
      const all=(await db.prepare('SELECT r.id,r.kind,r.parent_id AS "parentId",d.published_revision AS "publishedRevision" FROM resources r LEFT JOIN documents d ON d.id=r.id WHERE r.parent_id=? ORDER BY r.kind,r.id').all('parent')) as {id:string;kind:string;parentId:string;publishedRevision:number|null}[];
      const expected=(await (async()=>{const out=[];for(const value of (await (async()=>{const out=[];for(const [i,v] of all.entries()){const yes=await (async row=>(await access.allows(actor,row.id,'read'))&&(row.kind==='folder'||(await documentSourceVisible(db,actor,row.id,row.publishedRevision))))(v,i);if(yes)out.push(v);}return out;})()))out.push(await (async row=>({id:row.id,canWrite:(await access.allows(actor,row.id,'write')),canMove:(await moves.canMove(actor,{id:row.id,parent_id:row.parentId}))}))(value));return out;})());
      assert.deepEqual(result.items.map((row:any)=>({id:row.id,canWrite:row.canWrite,canMove:row.canMove})),expected);
      return {result,selects};
    };
    const first=(await run('member')),adminFirst=(await run('admin'));
    assert.equal(first.result.canCreate,true);
    assert.deepEqual(first.result.breadcrumbs,[{id:'parent',title:'Parent'}]);
    assert.ok(!first.result.items.some((x:any)=>x.id==='item-001'),'personal deny');
    assert.ok(!first.result.items.some((x:any)=>x.id==='item-003'),'unpublished draft belongs to another user');
    assert.ok(first.result.items.some((x:any)=>x.id==='item-004'),'owner can see unpublished draft');
    assert.ok(first.result.items.some((x:any)=>x.id==='item-005'),'confirmed provider draft visible');
    assert.ok(!first.result.items.some((x:any)=>x.id==='item-006'),'cutover hides native item');
    assert.equal(first.result.items.find((x:any)=>x.id==='item-002').canMove,false,'mount cannot move');
    assert.ok(adminFirst.result.items.some((x:any)=>x.id==='item-003'),'admin can see unpublished draft');
    assert.ok(!adminFirst.result.items.some((x:any)=>x.id==='item-006'),'cutover also applies to admins');
    for(let i=13;i<35;i++)(await add(i));
    const larger=(await run('member')),adminLarger=(await run('admin'));
    for(const [label,a,b] of [['member',first,larger],['admin',adminFirst,adminLarger]] as const) {
      assert.ok(a.selects<=20 && b.selects<=20,label+' query budget: '+a.selects+' / '+b.selects);
      assert.ok(b.selects-a.selects<=2,label+' queries grow with sibling count: '+a.selects+' / '+b.selects);
    }
    console.log(dialect+' library SELECTs member '+first.selects+'/'+larger.selects+', admin '+adminFirst.selects+'/'+adminLarger.selects);
  } finally {raw.close();}
});
