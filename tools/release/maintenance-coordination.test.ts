import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {maintenanceState,setManualMaintenance,tryEnterWorkspace,withBackupPause} from '../../apps/server/src/maintenance-state.ts';

test('a live worker fences the snapshot across processes; abrupt exit releases its lease',async()=>{
  const root=await mkdtemp(join(tmpdir(),'wiki-drain-')),workspace=join(root,'workspace');
  const child=spawn(process.execPath,['--input-type=module','-e',`
    import {tryEnterWorkspace} from ${JSON.stringify(new URL('../../apps/server/src/maintenance-state.ts',import.meta.url).href)};
    const release=tryEnterWorkspace(process.argv[1]);
    if(!release)process.exit(1);
    // Keep the worker's lease alive until the process exits, like the real worker.
    process.on('SIGTERM',()=>{release();process.exit();});
    process.send('ready');setInterval(()=>{},10000);
  `,workspace],{stdio:['ignore','ignore','inherit','ipc']});
  try {
    await once(child,'message');
    await assert.rejects(withBackupPause(workspace,async()=>assert.fail('worker active'),35),/MAINTENANCE_BUSY/);
    let entered=false;
    const pending=withBackupPause(workspace,async()=>{
      entered=true;
      assert.equal(tryEnterWorkspace(workspace),null);
      assert.equal(await withBackupPause(workspace,async()=>7),7);
      throw new Error('test failure');
    });
    assert.equal(maintenanceState(workspace).backup,true);
    assert.equal(tryEnterWorkspace(workspace),null);
    assert.equal(entered,false);
    setManualMaintenance(workspace,true);
    child.kill('SIGKILL');
    await assert.rejects(pending,/test failure/);
    assert.deepEqual(maintenanceState(workspace),{manual:true,backup:false,active:true});
    setManualMaintenance(workspace,false);
    const release=tryEnterWorkspace(workspace);assert.ok(release);(await release());
  }finally{child.kill();await rm(root,{recursive:true,force:true});}
});
