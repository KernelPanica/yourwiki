import {openNetworkStorage} from '../network-adapter.ts';
import type {Mount} from '../storage-driver.ts';
import type {AdapterConnection} from '../credential-vault.ts';
export const open = ({config}: Mount) => openNetworkStorage('smb', config);
export const incoming = ({config}: AdapterConnection) => openNetworkStorage('smb', config);
export const outgoing = incoming;
