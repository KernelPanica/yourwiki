import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fileCreateFormats,fileCreateRequest} from '../src/content-parity/file-create-request.ts';

test('all selectable file formats route to their existing creation APIs',()=>{
 for(const format of fileCreateFormats){
  const request=fileCreateRequest(format,'  Planning  ',null,'editors');
  assert.equal(request.path,format==='md'?'/api/text-documents':['canvas','drawio'].includes(format)?'/api/graphs':'/api/office/documents');
  assert.equal(request.body.title,'Planning.'+format);
  assert.equal(request.body.parentId,null);
  assert.equal(request.body.groupId,'editors');
  if(format==='md')assert.ok(!('format' in request.body));else assert.equal(request.body.format,format);
 }
});
test('creation preserves an existing case-insensitive extension and inherits folder permissions',()=>{
 assert.deepEqual(fileCreateRequest('docx','  Plan.DOCX  ','folder','ignored'),{
  path:'/api/office/documents',body:{title:'Plan.DOCX',parentId:'folder',format:'docx'},
 });
 assert.equal(fileCreateRequest('md','release.v1',null,'group').body.title,'release.v1.md');
 assert.throws(()=>fileCreateRequest('md','  ',null),/required/);
});
