import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {ApiError} from '../../apps/web/src/api.ts';
import {ProviderOperationClient,operationOpenBoundary,parseOperationEvent,type OperationTimelineAnchor} from '../../apps/web/src/provider-operation-client.ts';
import {resumeSession,blockSession} from '../../apps/web/src/session-fence.ts';

const documentId='document',serverTime=1700000000000,limits={maxPageSize:100,retention:'no-automatic-expiry'};
const anchor:OperationTimelineAnchor={value:{seed:'private-seed',cursor:'10',serverTime,expiresAt:serverTime+86400000},receivedAt:100};
const delivery=(cursor:string,time:number,state='pending')=>({cursor,documentId,serverTime:time,kind:'delivery',status:{documentId,kind:'source',state,localRevision:2,providerRevision:1,operationId:null,errorCode:null}});
const sync=(cursor:string,time:number)=>({cursor,documentId,serverTime:time,kind:'sync',status:{documentId,kind:'incoming',state:'idle',localRevision:2,providerRevision:1,snapshotId:null,errorCode:null}});
const action=(cursor:string,time:number)=>({cursor,documentId,serverTime:time,kind:'action',status:{requestId:'00000000-0000-4000-8000-000000000001',documentId,action:'check',state:'done',errorCode:null}});
const opened={cursor:'opened-cursor',serverTime,limits};
const page=(items:unknown[],nextCursor='next-cursor',hasMore=false)=>({items,nextCursor,hasMore,serverTime:serverTime+5000,limits});
async function until(check:()=>boolean){for(let i=0;i<300;i++){if(check())return;await delay(2);}assert.fail('Timed out waiting for timeline state');}
function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>resolve=r);return {promise,resolve};}

test('lost admission retries the exact opening boundary, catches up pages and deduplicates chronological events',async()=>{
 resumeSession();const requests:{url:string;init?:RequestInit}[]=[],events=[delivery('11',serverTime+110),sync('12',serverTime+120),action('13',serverTime+130)];let admissions=0,reads=0;
 const client=new ProviderOperationClient({documentId,csrf:'csrf',anchor,openedAt:200,pollMs:60000,request:async(url,init)=>{
  requests.push({url,init});if(url.endsWith('/open')){if(++admissions===1)throw new Error('Lost open response');return opened;}
  reads++;return reads===1?page([events[0],events[1]],'page-two',true):page([events[1],events[2]],'caught-up');
 }});
 try{
  client.start();await until(()=>client.snapshot().phase==='reconnecting');client.refresh();await until(()=>client.snapshot().phase==='live'&&!client.snapshot().busy);
  assert.deepEqual(client.snapshot().entries.map(e=>e.cursor),['11','12','13']);assert.deepEqual(client.snapshot().entries.map(e=>e.serverTime),events.map(e=>e.serverTime));
  const posts=requests.filter(r=>r.init?.method==='POST');assert.equal(posts.length,2);assert.equal(posts[0]!.init?.body,posts[1]!.init?.body);assert.deepEqual(JSON.parse(String(posts[0]!.init?.body)),{seed:'private-seed',since:serverTime+100});
  assert.ok(requests.some(r=>r.url.includes('cursor=page-two')));assert.ok(posts.every(r=>r.url.endsWith('/operations/open')));
 }finally{client.dispose();}
});

test('panel opened offline retains its cutoff while initial admission never reaches the server',async()=>{
 resumeSession();let online=false,calls=0;const target=new EventTarget(),since=serverTime+100;
 const client=new ProviderOperationClient({documentId,csrf:'csrf',anchor,openedAt:200,pollMs:60000,online:()=>online,events:target,request:async(url,init)=>{
  calls++;if(url.endsWith('/open')){assert.equal(JSON.parse(String(init?.body)).since,since);return opened;}
  return page([delivery('11',since+1),action('12',since+2)]);
 }});
 try{client.start();await until(()=>client.snapshot().phase==='reconnecting');assert.equal(calls,0);online=true;target.dispatchEvent(new Event('online'));await until(()=>client.snapshot().entries.length===2);assert.deepEqual(client.snapshot().entries.map(e=>e.serverTime),[since+1,since+2]);}
 finally{client.dispose();}
});

test('disconnect after a page resumes from its last cursor without resetting history or replaying operations',async()=>{
 resumeSession();let reads=0,posts=0;const cursors:string[]=[];
 const client=new ProviderOperationClient({documentId,csrf:'csrf',anchor,openedAt:200,pollMs:60000,request:async(url)=>{
  if(url.endsWith('/open')){posts++;return opened;}cursors.push(new URL(url,'https://wiki.test').searchParams.get('cursor')!);reads++;
  if(reads===1)return page([delivery('11',serverTime+110)],'after-first',true);if(reads===2)throw new Error('Disconnected');return page([sync('12',serverTime+120)],'after-second');
 }});
 try{client.start();await until(()=>client.snapshot().phase==='reconnecting');assert.equal(client.snapshot().entries.length,1);client.refresh();await until(()=>client.snapshot().entries.length===2);assert.equal(posts,1);assert.deepEqual(cursors,['opened-cursor','after-first','after-first']);}
 finally{client.dispose();}
});

test('closing and reopening the panel resets history and excludes entries before the new opening',async()=>{
 resumeSession();const cutoffs:number[]=[];
 const make=(openedAt:number)=>new ProviderOperationClient({documentId,csrf:'csrf',anchor,openedAt,pollMs:60000,request:async(url,init)=>{
  if(url.endsWith('/open')){cutoffs.push(JSON.parse(String(init?.body)).since);return opened;}
  return page([delivery(openedAt===200?'11':'12',serverTime+openedAt)]);
 }});
 const first=make(200);first.start();await until(()=>first.snapshot().entries.length===1);first.dispose();assert.equal(first.snapshot().entries.length,0);
 const second=make(500);try{second.start();await until(()=>second.snapshot().entries.length===1);assert.deepEqual(cutoffs,[serverTime+100,serverTime+400]);assert.deepEqual(second.snapshot().entries.map(e=>e.cursor),['12']);}finally{second.dispose();}
});

test('permission loss clears cached entries, aborts reads, and ignores later wake events',async()=>{
 resumeSession();const target=new EventTarget();let reads=0,calls=0;
 const client=new ProviderOperationClient({documentId,csrf:'csrf',anchor,openedAt:200,pollMs:60000,events:target,request:async(url)=>{
  calls++;if(url.endsWith('/open'))return opened;if(++reads===1)return page([delivery('11',serverTime+110)]);throw new ApiError('ACCESS_DENIED');
 }});
 try{client.start();await until(()=>client.snapshot().entries.length===1);client.refresh();await until(()=>client.snapshot().phase==='blocked');assert.deepEqual(client.snapshot().entries,[]);const before=calls;target.dispatchEvent(new Event('online'));target.dispatchEvent(new Event('focus'));client.refresh();await delay(5);assert.equal(calls,before);}
 finally{client.dispose();}
});

test('disposal and session loss abort pending reads and discard their late private payloads',async()=>{
 for(const sessionLost of [false,true]){
  resumeSession();const pending=deferred<unknown>();let signal:AbortSignal|undefined,notifications=0;
  const client=new ProviderOperationClient({documentId,csrf:'csrf',anchor,openedAt:200,pollMs:60000,request:async(url,init)=>{if(url.endsWith('/open'))return opened;signal=init?.signal??undefined;return pending.promise;}});
  client.subscribe(()=>notifications++);client.start();await until(()=>!!signal);if(sessionLost)blockSession();else client.dispose();const before=notifications;assert.equal(signal!.aborted,true);
  pending.resolve(page([delivery('11',serverTime+110)]));await delay(5);assert.deepEqual(client.snapshot().entries,[]);assert.equal(notifications,before);client.dispose();
 }
});

test('event validation rejects cross-document data, invalid timestamps and cursors; actions can truthfully clear',()=>{
 assert.throws(()=>parseOperationEvent({...delivery('11',serverTime+110),documentId:'other'},documentId));assert.throws(()=>parseOperationEvent(delivery('-1',serverTime),documentId));assert.throws(()=>parseOperationEvent(delivery('11',NaN),documentId));
 assert.equal(parseOperationEvent({cursor:'12',documentId,serverTime,kind:'action',status:null},documentId).status,null);
 assert.deepEqual(operationOpenBoundary(anchor,200),{seed:'private-seed',since:serverTime+100});assert.throws(()=>operationOpenBoundary(anchor,99));
});
