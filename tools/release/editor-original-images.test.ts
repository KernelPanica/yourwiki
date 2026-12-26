import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildApp} from '../../apps/server/src/app.ts';
import {createSession} from '../../apps/server/src/auth/sessions.ts';
import {openDatabase} from '../../apps/server/src/database.ts';
import {DocumentService} from '../../apps/server/src/documents.ts';
import {BlobStore} from '../../apps/server/src/storage/blobs.ts';
import {uploadEditorAttachment} from '../../apps/web/src/attachment-upload.ts';
import {rasterImage,rasterWithinLimit} from '../../apps/shared/raster-image.ts';

const fixtures=[['animated.gif','image/gif'],['animated.webp','image/webp'],['animated.png','image/png'],['wide.jpg','image/jpeg'],['sample.bmp','image/bmp']] as const;
test('both editor upload modes preserve raster bytes, names, formats, metadata and animation through authorized routes',async t=>{
 const root=await mkdtemp(join(tmpdir(),'wiki-original-images-')),db=(await openDatabase(':memory:')),storage=await BlobStore.open(root),origin='https://wiki.example.test';
 const app=(await buildApp({database:db,storage,publicUrl:origin}));
 const oldFetch=globalThis.fetch;
 t.after(async()=>{globalThis.fetch=oldFetch;await app.close();(await db.close());await rm(root,{recursive:true,force:true});});
 (await db.exec("INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('owner','owner','Owner','!','giga'),('stranger','stranger','Stranger','!','member'); INSERT INTO groups(id,name) VALUES('team','Team'); INSERT INTO memberships VALUES('owner','team');"));
 const {documentId}=await new DocumentService(db,storage).create({localOnly:true,userId:'owner',groupId:'team',parentId:null,title:'Images.md',format:'md'},(async function*(){yield Buffer.from('# Images');})());
 const session=(await createSession(db,'owner')),stranger=(await createSession(db,'stranger')),headers={origin,cookie:'yourwiki_v2_session='+session.token,'x-csrf-token':session.csrf};
 const base='/api/documents/'+documentId+'/attachments';
 globalThis.fetch=async(url,init)=>{
  const response=await app.inject({method:(init?.method??'GET') as 'GET'|'POST',url:String(url),headers:{...headers,...init?.headers},...(init?.body?{payload:JSON.parse(String(init.body))}:{})});
  return new Response(response.rawPayload,{status:response.statusCode,headers:{'content-type':String(response.headers['content-type'])}});
 };
 for(const [name,type] of fixtures){
  const bytes=await readFile(new URL('./fixtures/editor-images/'+name,import.meta.url));
  for(const imageOnly of [false,true]){
   const uploaded=await uploadEditorAttachment(new File([bytes],name,{type}),documentId,session.csrf,false,{imageOnly});
   assert.equal(uploaded.image,true);assert.ok(uploaded.url.endsWith('/image'));
   const row=(await db.prepare('SELECT name,content_type,size FROM content_attachments WHERE id=?').get(uploaded.id));
   assert.deepEqual(row,{name,content_type:type,size:bytes.length});
   for(const url of [uploaded.url,'/attachments/'+uploaded.id+'/']){
    const response=await app.inject({url,headers});assert.equal(response.statusCode,200,response.body);assert.deepEqual(response.rawPayload,bytes);assert.equal(response.headers['content-type'],type);assert.equal(response.headers['x-content-type-options'],'nosniff');assert.match(String(response.headers['content-security-policy']),/sandbox/);
    assert.equal((await app.inject({url})).statusCode,401);
    assert.equal((await app.inject({url,headers:{cookie:'yourwiki_v2_session='+stranger.token}})).statusCode,404);
   }
   const download=await app.inject({url:base+'/'+uploaded.id+'/content',headers});assert.deepEqual(download.rawPayload,bytes);
  }
 }
 const text=new File(['Keep this text'],'notes.txt',{type:'text/plain'}),uploaded=await uploadEditorAttachment(text,documentId,session.csrf);
 assert.equal(uploaded.image,false);assert.ok(uploaded.url.endsWith('/content'));
 assert.equal((await app.inject({url:uploaded.url,headers})).body,'Keep this text');
 await assert.rejects(uploadEditorAttachment(text,documentId,session.csrf,false,{imageOnly:true}),/not supported/);
 for(const [type,source] of [['image/svg+xml','<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'],['image/png','<html><script>alert(1)</script></html>']]){
  const response=await app.inject({method:'POST',url:base,headers,payload:{name:'active',contentType:type,data:Buffer.from(source!).toString('base64')}});assert.equal(response.statusCode,200,response.body);
  assert.equal((await app.inject({url:base+'/'+response.json().id+'/image',headers})).statusCode,404);
 }
 // A current configured byte limit applies before upload in both modes and on direct API calls.
 (await db.prepare('UPDATE administration_state SET image_limit_bytes=8 WHERE id=1').run());
 for(const imageOnly of [false,true])await assert.rejects(uploadEditorAttachment(text,documentId,session.csrf,false,{imageOnly}),/exceeds limit/);
 assert.equal((await app.inject({method:'POST',url:base,headers,payload:{name:'over.txt',contentType:'text/plain',data:Buffer.from('123456789').toString('base64')}})).statusCode,413);
 (await db.prepare('UPDATE administration_state SET image_limit_bytes=10485760 WHERE id=1').run());
 const png=await readFile(new URL('./fixtures/editor-images/animated.png',import.meta.url));png.writeUInt32BE(8001,16);png.writeUInt32BE(5000,20);
 for(const imageOnly of [false,true])await assert.rejects(uploadEditorAttachment(new File([png],'huge.png',{type:'image/png'}),documentId,session.csrf,false,{imageOnly}),/too large/);
 assert.equal((await app.inject({method:'POST',url:base,headers,payload:{name:'huge.png',contentType:'image/png',data:png.toString('base64')}})).statusCode,413);
});

test('raster inspection bounds dimensions and refuses active, truncated and zero-size input',async()=>{
 for(const [name,type] of fixtures){const data=await readFile(new URL('./fixtures/editor-images/'+name,import.meta.url));const image=rasterImage(data);assert.equal(image?.contentType,type);assert.ok(image&&rasterWithinLimit(image));assert.equal(rasterImage(data.subarray(0,4)),null);}
 assert.equal(rasterWithinLimit({contentType:'image/png',width:8000,height:5000}),true);
 assert.equal(rasterWithinLimit({contentType:'image/png',width:8001,height:5000}),false);
 assert.equal(rasterWithinLimit({contentType:'image/gif',width:0,height:2}),false);
 assert.equal(rasterImage(Buffer.from('<svg onload="alert(1)"/>')),null);
});


test('all supported raster dimension headers enforce the same 40MP boundary',()=>{
 const gif=Buffer.alloc(10);gif.write('GIF89a');
 const png=Buffer.alloc(24);Buffer.from([137,80,78,71,13,10,26,10]).copy(png);png.write('IHDR',12);
 const jpeg=Buffer.from([0xff,0xd8,0xff,0xc0,0,8,8,0,0,0,0,3]);
 const webp=Buffer.alloc(30);webp.write('RIFF');webp.writeUInt32LE(22,4);webp.write('WEBPVP8X',8);webp.writeUInt32LE(10,16);
 const bmp=Buffer.alloc(54);bmp.write('BM');bmp.writeUInt32LE(40,14);
 const inputs=[
  {bytes:png,set:(w:number,h:number)=>{png.writeUInt32BE(w,16);png.writeUInt32BE(h,20);}},
  {bytes:gif,set:(w:number,h:number)=>{gif.writeUInt16LE(w,6);gif.writeUInt16LE(h,8);}},
  {bytes:jpeg,set:(w:number,h:number)=>{jpeg.writeUInt16BE(w,9);jpeg.writeUInt16BE(h,7);}},
  {bytes:webp,set:(w:number,h:number)=>{webp.writeUIntLE(w-1,24,3);webp.writeUIntLE(h-1,27,3);}},
  {bytes:bmp,set:(w:number,h:number)=>{bmp.writeInt32LE(w,18);bmp.writeInt32LE(h,22);}},
 ];
 for(const input of inputs){
  input.set(8000,5000);const boundary=rasterImage(input.bytes);assert.ok(boundary);assert.equal(rasterWithinLimit(boundary),true);
  input.set(8001,5000);const over=rasterImage(input.bytes);assert.ok(over);assert.equal(rasterWithinLimit(over),false);
 }
});
