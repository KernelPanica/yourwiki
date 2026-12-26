// Specialize an isolated server source tree. Refuse existing outputs and leave the checkout untouched.
import {cp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {dirname, join, relative, resolve, sep} from 'node:path';
import {storageSelection} from '../apps/web/storage-profile.mjs';
import {specializeGoogle} from './specialize-google.mjs';

const [sourceArg, targetArg, providersArg, transport = 'api'] = process.argv.slice(2);
if (!sourceArg || !targetArg) throw new Error('Usage: node tools/install-storage.mjs SOURCE OUTPUT PROVIDERS [api|rclone]');
const selected = storageSelection(providersArg), source = resolve(sourceArg), target = resolve(targetArg);
if (!['api','rclone'].includes(transport) || (transport === 'rclone' && !selected.includes('google'))) {
  throw new Error('The rclone Drive transport requires the google storage provider');
}
if (relative(source,target).split(sep)[0] !== '..') throw new Error('Use an output directory outside the source tree');
await mkdir(dirname(target), {recursive:true});
await mkdir(target);
try {
  const has = (provider) => selected.includes(provider);
  const optional = {
    'github-adapter.ts':'github', 'onedrive-adapter.ts':'onedrive',
    'local-adapter.ts':'local','local-storage.ts':'local','local-paths.ts':'local',
  };
  const network = has('smb') || has('sftp');
  await cp(source,target,{recursive:true,filter(path) {
    const name=relative(source,path);
    if (name.includes('__pycache__') || name.endsWith('.pyc') || name.endsWith('.py')) return false;
    // The historical bridge fixtures only work with both a local mount and a Drive mount.
    if (['rclone/provision-main.ts','rclone/bridge-main.ts'].includes(name)) return has('local') && transport === 'rclone';
    if (name.startsWith('providers/drivers/')) return has(name.slice('providers/drivers/'.length).replace(/\.ts$/, ''));
    if (!name.startsWith('providers/')) return true;
    const file = name.slice('providers/'.length);
    if (optional[file]) return has(optional[file]);
    if (['network-adapter.ts'].includes(file)) return network;
    return true;
  }});
  // Legacy migrations may inspect local originals even in profiles without local storage.
  // Keep the imports typed while refusing that unavailable capability explicitly.
  if (!has('local')) {
    await writeFile(join(target,'providers/local-disabled.ts'),
      "import type {ProviderReader} from './adapter.ts';\n" +
      "export class LocalAdapter {static async open(..._args:unknown[]):Promise<ProviderReader>{throw Error('STORAGE_PROFILE_UNAVAILABLE');}}\n" +
      "export function localReference(..._args:unknown[]):string[]{throw Error('STORAGE_PROFILE_UNAVAILABLE');}\n");
    const legacy = join(target,'release/legacy.ts');
    const source = await readFile(legacy,'utf8');
    await writeFile(legacy,source.replaceAll("../providers/local-adapter.ts","../providers/local-disabled.ts").replaceAll("../providers/local-paths.ts","../providers/local-disabled.ts"));
  }
  const providerDir = join(target,'providers');
  await writeFile(join(providerDir,'installed-storage.ts'),
    "import type {StorageDriver} from './storage-driver.ts';\nimport type {Provider} from './connection-types.ts';\n" +
    selected.map(name => `import * as ${name} from './drivers/${name}.ts';`).join('\n') +
    `\nexport const installedDrivers:Partial<Record<Provider, StorageDriver>> = {${selected.join(', ')}};\n`);
  await writeFile(join(providerDir,'installed-providers.ts'),
    `import type {Provider} from './connection-types.ts';\nexport const providerNames:readonly Provider[]=${JSON.stringify(selected)};\nexport const supportsDriveMounts=${transport === "rclone"};\n`);
  if (has('google') && transport === 'api') {
    await cp(new URL('./google-api-driver.ts',import.meta.url),join(providerDir,'drivers/google.ts'));
  }
  await specializeGoogle(target,has('google'),transport);
  await writeFile(join(target,'storage-installation.json'),JSON.stringify({providers:selected, driveTransport:has('google')?transport:null})+'\n');
  console.log('Packaged storage providers: '+selected.join(', '));
} catch (error) {
  await rm(target,{recursive:true,force:true});
  throw error;
}
