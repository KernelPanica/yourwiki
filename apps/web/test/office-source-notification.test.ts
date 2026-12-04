import {test} from 'node:test';
import assert from 'node:assert/strict';
import {OfficeConnection} from '../src/office-connection.ts';
import {ApiError} from '../src/api.ts';
import {resumeSession} from '../src/session-fence.ts';
for(const mode of ['status','error'] as const)test('OnlyOffice keeps its dirty frame and flags a source conflict from '+mode,async()=>{
 resumeSession();const frame={postMessage(){}};
 const connection=new OfficeConnection({documentId:'doc',csrf:'csrf',language:'en',format:'docx',request:async url=>{
  if(url.endsWith('/office-opening'))return {engine:'onlyoffice',sessionId:'room',baseRevision:1,accessToken:'a'.repeat(43),expiresAt:Date.now()+60000,write:true,export:false,actionUrl:'https://office.test/editor?WOPISrc='+encodeURIComponent('https://wiki.test/wopi/files/room')};
  if(mode==='error')throw new ApiError('CONFLICT');
  return {sessionId:'room',documentId:'doc',recovery:false,changed:false,expired:false,write:false,export:false,errorCode:'PROVIDER_CONFLICT'};
 }});
 try{
  await connection.open();const bridge=connection.attach(frame);
  connection.receive({source:frame,origin:'https://office.test',data:{MessageId:'App_LoadingStatus',Values:{Status:'Document_Loaded'}}});
  connection.receive({source:frame,origin:'https://office.test',data:{MessageId:'Edit_Notification'}});
  assert.equal(bridge.snapshot().needsRecovery,true);
  await connection.check();assert.equal(connection.snapshot().sourceChanged,true);assert.equal(connection.snapshot().reloadRequested,undefined);
  assert.equal(connection.bridge,bridge);assert.equal(bridge.snapshot().needsRecovery,true);assert.equal(bridge.snapshot().phase,'conflict');assert.equal(bridge.snapshot().loaded,true);
 }finally{connection.dispose();}
});
