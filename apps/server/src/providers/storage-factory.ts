import {installedDrivers} from './installed-storage.ts';
import type {Provider} from './connection-types.ts';
import type {Database} from '../database.ts';
import type {SecretConfigs} from './secret-config.ts';
import {ProviderError,type ProviderCheck} from './adapter.ts';
import type {RemoteStorage} from './remote-storage.ts';

export async function openStorage(db:Database,secrets:SecretConfigs,id:string):Promise<RemoteStorage>{
 const row=(await db.prepare('SELECT provider,encrypted_config,revision FROM provider_connections WHERE id=? AND enabled=1').get(id)) as {provider:Provider;encrypted_config:string;revision:number}|undefined;
 const driver=row && installedDrivers[row.provider];
 if(!row || !driver) throw new ProviderError('PROVIDER_CONFIG_CHANGED');
 const adapter=await driver.open({db,secrets,id,revision:row.revision,config:secrets.decrypt(row.encrypted_config)});
 const guard=(scope:ProviderCheck)=>({...scope,check:async()=>{if(!(await db.prepare('SELECT 1 FROM provider_connections WHERE id=? AND revision=? AND enabled=1').get(id,row.revision)))throw new ProviderError('PROVIDER_CONFIG_CHANGED');await scope.check();}});return {list:async (ref,s)=>(await adapter.list(ref,guard(s))),read:async (ref,s)=>(await adapter.read(ref,guard(s))),changed:adapter.changed?async (ref,base,s)=>(await adapter.changed!(ref,base,guard(s))):undefined,create:async i=>(await adapter.create({...i,...guard(i)})),replace:async i=>(await adapter.replace({...i,...guard(i)})),retire:async i=>(await adapter.retire(i)),close:async ()=>(await adapter.close())};}
