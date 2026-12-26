import {waitForGoogle} from './google-wait.ts';
import {ProviderError} from './adapter.ts';
const invalid=()=>new ProviderError('PROVIDER_UNAVAILABLE');

/** Small control-plane JSON only; never use this for document bytes. */
export async function googleJson(response:Response,options:{signal:AbortSignal;maxBytes:number;check?:()=>void|Promise<unknown>}):Promise<Record<string,unknown>>{
 const {signal,maxBytes}=options;if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>1048576||!response.body)throw invalid();
 const reader=response.body.getReader(),bytes=new Uint8Array(maxBytes);let size=0,empty=0;
 const cancel=async ()=>{void reader.cancel().catch(()=>{});};signal.addEventListener('abort',cancel,{once:true});if(signal.aborted)(await cancel());
 const check=async()=>{if(signal.aborted)throw invalid();if(options.check)await waitForGoogle(Promise.resolve().then(()=>{if(signal.aborted)throw invalid();return options.check!();}),signal);if(signal.aborted)throw invalid();};
 try{
  for(;;){await check();const part=await waitForGoogle((reader.read()),signal);await check();if(part.done)break;
   if(size+part.value.byteLength>maxBytes||part.value.byteLength===0&&++empty>65536)throw invalid();bytes.set(part.value,size);size+=part.value.byteLength;
  }
  const value:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,size)));if(!value||typeof value!=='object'||Array.isArray(value))throw invalid();await check();return value as Record<string,unknown>;
 }finally{signal.removeEventListener('abort',cancel);(await cancel());try{reader.releaseLock();}catch{/* Pending cancelled reads own their remaining cleanup. */}}
}
