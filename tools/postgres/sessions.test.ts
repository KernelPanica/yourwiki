import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from '../../apps/server/node_modules/fastify/fastify.js';
import {registerLogout} from '../../apps/server/src/auth/logout.ts';
import pg from './node_modules/pg/lib/index.js';
import {cp, mkdtemp, rm, symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {PostgresSessions} from '../../apps/server/src/postgres/sessions.ts';
import {sessionStore as integrated} from '../../apps/server/src/auth/session-stores/integrated.ts';
import {tokenHash} from '../../apps/server/src/auth/session-credentials.ts';

test('PG session issue, CSRF, account invalidation, expiry and cross-client revoke', async t => {
  const local = await mkdtemp(join(tmpdir(), 'wiki-pg-sessions-'));
  t.after(async () => (await rm(local, {recursive:true, force:true})));
  // Resolve the Redis-only dependency exactly as in the Redis image without changing app dependencies.
  await cp(new URL('../../apps/server/src/auth/session-stores/', import.meta.url), local, {recursive:true});
  await symlink(new URL('../cache-redis/node_modules', import.meta.url), join(local,'node_modules'));
  const {sessionStore:redis} = await import(pathToFileURL(join(local,'redis.ts')).href);
  assert.ok(process.env.YOURWIKI_TEST_POSTGRES_URL);
  const pool = new pg.Pool({connectionString:process.env.YOURWIKI_TEST_POSTGRES_URL});
  const replica = new pg.Pool({connectionString:process.env.YOURWIKI_TEST_POSTGRES_URL});
  t.after(async () => (await Promise.all([pool.end(),replica.end()])));
  for (const [mode, store, other] of [['integrated',integrated,redis],['redis',redis,integrated]] as const) {
    await t.test(mode, async () => {
      store.configure();
      const user = 'session-' + mode;
      await pool.query("INSERT INTO users(id,username,display_name,password_hash) VALUES($1,$1,$1,'!')",[user]);
      const sessions = new PostgresSessions(pool, store);
      const second = new PostgresSessions(replica, store);
      const issued = await sessions.create(user);
      assert.equal((await second.authenticate(issued.token))?.userId,user);
      assert.equal((await second.authenticateProof(issued.csrf))?.userId,user);
      assert.equal(await second.authenticate(issued.token,issued.expiresAt),null);
      assert.equal(await new PostgresSessions(pool,other).authenticate(issued.token),null);
      const row = await pool.query('SELECT csrf_hash FROM sessions WHERE token_hash=$1',[tokenHash(issued.token)]);
      assert.equal(row.rows[0].csrf_hash, mode === 'redis' ? '!redis' : tokenHash(issued.csrf));
      const app = (await Fastify());
      const origin = 'https://wiki.test';
      registerLogout(app, origin, second);
      try {
        const headers = {origin, cookie:'yourwiki_v2_session=' + issued.token, 'x-csrf-token':issued.csrf};
        const logout = async (requestHeaders: typeof headers) => (await app.inject({method:'POST',url:'/api/auth/logout',headers:requestHeaders}));
        assert.equal((await logout({...headers, origin:'https://other.test'})).statusCode,403);
        assert.equal((await logout({...headers,'x-csrf-token':'invalid'})).statusCode,403);
        const response = await logout(headers);
        assert.equal(response.statusCode,204);
        assert.match(String(response.headers['set-cookie']), /Max-Age=0; Secure/);
        assert.equal((await logout(headers)).statusCode,401);
      } finally {
        await app.close();
      }
      assert.equal(await sessions.authenticate(issued.token),null);
      assert.equal(await sessions.authenticateProof(issued.csrf),null);
      const previous = await sessions.create(user);
      await pool.query('UPDATE users SET active=0 WHERE id=$1',[user]);
      await assert.rejects(sessions.create(user));
      await pool.query('UPDATE users SET active=1 WHERE id=$1',[user]);
      assert.equal(await second.authenticate(previous.token),null);
    });
  }
});
