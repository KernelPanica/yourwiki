import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from './node_modules/pg/lib/index.js';
import {PostgresDocumentMetadata,MetadataError} from '../../apps/server/src/postgres/document-metadata.ts';
const url=process.env.YOURWIKI_TEST_POSTGRES_URL;
test('native PG metadata enforces ACLs, atomic create, concurrent revision checks and hierarchy', {skip:!url},async()=>{
 const pool=new pg.Pool({connectionString:url,max:5});
 const repo=new PostgresDocumentMetadata(pool);
 try{
  await pool.query("INSERT INTO users(id,username,display_name,password_hash) VALUES('md-owner','md-owner','Owner','!'),('md-reader','md-reader','Reader','!'),('md-outsider','md-outsider','Outsider','!');INSERT INTO groups(id,name) VALUES('md-team','Metadata');INSERT INTO memberships VALUES('md-owner','md-team'),('md-reader','md-team')");
  const created=await repo.create({userId:'md-owner',groupId:'md-team',parentId:null,title:'Original title',format:'md'});
  assert.equal(created.local_revision,'0');assert.equal(created.metadata_revision,'1');
  assert.equal((await repo.get('md-reader',created.id))?.title,'Original title');
  assert.equal(await repo.get('md-outsider',created.id),null);
  await assert.rejects(repo.rename('md-reader',created.id,'Denied','1'),(error:unknown)=>error instanceof MetadataError&&error.code==='ACCESS_DENIED');
  const acl=await repo.setPersonalRule('md-owner',created.id,'md-reader',{read:true,write:true},'1');assert.equal(acl,'2');
  const attempts=await Promise.allSettled([
   repo.rename('md-reader',created.id,'First concurrent title','1'),
   repo.rename('md-reader',created.id,'Second concurrent title','1'),
  ]);
  assert.equal(attempts.filter(result=>result.status==='fulfilled').length,1);
  const rejected=attempts.find(result=>result.status==='rejected');assert.equal(rejected?.status==='rejected'&&rejected.reason.code,'CONFLICT');
  assert.equal((await repo.get('md-owner',created.id))?.metadata_revision,'2');
  await repo.setPersonalRule('md-owner',created.id,'md-reader',{visible:false},'2');
  assert.equal(await repo.get('md-reader',created.id),null);
  await assert.rejects(repo.rename('md-reader',created.id,'After revocation','2'),(error:unknown)=>error instanceof MetadataError&&error.code==='ACCESS_DENIED');
  await assert.rejects(repo.setPersonalRule('md-outsider',created.id,'md-outsider',{write:true},'3'),(error:unknown)=>error instanceof MetadataError&&error.code==='ACCESS_DENIED');
  const before=await pool.query('SELECT count(*) n FROM resources');
  await assert.rejects(repo.create({userId:'md-outsider',groupId:'md-team',parentId:null,title:'Unauthorized','format':'md'}));
  assert.equal((await pool.query('SELECT count(*) n FROM resources')).rows[0].n,before.rows[0].n);
  await pool.query("INSERT INTO resources(id,kind,owner_id,group_id) VALUES('folder-a','folder','md-owner','md-team'),('folder-b','folder','md-owner','md-team')");
  const nested = await repo.create({userId:'md-owner',groupId:'unused',parentId:'folder-a',title:'Nested',format:'md'});
  assert.equal((await pool.query('SELECT group_id FROM resources WHERE id=$1',[nested.id])).rows[0].group_id,'md-team');
  await assert.rejects(repo.create({userId:'md-reader',groupId:'md-team',parentId:'folder-a',title:'Denied',format:'md'}),
    (error:unknown)=>error instanceof MetadataError&&error.code==='ACCESS_DENIED');
  const moves=await Promise.allSettled([
   pool.query("UPDATE resources SET parent_id='folder-b' WHERE id='folder-a'"),
   pool.query("UPDATE resources SET parent_id='folder-a' WHERE id='folder-b'"),
  ]);
  assert.equal(moves.filter(result=>result.status==='fulfilled').length,1);
  assert.equal(moves.filter(result=>result.status==='rejected').length,1);
  const cycle=moves.find(result=>result.status==='rejected');assert.equal(cycle?.status==='rejected'&&cycle.reason.code,'23514');
  const nesting=(await pool.query("SELECT id,parent_id FROM resources WHERE id IN('folder-a','folder-b')")).rows;
  assert.equal(nesting.filter(row=>row.parent_id===null).length,1);
 }finally{await pool.end();}
});
