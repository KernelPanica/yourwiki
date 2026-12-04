import {openGithubStorage} from '../github-adapter.ts';
import type {Mount} from '../storage-driver.ts';
import type {AdapterConnection} from '../credential-vault.ts';
export const open = ({config}: Mount) => openGithubStorage(config);
export const incoming = ({config}: AdapterConnection) => openGithubStorage(config);
export const outgoing = incoming;
