import {installedDrivers} from './installed-storage.ts';
import type {CredentialVault, AdapterConnection} from './credential-vault.ts';
import type {AdapterResolver} from './delivery-worker.ts';
import type {IngressResolver} from './ingress-worker.ts';
import type {GoogleOptions} from './storage-driver.ts';
import {ProviderError} from './adapter.ts';

export function createProviderResolvers(vault:CredentialVault,options:{google?:GoogleOptions}={}):{incoming:IngressResolver;outgoing:AdapterResolver} {
  function driver(connection:AdapterConnection) {
    const driver=installedDrivers[connection.provider];
    if(!driver) throw new ProviderError('PROVIDER_CONFIG_CHANGED');
    return driver;
  }
  return {
    incoming: async connection => (await driver(connection).incoming(connection, vault, options.google ?? {})),
    outgoing: async connection => (await driver(connection).outgoing(connection, vault, options.google ?? {})),
  };
}
