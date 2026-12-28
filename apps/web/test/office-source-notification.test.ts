import {test} from 'node:test';
import assert from 'node:assert/strict';
import {OfficeConnection} from '../src/office-connection.ts';
import {ApiError} from '../src/api.ts';
import {resumeSession} from '../src/session-fence.ts';
import {OfficeBridge} from '../src/office-bridge.ts';
import {officePresentation} from '../src/office-presentation.ts';
import {officeLabels} from '../src/office-i18n.ts';
test('OnlyOffice edit warnings survive forged success, clean messages and room updates',()=>{
 const frame={postMessage(){}};
 const bridge=new OfficeBridge({engine:'onlyoffice',origin:'https://office.test',frame,write:true,exportAllowed:false,exportFormat:'docx'});
 const send=(MessageId:string,Values={})=>bridge.receive({source:frame,origin:'https://office.test',data:{MessageId,Values}});
 send('App_LoadingStatus',{Status:'Document_Loaded'});
 assert.equal(bridge.receive({source:{},origin:'https://office.test',data:{MessageId:'Edit_Notification'}}),false);
 send('Edit_Notification');
 for(const message of ['Action_Save_Resp','Doc_ModifiedStatus']){
  send(message,{Success:true,Modified:false});
  assert.equal(bridge.snapshot().needsRecovery,true);
 }
 assert.equal(bridge.acceptProof({state:'saved',delivery:'local',revision:2,currentRevision:2,operationId:'someone-else'}),'invalid');
 bridge.status({changed:false,expired:false,write:true,export:false,errorCode:null,localRevision:2});
 assert.equal(bridge.snapshot().needsRecovery,true);
 assert.equal(bridge.snapshot().localRevision,null);
 assert.equal(officePresentation({phase:'open'},bridge.snapshot(),'onlyoffice').status,'editorSaveStatus');
 send('Edit_Notification');
 assert.equal(bridge.snapshot().needsRecovery,true);
 bridge.dispose();
});
test('OnlyOffice presentation does not claim either unsaved bytes or host save success',()=>{
 for(const phase of ['modified','saved'] as const){
  assert.equal(officePresentation({phase:'open'},{loaded:true,saving:false,phase,needsRecovery:phase==='modified'},'onlyoffice').status,'editorSaveStatus');
 }
 assert.equal(officePresentation({phase:'open'},{loaded:true,saving:false,phase:'modified',needsRecovery:true},'collabora').status,'modified');
 assert.equal(officePresentation({phase:'open'},{loaded:true,saving:false,phase:'conflict',needsRecovery:true},'onlyoffice').status,'stopped');
 for(const labels of Object.values(officeLabels)){
  assert.ok(labels.editorSaveStatus);assert.ok(labels.editorSaveHelp);
 }
});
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
