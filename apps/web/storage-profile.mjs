import {readFile} from 'node:fs/promises';

export const storageTypes = ['local', 'google', 'onedrive', 'github', 'smb', 'sftp'];
export function storageSelection(value = 'local') {
  const names = value.split(',').map(s => s.trim());
  if (!names.length || names.some(name => !storageTypes.includes(name)) || new Set(names).size !== names.length) {
    throw new Error('YOURWIKI_STORAGE_PROVIDERS must list distinct providers from ' + storageTypes.join(', '));
  }
  return names.sort();
}

export function storageUI(selection) {
  return {
    name: 'installed-storage',
    setup(build) {
      build.onResolve({filter: /^yourwiki:storage-installation$/}, () => ({path:'settings', namespace:'installed-storage'}));
      build.onLoad({filter: /.*/, namespace:'installed-storage'}, async () => {
        const catalog = JSON.parse(await readFile(new URL('./storage-fields.json', import.meta.url), 'utf8'));
        const providers = Object.fromEntries(selection.map(name => [name, catalog[name]]));
        return {contents:'export const providers=' + JSON.stringify(providers)};
      });
      if (!selection.includes('google')) {
        build.onResolve({filter: /\/Google\w+\.tsx$/}, () => ({path:'unavailable', namespace:'omitted-storage'}));
        build.onLoad({filter: /.*/, namespace:'omitted-storage'}, () => ({contents:'export default function Unavailable(){return null}'}));
      }
    },
  };
}
