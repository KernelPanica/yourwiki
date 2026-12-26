import {DirectWriteIntents} from './direct-write-intents.ts';
import {configuredYourspaceLogin} from './auth/yourspace-config.ts';
import {assertRcloneMounted} from './providers/rclone-mount-guard.ts';
import {ensureDashboardFile} from './text/dashboard.ts';
import type {OfficeOptions} from './office/routes.ts';
import {GoogleLifecycle} from './providers/google-lifecycle.ts';
import {GoogleIdentities} from './providers/google-identities.ts';
import {GoogleTrashRequests} from './providers/google-trash-jobs.ts';
import {GoogleImportRequests} from './providers/google-import-jobs.ts';
import {GoogleDiscoveryRequests} from './providers/google-discovery-jobs.ts';
import {isAbsolute,dirname} from 'node:path';
import {lstat} from 'node:fs/promises';
import {enterWorkspaceStartup} from './maintenance-state.ts';
import {openWorkspaceDatabase} from './workspace-binding.ts';
import type {FastifyInstance} from 'fastify';
import {buildApp} from './app.ts';
import type {Database} from './database.ts';
import {BlobStore} from './storage/blobs.ts';
import {loadSecretCodec} from './providers/secret-key.ts';
import type {FernetCodec} from './providers/fernet.ts';
import {SecretConfigs} from './providers/secret-config.ts';
import {ProviderConnections} from './providers/connections.ts';
import {GoogleConnect} from './providers/google-connect.ts';
export type ConfiguredAppOptions={databasePath:string;storagePath:string;secretKeyPath:string;webRoot:string;publicUrl:string;drawioRoot?:string;officeFontsRoot?:string;office?:OfficeOptions};
/** Explicit initialized v2 workspace only. No legacy discovery, account/key generation or provider workers. */
export async function openConfiguredApp(input:ConfiguredAppOptions):Promise<FastifyInstance>{
 if (!input || typeof input.databasePath!=='string' || !isAbsolute(input.databasePath) || input.databasePath.includes('\0'))throw Error('Invalid database path');
 const release=await enterWorkspaceStartup(dirname(input.databasePath));
 try{return await buildConfiguredApp(input);}finally{(await release());}
}
async function buildConfiguredApp(input:ConfiguredAppOptions):Promise<FastifyInstance>{
 let codec:FernetCodec|undefined,db:Database|undefined,app:FastifyInstance|undefined,google:GoogleConnect|undefined,identities:GoogleIdentities|undefined;
 try{
  const options={...input};if(![options.databasePath,options.storagePath,options.secretKeyPath,options.webRoot].every(path=>typeof path==='string'&&isAbsolute(path)&&!path.includes('\0')))throw new Error();
  const origin=new URL(options.publicUrl);if(origin.username||origin.password||origin.search||origin.hash||origin.pathname!=='/'||origin.protocol!=='https:'&&!(origin.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(origin.hostname)))throw new Error();
  const [storageInfo,webInfo]=await Promise.all([(lstat(options.storagePath)),(lstat(options.webRoot))]);if(!storageInfo.isDirectory()||!webInfo.isDirectory())throw new Error();
  codec=await loadSecretCodec(options.secretKeyPath);
  // Verify the frontend before opening the workspace for migrations; never listen on the preflight app.
  const preflight=(await buildApp({webRoot:options.webRoot}));try{await preflight.ready();}finally{await preflight.close();}
  db=(await openWorkspaceDatabase(options.databasePath));const database=db,ownedCodec=codec,configs=new SecretConfigs(codec);for(const row of (await database.prepare('SELECT encrypted_config FROM provider_connections').iterate()) as Iterable<{encrypted_config:string}>)configs.decrypt(row.encrypted_config);const storage=await BlobStore.open(options.storagePath);google=new GoogleConnect(database,configs,origin.origin);identities=new GoogleIdentities(database,configs,origin.origin);
  await new DirectWriteIntents(database,storage).reconcile();
  await ensureDashboardFile(database,storage);app=(await buildApp({yourspaceLogin:await configuredYourspaceLogin(process.env),database,storage,workspacePath:dirname(options.databasePath),contentSecrets:configs,drawioRoot:options.drawioRoot,officeFontsRoot:options.officeFontsRoot,office:options.office,webRoot:options.webRoot,publicUrl:origin.origin,googleConnect:google,googleIdentities:identities,...(process.env.YOURWIKI_DRIVE_TRANSPORT==='rclone'?{}:{googleLifecycle:new GoogleLifecycle(database,configs),googleDiscovery:new GoogleDiscoveryRequests(database,configs),googleImports:new GoogleImportRequests(database,configs)}),googleTrash:new GoogleTrashRequests(database),providerConnections:new ProviderConnections(database,configs),readiness:async()=>{if(!database.open)return false;if(process.env.YOURWIKI_DRIVE_TRANSPORT==='rclone'){try{for(const row of (await database.prepare('SELECT m.mount_path FROM rclone_drive_mounts m JOIN provider_connections c ON c.id=m.connection_id WHERE c.enabled=1').all()) as {mount_path:string}[])assertRcloneMounted(row.mount_path);}catch{return false;}}return Boolean((await database.prepare('SELECT 1 AS ready').get()));}}));
  app.addHook('onClose',async ()=>{if(database.open)(await database.close());ownedCodec.close();});await app.ready();return app;
 }catch(error){
  try{await app?.close();}catch{/* Cleanup continues even after partial app initialization. */}
  try{await identities?.close();}catch{/* Continue cleanup. */}
  try{await google?.close();}catch{/* No unobserved provider operation may retain ownership. */}
  try{if(db?.open)(await db.close());}finally{codec?.close();}
  if(error instanceof Error && error.name==='MigrationHistoryError')throw error;
  throw new Error('WORKSPACE_UNAVAILABLE');
 }
}
