import {openOneDriveStorage} from '../onedrive-adapter.ts';
import {ProviderError} from '../adapter.ts';
import type {Mount} from '../storage-driver.ts';
import type {AdapterConnection, CredentialVault} from '../credential-vault.ts';
export function open({db,secrets,id,revision,config}: Mount) {
  return openOneDriveStorage(config, {onRefresh: async token => {
    const current = db.prepare('SELECT encrypted_config FROM provider_connections WHERE id=? AND revision=? AND enabled=1').get(id,revision) as {encrypted_config:string}|undefined;
    if (!current) throw new ProviderError('PROVIDER_CONFIG_CHANGED');
    const value = secrets.decrypt(current.encrypted_config);
    db.prepare('UPDATE provider_connections SET encrypted_config=? WHERE id=? AND revision=?').run(secrets.encrypt({...value, refresh_token:token}),id,revision);
  }});
}
export const incoming = (connection: AdapterConnection, vault: CredentialVault) =>
  openOneDriveStorage(connection.config, {onRefresh: async token => {vault.persistRefresh(connection, token);}});
export const outgoing = incoming;
