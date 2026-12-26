import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {PostgresLoginStates} from '../../apps/server/src/postgres/login-states.ts';
import {loginStateLifetimeMs} from '../../apps/server/src/auth/login-state-contract.ts';

test('PG authorization state survives reconnect and is consumed exactly once by the initiating browser',async t=>{
  const pool=new pg.Pool({connectionString:process.env.YOURWIKI_TEST_POSTGRES_URL});
  const peer=new pg.Pool({connectionString:process.env.YOURWIKI_TEST_POSTGRES_URL});
  t.after(async ()=>(await Promise.all([pool.end(),peer.end()])));
  const first=new PostgresLoginStates(pool), second=new PostgresLoginStates(peer);
  const input={attempt:'fixture-attempt',stateHash:'fixture-state',browserHash:'fixture-browser',encrypted:'sealed context'};
  await first.reserve(input,100);
  await assert.rejects(second.consume(input.stateHash,'other-browser',101));
  const reads=await Promise.allSettled([
    first.consume(input.stateHash,input.browserHash,101),
    second.consume(input.stateHash,input.browserHash,101),
  ]);
  assert.equal(reads.filter(r=>r.status==='fulfilled' && r.value===input.encrypted).length,1);
  assert.equal(reads.filter(r=>r.status==='rejected' && r.reason.kind==='invalid').length,1);
  await first.reserve(input,102);
  await assert.rejects(second.consume(input.stateHash,input.browserHash,102+loginStateLifetimeMs));
  const attempts=await Promise.allSettled(Array.from({length:31},async (_,i)=>(await second.reserve({...input,attempt:'rate-fixture',stateHash:'state-'+i},103+loginStateLifetimeMs))));
  assert.equal(attempts.filter(r=>r.status==='fulfilled').length,30);
  assert.equal(attempts.filter(r=>r.status==='rejected').length,1);
});
