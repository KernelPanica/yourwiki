import assert from 'node:assert/strict';
import {test} from 'node:test';
import {OfficeBridge} from '../src/office-bridge.ts';

test('office frame protocol rejects non-object payloads and still accepts valid trusted-frame events',()=>{
  const messages:{message:string;origin:string}[]=[],frame={postMessage(message:string,origin:string){messages.push({message,origin});}};
  const bridge=new OfficeBridge({origin:'https://office.example',frame,write:true,exportAllowed:true,exportFormat:'docx'});
  for(const data of [null,false,1,[],['App_LoadingStatus'],'null','[]','bad-json'])assert.equal(bridge.receive({source:frame,origin:'https://office.example',data}),false);
  const data={MessageId:'App_LoadingStatus',Values:{Status:'Document_Loaded'}};
  assert.equal(bridge.receive({source:{},origin:'https://office.example',data}),false);
  assert.equal(bridge.receive({source:frame,origin:'https://elsewhere.example',data}),false);
  assert.equal(bridge.receive({source:frame,origin:'https://office.example',data}),true);
  assert.equal(bridge.snapshot().phase,'ready');
  assert.equal(messages.length,1);
  assert.equal(messages[0]!.origin,'https://office.example');
  assert.equal(bridge.status([]),false);
  assert.equal(bridge.status({changed:false,expired:false,write:true,export:true,errorCode:null}),true);
});
