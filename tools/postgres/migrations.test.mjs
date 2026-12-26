import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {migratePostgres,readMigrations} from '../../apps/server/src/postgres/migrations.mjs';

test('clean schema, populated v3 upgrade, concurrent migrators and rejection without writes', async t => {
  const pool = new pg.Pool({connectionString:process.env.YOURWIKI_TEST_POSTGRES_URL});
  t.after(() => pool.end());
  const previous = new pg.Pool({connectionString:process.env.YOURWIKI_TEST_UPGRADE_URL});
  t.after(() => previous.end());
  for (const [db,expected] of [[pool,'test_migration_history'],[previous,'test_upgrade_history']]) {
    const {rows:[state]} = await db.query("SELECT current_database() AS name, (SELECT count(*)::int FROM pg_tables WHERE schemaname='public') AS tables");
    assert.deepEqual(state,{name:expected,tables:0});
  }
  const migrations = await readMigrations();
  await pool.query('CREATE TABLE other_product(id int)');
  await assert.rejects(migratePostgres(pool),/nonempty foreign/);
  assert.equal((await pool.query("SELECT to_regclass('yourwiki_schema_migrations') as table")).rows[0].table,null);
  await pool.query('DROP TABLE other_product');
  assert.deepEqual(await migratePostgres(pool),{from:0,to:migrations.length});
  assert.deepEqual(await migratePostgres(pool),{from:migrations.length,to:migrations.length});
  // Populate a separate predecessor installation before upgrading it.
  await previous.query('CREATE TABLE yourwiki_schema_migrations(version integer PRIMARY KEY,checksum text NOT NULL)');
  for (const entry of migrations.slice(0,3)) {
    await previous.query(entry.sql);
    await previous.query('INSERT INTO yourwiki_schema_migrations VALUES($1,$2)',[entry.version,entry.checksum]);
  }
  await previous.query("INSERT INTO users(id,username,display_name,password_hash) VALUES('before-upgrade','before-upgrade','Before upgrade','!')");
  const upgrades=await Promise.all([(await migratePostgres(previous)),(await migratePostgres(previous))]);
  assert.deepEqual(upgrades.map(r=>r.from).sort(),[3,migrations.length]);
  assert.equal((await previous.query("SELECT display_name FROM users WHERE id='before-upgrade'")).rows[0].display_name,'Before upgrade');
  await previous.query('DELETE FROM yourwiki_schema_migrations WHERE version=2');
  await assert.rejects(migratePostgres(previous),/ledger mismatch/);
  assert.equal((await previous.query('SELECT count(*)::int AS n FROM yourwiki_schema_migrations')).rows[0].n,migrations.length-1);
});
