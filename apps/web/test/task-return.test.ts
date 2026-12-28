import {test} from 'node:test';
import assert from 'node:assert/strict';
import {taskReturnHref} from '../src/document-actions.ts';
const query=(url:string)=>'?'+new URLSearchParams({'task-return':url});
test('links saved before a hostname move return to the same ticket on the current site',()=>{
 const previous='https://old.test',current='https://task.test',ticket='/tickets/AOS-41';
 assert.equal(taskReturnHref(current,query(previous+ticket)),null);
 assert.equal(taskReturnHref(current,query(previous+ticket),previous,current),current+ticket);
 assert.equal(taskReturnHref('https://another-company.test',query(previous+ticket),previous,current),null);
 assert.equal(taskReturnHref(current,query(previous+ticket),previous,''),null);
 assert.equal(taskReturnHref(current,query(current+ticket),'',''),current+ticket);
 for(const url of ['http://old.test'+ticket,'https://old.test.other.test'+ticket,previous+ticket+'?title=X',previous+ticket+'#details',previous+'/login','https://person@old.test'+ticket]){
   assert.equal(taskReturnHref(current,query(url),previous,current),null);
 }
});
test('context return accepts only the configured Task ticket route, with no private title',()=>{
 assert.equal(taskReturnHref('https://task.test',query('https://task.test/tickets/AOS-41')),'https://task.test/tickets/AOS-41');
 for(const url of ['https://other.test/tickets/AOS-41','javascript:alert(1)','https://task.test/login','https://task.test/tickets/AOS-41?title=private','https://task.test/tickets/AOS-41#private','https://user:secret@task.test/tickets/AOS-41'])assert.equal(taskReturnHref('https://task.test',query(url)),null);
 assert.equal(taskReturnHref('https://task.test',''),null);
 assert.equal(taskReturnHref('http://task.test',query('http://task.test/tickets/AOS-41')),null);
});
