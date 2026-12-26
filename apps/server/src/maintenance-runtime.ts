import type {Database} from './database.ts';
import {tryEnterWorkspace} from './maintenance-state.ts';
const workspaces=new WeakMap<Database,string>();
export function bindMaintenanceWorkspace(db:Database,workspace:string){workspaces.set(db,workspace);}
/** Timers share the same admission/drain boundary as requests and worker processes. */
export function enterBackgroundOperation(db:Database):(()=>void|Promise<unknown>)|null{
 const workspace=workspaces.get(db);
 try{return workspace?tryEnterWorkspace(workspace):()=>{};}catch{return null;}
}
