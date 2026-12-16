import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir,readFile} from 'node:fs/promises';

test('native migration and cleanup entrypoints are absent',async()=>{
 const directory=new URL('../../apps/server/src/rclone/',import.meta.url);
 const files=await readdir(directory);
 assert.deepEqual(files.filter(name=>/^(cutover(?!-schema)|native-(auto-migration|migrat(e-main|ion)|worker|link-|original-))/.test(name)),[]);
 const manifest=JSON.parse(await readFile(new URL('../../apps/server/package.json',import.meta.url),'utf8'));
 assert.doesNotMatch(JSON.stringify(manifest.scripts),/cutover-main|native-(auto-migration|migrat(e-main|ion)|worker|link-|original-)cleanup/);
});
