import {LocalAdapter} from '../local-adapter.ts';
import {openLocalStorage} from '../local-storage.ts';
import {localRoot, type Mount} from '../storage-driver.ts';
import type {AdapterConnection} from '../credential-vault.ts';
export const open = ({config}: Mount) => openLocalStorage(localRoot(config), {requireMount: config.requireMount === true});
export const incoming = ({config}: AdapterConnection) => LocalAdapter.open(localRoot(config), {requireMount: config.requireMount === true});
export const outgoing = incoming;
