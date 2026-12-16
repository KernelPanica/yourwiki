// Preloaded by the Compose provider, conversion and rclone processes.
// The process owns the read lock until its normal graceful shutdown completes.
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {maintenanceState,tryEnterWorkspace} from './maintenance-state.ts';

const workspace=join(process.env.YOURWIKI_DATA || '/data','workspace');
let release=tryEnterWorkspace(workspace);
while(!release){
  await delay(250);
  release=tryEnterWorkspace(workspace);
}
process.once('exit',release);
const monitor=setInterval(()=>{
  if(!maintenanceState(workspace).active)return;
  clearInterval(monitor);
  process.kill(process.pid,'SIGTERM');
},250);
monitor.unref();
