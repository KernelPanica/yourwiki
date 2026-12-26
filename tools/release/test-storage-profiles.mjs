import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdtemp, mkdir, readdir, readFile, rm, symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {storageSelection, storageTypes} from '../../apps/web/storage-profile.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'wiki-profile-'));
try {
  await symlink(join(root,'apps/server/node_modules'),join(temp,'node_modules'),'dir');
  assert.throws(() => storageSelection('smb,smb'));
  assert.throws(() => storageSelection('unknown'));
  for (const [index, providers] of [...storageTypes, 'smb,sftp', 'google'].entries()) {
    const transport = index === storageTypes.length + 1 ? 'rclone' : 'api';
    const profileRoot = join(temp,'profile-'+index);
    await mkdir(profileRoot);
    await symlink(join(root,'apps/shared'),join(profileRoot,'shared'),'dir');
    const stage = join(profileRoot,'server/src');
    const names = storageSelection(providers);
    execFileSync(process.execPath,[join(root,'tools/install-storage.mjs'),join(root,'apps/server/src'),stage,providers,transport]);
    await symlink(join(root,'apps/server/vendor'),join(profileRoot,'server/vendor'),'dir');
    const dir = join(stage,'providers');
    assert.deepEqual((await readdir(join(dir,'drivers'))).sort(),names.map(p=>p+'.ts'));
    assert.equal(existsSync(join(stage,'rclone/manager-main.ts')),transport === 'rclone');
    assert.equal(existsSync(join(dir,'google-connect.ts')),names.includes('google'));
    assert.equal(existsSync(join(dir,'network-adapter.ts')),names.some(name=>['sftp','smb'].includes(name)));
    assert(!(await readdir(dir)).some(name=>name.endsWith('.py')));
    const {installedDrivers} = await import(pathToFileURL(join(dir,'installed-storage.ts')));
    assert.deepEqual(Object.keys(installedDrivers).sort(),names);
    await import(pathToFileURL(join(stage,'configured-app.ts')));
    if (!names.includes('google')) {
      const {GoogleOriginals,queueGoogleStorageExport}=await import(pathToFileURL(join(dir,'optional-provider-features.ts')));
      // A Promise<boolean> must be resolved before the disabled hook authorizes a read.
      const originals=new GoogleOriginals({});
      originals.access={allows:async()=>false};
      await assert.rejects(()=>originals.describe('user','document'),error=>error.code==='NOT_FOUND');
      originals.access={allows:async()=>true};
      assert.deepEqual(await originals.describe('user','document'),{available:false,reason:'provider_not_installed'});
      const lookups=[];
      const db={prepare(sql){return {async get(id){
        lookups.push(id);
        return sql.includes('SELECT parent_id')?{parent_id:'parent'}:{provider:'google'};
      }}}};
      await assert.rejects(()=>queueGoogleStorageExport(db,'document','user'),error=>error.code==='PROVIDER_CONFIG_CHANGED');
      assert.deepEqual(lookups,['document','parent']);
      const main=await readFile(join(dir,'worker-main.ts'),'utf8');
      assert(main.includes('await openWorkspaceDatabase('));
      assert(main.includes('await db.close()'));
    }
    if (names.includes('google') && transport === 'api') {
      const main=await readFile(join(dir,'worker-main.ts'),'utf8');
      assert(main.includes('const tasks=[loop];'));
      assert(!main.includes('OriginalCacheWorker'));
    }
    if (!names.includes('local')) {
      const {LocalAdapter,localReference}=await import(pathToFileURL(join(dir,'local-disabled.ts')));
      await assert.rejects(()=>LocalAdapter.open('/synthetic'),/STORAGE_PROFILE_UNAVAILABLE/);
      assert.throws(()=>localReference('synthetic'),/STORAGE_PROFILE_UNAVAILABLE/);
    }

    if (providers === 'github' || providers === 'onedrive') {
      // The tests control every provider response and never contact an external account.
      const user = {login:'fixture',type:'User'};
      const github = {
        '/user':user, '/repos/fixture/test':{private:true,owner:user},
        '/repos/fixture/test/collaborators':[user],
        '/repos/fixture/test/git/trees/main':{tree:[{type:'blob',mode:'100644',path:'sample.md',size:3}]}
      };
      const graph = {
        '/v1.0/me/drive':{owner:{user:{id:'fixture'}}},
        '/v1.0/me/drive/items/root':{id:'root',folder:{}},
        '/v1.0/me/drive/items/root/permissions':{value:[{grantedToV2:{user:{id:'fixture'}}}]},
        '/v1.0/me/drive/items/root/children':{value:[{name:'sample.md',size:3,file:{}}]}
      };
      const responses = providers === 'github' ? github : graph;
      const config = providers === 'github' ? {repository:'fixture/test',branch:'main',token:'synthetic'} : {root:'root',access_token:'synthetic'};
      const originalFetch = globalThis.fetch;
      globalThis.fetch = async (url) => {
        const {pathname,hostname} = new URL(url);
        assert.equal(hostname,providers === 'github' ? 'api.github.com' : 'graph.microsoft.com');
        assert(Object.hasOwn(responses,pathname),pathname);
        return Response.json(responses[pathname]);
      };
      try {
        const driver=await installedDrivers[providers].open({config});
        try {assert.deepEqual(await driver.list('',{check:()=>{}}),[{reference:'sample.md',name:'sample.md',kind:'file',size:3}]);}
        finally {await driver.close();}
      } finally {globalThis.fetch=originalFetch;}
    }
    if (providers === 'google' && transport === 'api') {
      const {openDatabase}=await import(pathToFileURL(join(stage,'database.ts')));
      const dbPath=join(temp,'drive.sqlite3'),db=(await openDatabase(dbPath));
      (await db.prepare('INSERT INTO provider_connections(id,provider,label,encrypted_config,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('drive','google','test','placeholder',1,1));
      (await db.prepare('INSERT INTO rclone_drive_mounts(connection_id,binary_path,config_path,mount_path,staging_path) VALUES(?,?,?,?,?)').run('drive','a','b','c','d'));
      (await db.close());
      await assert.rejects(async ()=>(await openDatabase(dbPath)),/requires the Google Drive rclone transport/);
    }
    if (providers === 'local') {
      const storage = join(temp,'files');
      await mkdir(storage);
      const driver = await installedDrivers.local.open({config:{root:storage}});
      try {
        const bytes = Buffer.from('synthetic test document');
        const check = () => {};
        const target = {size:bytes.length,digest:createHash('sha256').update(bytes).digest('hex')};
        await driver.create({operationId:randomUUID(),reference:'sample.md',target,source:(async function*(){yield bytes;})(),check});
        assert.equal((await driver.list('',{check}))[0].name,'sample.md');
        const result = await driver.read('sample.md',{check}), chunks=[];
        for await (const chunk of result.bytes) chunks.push(chunk);
        assert.deepEqual(Buffer.concat(chunks),bytes);
      } finally {await driver.close();}
      const {openDatabase}=await import(pathToFileURL(join(stage,'database.ts')));
      const dbPath=join(temp,'workspace.sqlite3');
      const db=(await openDatabase(dbPath));
      (await db.prepare('INSERT INTO provider_connections(id,provider,label,encrypted_config,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('remote','sftp','test','placeholder',1,1));
      (await db.close());
      const before=await readFile(dbPath);
      await assert.rejects(async ()=>(await openDatabase(dbPath)),/drivers required.*sftp/);
      assert.deepEqual(await readFile(dbPath),before);
    }
    console.log(providers,transport,'OK');
  }
} finally {await rm(temp,{recursive:true,force:true});}
