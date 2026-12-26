import {ProviderError} from '../adapter.ts';
import {openGoogleBackupStorage} from '../google-backup-storage.ts';
import {createGoogleMarkdownAdapter} from '../google-markdown-write.ts';
import {createGoogleSourceReader} from '../google-source.ts';
import type {Mount, GoogleOptions} from '../storage-driver.ts';
import type {AdapterConnection, CredentialVault} from '../credential-vault.ts';

export async function open({db,secrets,id,revision,config}:Mount) {
  if ((await db.prepare('SELECT 1 FROM rclone_drive_mounts WHERE connection_id=?').get(id))) {
    throw new ProviderError('PROVIDER_UNAVAILABLE');
  }
  return openGoogleBackupStorage(db,secrets,id,revision,config);
}
export function incoming(connection:AdapterConnection,vault:CredentialVault,options:GoogleOptions) {
  return createGoogleSourceReader(vault,connection,options);
}
export function outgoing(connection:AdapterConnection,vault:CredentialVault,options:GoogleOptions) {
  return createGoogleMarkdownAdapter(vault,connection,options);
}
