import {openNetworkStorage} from '../network-adapter.ts';
import type {Mount} from '../storage-driver.ts';
import type {AdapterConnection} from '../credential-vault.ts';
export const open = async ({config}: Mount) => (await openNetworkStorage('smb', config));
export const incoming = async ({config}: AdapterConnection) => (await openNetworkStorage('smb', config));
export const outgoing = incoming;
