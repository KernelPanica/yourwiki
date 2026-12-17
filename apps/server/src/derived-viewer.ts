import type {PreviewManifest} from './preview-manifest.ts';
/** Viewer selection only. Asset endpoints independently enforce current ACLs. */
export function derivedViewer(manifest:PreviewManifest,sourceDigest:string,sourceAllowed:boolean){
 if(sourceAllowed)return manifest;
 const primary=manifest.artifacts.find(asset=>asset.name===manifest.primary);
 if(!['canvas','drawio'].includes(manifest.kind)&&primary&&primary.digest!==sourceDigest)return manifest;
 // A graph viewer fetches source separately. PDF source must never be embedded.
 const html=manifest.artifacts.find(asset=>asset.mimeType==='text/html'&&asset.digest!==sourceDigest);
 return html?{...manifest,kind:'document' as const,primary:html.name,artifacts:manifest.artifacts.filter(asset=>asset.digest!==sourceDigest)}
  :{...manifest,kind:'restricted',primary:'',artifacts:[]};
}
