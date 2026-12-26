import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execute=promisify(execFile);

test('SQLite installation excludes PostgreSQL code and backup imports; PG installation preserves them', async t => {
  const root=await mkdtemp(join(tmpdir(),'wiki-postgres-selection-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const script=new URL('../select-postgres.mjs',import.meta.url);
  for(const type of ['integrated','postgres']) {
    const output=join(root,type);
    await mkdir(join(output,'postgres'),{recursive:true});
    await mkdir(join(output,'release'));
    await writeFile(join(output,'postgres/runtime.ts'),"import '@yourworkspace/postgres/async-transport';\n");
    const original="import '@yourworkspace/postgres/libpq-options';\n";
    const backup=join(output,'release/postgres-backup.ts');
    await writeFile(backup,original);
    await execute(process.execPath,[script.pathname,output,type]);
    if(type==='postgres') {
      assert.equal(await readFile(backup,'utf8'),original);
      await access(join(output,'postgres/runtime.ts'));
    } else {
      await assert.rejects(access(join(output,'postgres/runtime.ts')));
      assert.doesNotMatch(await readFile(backup,'utf8'),/@yourworkspace\/postgres|from /);
      const module=await import(pathToFileURL(backup).href);
      assert.equal(module.postgresBackup(),false);
      await assert.rejects(module.snapshotPostgres('unused','unused'),/unavailable/);
    }
  }
});
