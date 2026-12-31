import {test} from 'node:test';
import assert from 'node:assert/strict';
import {taskDocumentHref,taskReturnHref} from '../src/document-actions.ts';
const query=(url:string)=>'?'+new URLSearchParams({'task-return':url});
test('links saved before a hostname move return to the same ticket on the current site',()=>{
 const previous='https://old.test',current='https://task.test',ticket='/tickets/AOS-41';
 assert.equal(taskReturnHref(current,query(previous+ticket)),null);
 assert.equal(taskReturnHref(current,query(previous+ticket),previous,current),current+ticket);
 const nav='?tab=comments#comment-15';
 assert.equal(taskReturnHref(current,query(previous+ticket+nav),previous,current),current+ticket+nav);
 assert.equal(taskReturnHref(current,query(current+ticket+nav)),current+ticket+nav);
 assert.equal(taskReturnHref(current,query(previous+ticket+'?tab=comments&title=X#comment-15'),previous,current),null);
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

test('runtime installation metadata migrates only the explicitly configured old origin',async t=>{
 const {configuredTaskReturnHref}=await import('../src/document-actions.ts');
 const previous='https://old-task.team.test',current='https://task.team.test';
 const query=(url:string)=>'?'+new URLSearchParams({'task-return':url});
 const anchor={href:current+'/',hidden:false,getAttribute:()=>null,closest:()=>null};
 const metadata:Record<string,string>={previous,current};
 Object.defineProperty(globalThis,'document',{configurable:true,value:{querySelector:(selector:string)=>selector.startsWith('.appswitch')?anchor:{content:metadata[selector.includes('previous')?'previous':'current']}} as any});
 t.after(()=>Reflect.deleteProperty(globalThis,'document'));
 assert.equal(configuredTaskReturnHref(query(previous+'/tickets/TEAM-1')),current+'/tickets/TEAM-1');
 assert.equal(configuredTaskReturnHref(query('https://other-team.test/tickets/TEAM-1')),null);
 metadata.previous='';assert.equal(configuredTaskReturnHref(query(previous+'/tickets/TEAM-1')),null);
 anchor.href='https://another-company.test/';metadata.previous=previous;assert.equal(configuredTaskReturnHref(query(previous+'/tickets/TEAM-1')),null);
});

test('folder and file links use canonical Wiki resource IDs, independent of title and location',()=>{
 for(const kind of ['folder','document'] as const){
  const href=taskDocumentHref('https://task.test/?q=name#fragment','https://wiki.test','ref_23',kind);
  assert.ok(href);
  const target=new URL(href);
  assert.equal(target.pathname,'/link-document');
  assert.equal(target.hash,'');
  assert.deepEqual([...target.searchParams],[['url','https://wiki.test/'+kind+'s/ref_23']]);
 }
 assert.equal(taskDocumentHref('https://person@task.test','https://wiki.test','a','folder'),null);
});
