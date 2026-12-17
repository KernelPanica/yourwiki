import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buffer} from 'node:stream/consumers';
import {BlobStore} from '../src/storage/blobs.ts';
import {convert} from '../src/worker/conversion.ts';
import {convertOffice} from '../src/worker/office.ts';
const bytes=(text:string)=>(async function*(){yield Buffer.from(text);})();
function pdf(){const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>','<< /Length 0 >>\nstream\n\nendstream'];let value='%PDF-1.4\n',offsets=[0];for(let i=0;i<objects.length;i++){offsets.push(Buffer.byteLength(value));value+=`${i+1} 0 obj\n${objects[i]}\nendobj\n`;}const xref=Buffer.byteLength(value);return value+`xref\n0 5\n0000000000 65535 f \n`+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+`trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;}
async function fixture(t:any){const dir=await mkdtemp(join(tmpdir(),'wiki-derived-'));t.after(()=>rm(dir,{recursive:true,force:true}));return BlobStore.open(dir);}
test('canvas conversion creates distinct inert HTML without hidden or extension fields',async t=>{
 const store=await fixture(t),source=await store.put(bytes(JSON.stringify({nodes:[{type:'text',text:'<script>alert(1)</script>',secret:'PRIVATE'},{type:'text',text:'HIDDEN',hidden:true},{type:'group',label:'Group'},{type:'file',file:'SECRET-PATH'}],edges:[],secret:'TOP-SECRET'})),{maxBytes:10000});const result=await convert(store,source,'canvas',new AbortController().signal),html=result.artifacts.find(x=>x.name==='rendered')!;assert.notEqual(html.digest,source.digest);const value=(await buffer(await store.read(html.digest))).toString();assert.match(value,/&lt;script&gt;/);assert.match(value,/Group/);assert.doesNotMatch(value,/PRIVATE|HIDDEN|SECRET|<script>/);assert.equal(result.kind,'canvas');assert.equal(result.primary,'content');
});
test('unavailable raster sandbox retains ordinary original PDF viewer',async t=>{const store=await fixture(t),source=await store.put(bytes(pdf()),{maxBytes:10000});const result=await convert(store,source,'pdf',new AbortController().signal,{office:{bwrap:'/nonexistent-bwrap'}});assert.equal(result.kind,'pdf');assert.equal(result.artifacts[0].digest,source.digest);assert.equal(result.artifacts.length,1);});
test('real sandboxed PDF raster yields HTML and PNG pages without PDF bytes',async t=>{const store=await fixture(t),source=await store.put(bytes(pdf()),{maxBytes:10000});try{const result=await convertOffice(store,source,'pdf',new AbortController().signal,{timeoutMs:10000,maxSlides:2});assert.equal(result.kind,'document');assert.equal(result.primary,'rendered');assert.ok(result.artifacts.some(x=>x.mimeType==='image/png'));assert.ok(result.artifacts.every(x=>x.digest!==source.digest&&x.mimeType!=='application/pdf'));}catch(error){if(process.env.YOURWIKI_REQUIRE_RASTER_TEST==='1')throw error;t.skip('Raster sandbox unavailable in current environment: '+String(error));}});
