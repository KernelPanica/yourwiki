import {transaction,type Database} from '../database.ts';
import {RcloneClient,type RcloneEntry} from '../rclone/client.ts';
type Options={clock?:()=>number;intervalMs?:number;timeoutMs?:number;maxPending?:number};
export type OfficeSourceBaseline={id:string;document_id:string;base_revision:number;base_digest:string;connection_id:string;connection_revision:number;reference:string;fingerprint:string;path:string;binary_path:string;config_path:string;mount_path:string;staging_path:string};
type Verify=(baseline:OfficeSourceBaseline,signal:AbortSignal)=>Promise<RcloneEntry>;
const done=Promise.resolve();
/** Check only idle, confirmed rclone originals. Provider IO never holds SQLite. */
export class OfficeSourceGuard{
 private checking=new Map<string,Promise<void>>();
 private pending=new Map<string,{started:number;work:Promise<void>;controller?:AbortController}>();private closed=false;
 private db:Database;private verify:Verify;private options:Options;
 constructor(db:Database,verify?:Verify,options:Options={}){
  this.db=db;this.options=options;this.verify=verify??(async(row,signal)=>{
   const directories=new Map<string,string>(),index=row.path.lastIndexOf('/');
   if(index>=0){const parent=row.path.slice(0,index),folder=(await this.db.prepare('SELECT reference,metadata FROM rclone_drive_entries WHERE connection_id=? AND path=?').get(row.connection_id,parent)) as {reference:string;metadata:string}|undefined;
    if(!folder)throw Error('PROVIDER_UNAVAILABLE');const entry=JSON.parse(folder.metadata);if(entry.IsDir!==true||entry.ID!==folder.reference)throw Error('PROVIDER_UNAVAILABLE');directories.set(parent,folder.reference);}
   const client=new RcloneClient({binary:row.binary_path,config:row.config_path,mount:row.mount_path,staging:row.staging_path},directories);
   return (await client.stat(row.path,{signal,check(){signal.throwIfAborted();}}));
  });
 }
 private async baseline(id:string){return (await this.db.prepare(`SELECT s.id,s.document_id,s.base_revision,s.base_digest,b.connection_id,c.revision AS connection_revision,b.reference,b.fingerprint,e.path,m.binary_path,m.config_path,m.mount_path,m.staging_path
  FROM office_sessions s JOIN documents d ON d.id=s.document_id JOIN provider_source_bindings b ON b.document_id=d.id
  JOIN provider_connections c ON c.id=b.connection_id JOIN rclone_drive_entries e ON e.connection_id=b.connection_id AND e.reference=b.reference
  JOIN rclone_drive_mounts m ON m.connection_id=b.connection_id
  WHERE s.id=? AND s.superseded=0 AND s.pending_operation_id IS NULL AND s.base_revision=d.local_revision
   AND b.confirmed_revision=s.base_revision AND d.provider_revision=b.confirmed_revision
   AND c.provider='google' AND c.enabled=1 AND json_valid(b.fingerprint)
   AND json_extract(b.fingerprint,'$[0]')='rclone-drive-v1'
   AND NOT EXISTS(SELECT 1 FROM save_operations o WHERE o.document_id=d.id AND o.state='staged')
   AND NOT EXISTS(SELECT 1 FROM office_ingress i WHERE i.document_id=d.id AND i.base_revision=s.base_revision AND i.base_digest=s.base_digest AND i.state IN ('receiving','prepared'))
   AND NOT EXISTS(SELECT 1 FROM provider_delivery_attempts a WHERE a.document_id=d.id AND a.connection_revision=c.revision AND a.binding_generation=b.generation AND a.baseline=b.fingerprint AND a.base_revision=b.confirmed_revision AND a.state NOT IN ('confirmed','retired'))`).get(id)) as OfficeSourceBaseline|undefined;}
 check(id:string):Promise<void>{
  const active=this.checking.get(id);if(active)return active;
  const task=this.performCheck(id);this.checking.set(id,task);
  const clear=()=>{if(this.checking.get(id)===task)this.checking.delete(id);};void task.then(clear,clear);return task;
 }
 private async performCheck(id:string){
  if(this.closed)return;const now=(this.options.clock??Date.now)(),interval=this.options.intervalMs??5000;
  for(const [key,value] of this.pending)if(value.work===done&&now-value.started>=interval)this.pending.delete(key);
  let item=this.pending.get(id);
  if(!item){
   if([...this.pending.values()].filter(value=>value.work!==done).length>=(this.options.maxPending??4))return;
   if(this.pending.size>=128){const oldest=[...this.pending].find(([,value])=>value.work===done);if(oldest)this.pending.delete(oldest[0]);else return;}
   const baseline=(await this.baseline(id));if(!baseline||this.closed)return;
   const controller=new AbortController();let timer:Awaited<ReturnType<typeof setTimeout>>|undefined;
   const work=Promise.resolve().then(async ()=>(await this.verify(baseline,controller.signal))).then(async observed=>{
    if(this.closed||controller.signal.aborted)return;
    const expected=JSON.parse(baseline.fingerprint);
    // A rename, path replacement, missing file or timestamp-only change is not
    // proof that this original's bytes diverged. Require its ID and content hash.
    if(expected[1]!==baseline.reference||observed.ID!==baseline.reference||observed.IsDir||!/^([a-f0-9]{32})$/i.test(observed.Hashes?.md5??'')||!/^([a-f0-9]{32})$/i.test(expected[3]??''))return;
    if(String(observed.Size)===expected[2]&&observed.Hashes.md5.toLowerCase()===expected[3].toLowerCase())return;
    (await transaction(this.db,async ()=>{
     const current=(await this.baseline(id));if(!current||JSON.stringify(current)!==JSON.stringify(baseline))return;
     if((await this.db.prepare("UPDATE office_sessions SET superseded=1,error_code='CONFLICT' WHERE id=? AND superseded=0").run(id)).changes)
      (await this.db.prepare('INSERT INTO events(kind,document_id,payload,created_at) VALUES(?,?,?,?)').run('office.source-conflict',baseline.document_id,JSON.stringify({sessionId:id}),(this.options.clock??Date.now)()));
    }));
   }).catch(()=>{/* Transport failures never prove conflict; ordinary status remains available. */});
   item={started:now,work,controller};const entry=item;this.pending.set(id,entry);
   void work.then(()=>{if(this.pending.get(id)===entry){entry.work=done;entry.controller=undefined;}});
   timer=setTimeout(()=>controller.abort(),this.options.timeoutMs??2000);
   // Abort bounds both the HTTP wait and the actual rclone child process.
   try{await Promise.race([work,new Promise<void>(resolve=>{controller.signal.addEventListener('abort',()=>resolve(),{once:true});})]);}finally{clearTimeout(timer);}return;
  }
  let timer:Awaited<ReturnType<typeof setTimeout>>|undefined;
  try{await Promise.race([item.work,new Promise<void>(resolve=>{timer=setTimeout(resolve,this.options.timeoutMs??2000);})]);}finally{clearTimeout(timer);}
 }
 close(){this.closed=true;for(const value of this.pending.values())value.controller?.abort();this.pending.clear();}
}
