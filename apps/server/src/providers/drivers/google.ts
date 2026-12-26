import {RcloneDriveAdapter} from '../../rclone/adapter.ts';
import {openRcloneStorage} from '../../rclone/remote-storage.ts';
import {mountRuntime} from '../../rclone/storage-worker.ts';
import {createGoogleMarkdownAdapter} from '../google-markdown-write.ts';
import {createGoogleSourceReader} from '../google-source.ts';
import {openGoogleBackupStorage} from '../google-backup-storage.ts';
import {ProviderError, type ReplaceSource} from '../adapter.ts';
import type {Mount, GoogleOptions} from '../storage-driver.ts';
import type {AdapterConnection, CredentialVault} from '../credential-vault.ts';
export async function open({db,secrets,id,revision,config}:Mount) {
  const mount=(await db.prepare('SELECT * FROM rclone_drive_mounts WHERE connection_id=?').get(id));
  if (mount) return openRcloneStorage(mountRuntime(mount as Parameters<typeof mountRuntime>[0]));
  if (process.env.YOURWIKI_DRIVE_TRANSPORT==='rclone') throw new ProviderError('PROVIDER_UNAVAILABLE');
  return (await openGoogleBackupStorage(db,secrets,id,revision,config));
}
export async function incoming(connection:AdapterConnection,vault:CredentialVault,options:GoogleOptions) {
  const source=(await vault.rcloneSource(connection));
  return source ? new RcloneDriveAdapter(source) : (await createGoogleSourceReader(vault,connection,options));
}
export async function outgoing(connection:AdapterConnection,vault:CredentialVault,options:GoogleOptions) {
  const source=(await vault.rcloneSource(connection));
  if(!source) return (await createGoogleMarkdownAdapter(vault,connection,options));
  const authority=(await vault.googleWriteAuthority(connection)),canonical=(await vault.googleSource(connection)),check=source.check;
  source.check=async ()=>{(await check());(await authority.check());(await canonical.checkBaseline());};
  const adapter=new RcloneDriveAdapter(source);
  return {read:adapter.read.bind(adapter),changed:adapter.changed.bind(adapter),replace:async (input:ReplaceSource)=>{
    if(input.operationId!==authority.operationId)throw new ProviderError('PROVIDER_INVALID_REFERENCE');
    return (await adapter.replace(input));
  },retire:adapter.retire.bind(adapter),close:adapter.close.bind(adapter)};
}
