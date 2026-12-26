import {ProviderError} from './adapter.ts';
type WaitOptions<T>={discard?:(value:T)=>void|Promise<void>;cancelled?:()=>Error};
/** Race a control-plane wait against cancellation and safely dispose of late results. */
export function waitForGoogle<T>(work:Promise<T>,signal:AbortSignal,options:WaitOptions<T>={}):Promise<T>{
 return new Promise(async (resolve,reject)=>{
  let settled=false;
  const cleanup=()=>signal.removeEventListener('abort',abort);
  const abort=()=>{if(settled)return;settled=true;cleanup();reject(options.cancelled?.()??new ProviderError('PROVIDER_UNAVAILABLE'));};
  const discard=async (value:T)=>{try{void Promise.resolve(options.discard?.(value)).catch(()=>{});}catch{/* Disposal cannot retain cancelled work. */}};
  signal.addEventListener('abort',abort,{once:true});
  work.then(async value=>{
   if(settled||signal.aborted){abort();(await discard(value));return;}
   settled=true;cleanup();resolve(value);
  },error=>{
   if(settled)return;if(signal.aborted){abort();return;}
   settled=true;cleanup();reject(error);
  });
  // Recheck after subscribing, including a signal aborted before this wait began.
  if(signal.aborted)abort();
 });
}
export async function discardGoogleResponse(response:Response){void response.body?.cancel().catch(()=>{});}
