import {openGithubStorage} from '../github-adapter.ts';
import type {Mount} from '../storage-driver.ts';
import type {AdapterConnection} from '../credential-vault.ts';
export const open = async ({config}: Mount) => (await openGithubStorage(config));
export const incoming = async ({config}: AdapterConnection) => (await openGithubStorage(config));
export const outgoing = incoming;
