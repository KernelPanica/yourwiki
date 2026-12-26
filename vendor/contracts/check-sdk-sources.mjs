// Standalone, read-only snapshot and optional current SDK provenance verification.
import {createHash} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {dirname, resolve, relative, isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';

export function verifyManifest(base, manifest, {allowMissing = false} = {}) {
  const lines = readFileSync(manifest, 'utf8').trim().split('\n');
  for (const line of lines) {
    const match = /^([a-f0-9]{64})  (.+)$/.exec(line);
    if (!match) throw Error('Invalid SDK checksum entry: ' + manifest);
    const path = resolve(base, match[2]);
    const local = relative(base, path);
    if (isAbsolute(local) || local === '..' || local.startsWith('../')) throw Error('SDK checksum escapes root');
    if (allowMissing && !existsSync(path)) continue;
    if (createHash('sha256').update(readFileSync(path)).digest('hex') !== match[1]) throw Error('SDK drift: ' + path);
  }
}

export function checkProduct(product, {sdkRoot, allowMissing = false} = {}) {
  const contracts = resolve(product, 'vendor/contracts');
  verifyManifest(product, resolve(contracts, 'SDK.sha256'), {allowMissing});
  const explicit = sdkRoot ?? process.env.YWS_SDK_ROOT;
  const candidate = explicit ? resolve(explicit) : resolve(product, '../YourWorkspace/sdk');
  if (!explicit && !existsSync(candidate)) return {currentSource: false};
  // An explicitly configured checkout must exist, and a present checkout must be valid.
  const manifest = resolve(candidate, 'contracts/SDK.sha256');
  verifyManifest(candidate, manifest);
  if (!readFileSync(manifest).equals(readFileSync(resolve(contracts, 'SDK-source.sha256')))) {
    throw Error('SDK source version differs from installed snapshot; review and resync from ' + candidate);
  }
  return {currentSource: true};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const product = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const result = checkProduct(product, {allowMissing: process.argv.includes('--allow-missing')});
  console.log('SDK snapshot verified; ' + (result.currentSource ? 'current SDK sources verified' : 'standalone checkout (current SDK comparison unavailable)'));
}
