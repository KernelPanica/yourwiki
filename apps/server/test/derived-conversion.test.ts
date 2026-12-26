import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buffer} from 'node:stream/consumers';
import {BlobStore} from '../src/storage/blobs.ts';
import {convert,ConversionError} from '../src/worker/conversion.ts';
import {convertOffice} from '../src/worker/office.ts';
const bytes=(text:string)=>(async function*(){yield Buffer.from(text);})();
function pdf(){const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>','<< /Length 0 >>\nstream\n\nendstream','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R >>'];let value='%PDF-1.4\n',offsets=[0];for(let i=0;i<objects.length;i++){offsets.push(Buffer.byteLength(value));value+=`${i+1} 0 obj\n${objects[i]}\nendobj\n`;}const xref=Buffer.byteLength(value);return value+`xref\n0 6\n0000000000 65535 f \n`+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;}
async function fixture(t:any){const dir=await mkdtemp(join(tmpdir(),'wiki-derived-'));t.after(async ()=>(await rm(dir,{recursive:true,force:true})));return (await BlobStore.open(dir));}
(test('canvas conversion creates distinct inert HTML without hidden or extension fields',async t=>{
 const store=await fixture(t),source=await store.put(bytes(JSON.stringify({nodes:[{type:'text',text:'<script>alert(1)</script>',secret:'PRIVATE'},{type:'text',text:'HIDDEN',hidden:true},{type:'group',label:'Group'},{type:'file',file:'SECRET-PATH'}],edges:[],secret:'TOP-SECRET'})),{maxBytes:10000});const result=await convert(store,source,'canvas',new AbortController().signal),html=result.artifacts.find(x=>x.name==='rendered')!;assert.notEqual(html.digest,source.digest);const value=(await buffer(await store.read(html.digest))).toString();assert.match(value,/&lt;script&gt;/);assert.match(value,/Group/);assert.doesNotMatch(value,/PRIVATE|HIDDEN|SECRET|<script>/);assert.equal(result.kind,'canvas');assert.equal(result.primary,'content');
}));
(test('unavailable raster sandbox retains ordinary original PDF viewer',async t=>{const store=await fixture(t),source=await store.put(bytes(pdf()),{maxBytes:10000});const result=await convert(store,source,'pdf',new AbortController().signal,{office:{bwrap:'/nonexistent-bwrap'}});assert.equal(result.kind,'pdf');assert.equal(result.artifacts[0].digest,source.digest);assert.equal(result.artifacts.length,1);}));
(test('real sandboxed PDF raster yields HTML and PNG pages without PDF bytes',async t=>{const store=await fixture(t),source=await store.put(bytes(pdf()),{maxBytes:10000});try{const result=await convertOffice(store,source,'pdf',new AbortController().signal,{timeoutMs:10000,maxSlides:2});assert.equal(result.kind,'document');assert.equal(result.primary,'rendered');t.diagnostic(JSON.stringify(result.artifacts.map(x=>[x.name,x.size])));assert.deepEqual(result.artifacts.filter(x=>x.mimeType==='image/png').map(x=>x.name).sort(),['slide-1.png','slide-2.png']);const html=(await buffer(await store.read(result.artifacts[0].digest))).toString();for(const name of ['slide-1.png','slide-2.png'])assert.ok(html.includes(name));assert.ok(result.artifacts.every(x=>x.digest!==source.digest&&x.mimeType!=='application/pdf'));}catch(error){if(process.env.YOURWIKI_REQUIRE_RASTER_TEST==='1'||!(error instanceof ConversionError))throw error;t.skip('Raster sandbox unavailable in current environment: '+String(error));}}));

(test('drawio plain and compressed models derive only visible vertex labels',async t=>{
 const {deflateRawSync}=await import('node:zlib'),{drawioPreviewHtml}=await import('../src/worker/graph-preview.ts');
 const model='<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="v" parent="1" vertex="1" value="Visible" private="SECRET"/><mxCell id="hidden" parent="1" visible="0"/><mxCell id="h" parent="hidden" vertex="1" value="HIDDEN"/><mxCell id="collapse" parent="1" collapsed="1"/><mxCell id="c" parent="collapse" vertex="1" value="COLLAPSED"/><mxCell id="edge" parent="1" edge="1" value="EDGE"/><mxCell id="markup" parent="1" vertex="1" value="&lt;span&gt;HTML&lt;/span&gt;"/></root></mxGraphModel>';
 const compressed=deflateRawSync(Buffer.from(encodeURIComponent(model))).toString('base64');
 for(const source of [model,`<mxfile><diagram>${compressed}</diagram></mxfile>`]){const html=drawioPreviewHtml(source);assert.match(html,/Visible/);assert.doesNotMatch(html,/SECRET|HIDDEN|COLLAPSED|EDGE|HTML|mxCell|private/);}
 const store=await fixture(t),source=await store.put(bytes(model),{maxBytes:10000});const result=await convert(store,source,'drawio',new AbortController().signal);assert.equal(result.kind,'drawio');assert.ok(result.artifacts.some(x=>x.name==='rendered'&&x.digest!==source.digest));
}));
(test('unsupported graphs, cycles and decompression bombs retain authorized source viewer',async t=>{
 const {deflateRawSync}=await import('node:zlib'),{drawioPreviewHtml}=await import('../src/worker/graph-preview.ts');
 const cycle='<mxGraphModel><root><mxCell id="a" parent="b" vertex="1" value="Secret"/><mxCell id="b" parent="a"/></root></mxGraphModel>';
 assert.throws(()=>drawioPreviewHtml(cycle));const bomb=deflateRawSync(Buffer.alloc(9*1024**2,65)).toString('base64');const xml=`<mxfile><diagram>${bomb}</diagram></mxfile>`;assert.throws(()=>drawioPreviewHtml(xml));
 const store=await fixture(t);for(const sourceText of [cycle,xml]){const source=await store.put(bytes(sourceText),{maxBytes:100000});const result=await convert(store,source,'drawio',new AbortController().signal);assert.equal(result.primary,'content');assert.equal(result.artifacts.length,1);assert.equal(result.artifacts[0].digest,source.digest);}
 const canvas=await store.put(bytes('{"nodes":[{"type":"text","text":"Visible"}],"edges":[]}'),{maxBytes:1000});const limited=await convert(store,canvas,'canvas',new AbortController().signal,{outputLimit:1});assert.equal(limited.artifacts.length,1);
}));


(test('native Draw.io emits plain cell labels and rejects unsupported custom object envelopes',async()=>{
 const {drawioPreviewHtml}=await import('../src/worker/graph-preview.ts');const source={format:'yourwiki',version:1,kind:'drawio',data:{order:['page'],pages:{page:{order:['0','1','v'],cells:{'0':{tag:'mxCell',attrs:{id:'0'}},'1':{tag:'mxCell',attrs:{id:'1',parent:'0'}},v:{tag:'mxCell',attrs:{id:'v',parent:'1',vertex:'1',value:'Visible',secret:'HIDDEN'}}}}}}};
 assert.match(drawioPreviewHtml(JSON.stringify(source)),/Visible/);assert.doesNotMatch(drawioPreviewHtml(JSON.stringify(source)),/HIDDEN/);source.data.pages.page.cells.v.tag='UserObject';assert.throws(()=>drawioPreviewHtml(JSON.stringify(source)));
}));
