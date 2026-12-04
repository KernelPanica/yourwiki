import {openNetworkStorage} from '../network-adapter.ts';
import type {Mount} from '../storage-driver.ts';
import type {AdapterConnection} from '../credential-vault.ts';
export const open = ({config}: Mount) => openNetworkStorage('sftp', config);
export const incoming = ({config}: AdapterConnection) => openNetworkStorage('sftp', config);
export const outgoing = incoming;
