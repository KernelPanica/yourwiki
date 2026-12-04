import type {Database} from '../database.ts';
import type {SecretConfigs} from './secret-config.ts';
import type {RemoteStorage} from './remote-storage.ts';
import type {CredentialVault, AdapterConnection} from './credential-vault.ts';
import type {AdapterResolver} from './delivery-worker.ts';
import type {IngressResolver} from './ingress-worker.ts';
import {ProviderError} from './adapter.ts';
export type Mount = {db: Database; secrets: SecretConfigs; id: string; revision: number; config: Record<string, unknown>};
export type GoogleOptions = {fetch?: typeof fetch; timeoutMs?: number; totalMs?: number};
export interface StorageDriver {
  open(mount: Mount): Promise<RemoteStorage>;
  incoming(connection: AdapterConnection, vault: CredentialVault, options: GoogleOptions): ReturnType<IngressResolver>;
  outgoing(connection: AdapterConnection, vault: CredentialVault, options: GoogleOptions): ReturnType<AdapterResolver>;
}
export function localRoot(config: Record<string, unknown>) {
  if (typeof config.root !== 'string') throw new ProviderError('PROVIDER_CONFIG_CHANGED');
  return config.root;
}
