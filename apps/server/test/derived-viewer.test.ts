import {test} from 'node:test';
import assert from 'node:assert/strict';
import {derivedViewer} from '../src/derived-viewer.ts';
import type {PreviewManifest} from '../src/preview-manifest.ts';
(test('graph viewer requires prepared HTML and never offers original or source-equivalent HTML',()=>{
 const manifest={kind:'canvas',primary:'graph',artifacts:[{name:'graph',digest:'source',mimeType:'application/json',size:1},{name:'fake',digest:'source',mimeType:'text/html',size:1}]} as PreviewManifest;
 assert.equal(derivedViewer(manifest,'source',false).kind,'restricted');assert.equal(derivedViewer(manifest,'source',true),manifest);
 manifest.artifacts.push({name:'rendered',digest:'derived',mimeType:'text/html',size:2});const view=derivedViewer(manifest,'source',false);assert.equal(view.kind,'document');assert.equal(view.primary,'rendered');assert.equal(view.artifacts.length,1);
}));
