import {isDeepStrictEqual} from 'node:util';

export interface JobInput {kind:string; key:string; payload:Record<string,unknown>; maxAttempts?:number}
export function encodeJob(input:JobInput) {
  const max=input.maxAttempts??5;
  if(!/^[a-z][a-z0-9_.-]{0,63}$/.test(input.kind)||!input.key||input.key.length>512||!Number.isInteger(max)||max<1||max>100)throw Error('Invalid job metadata');
  const encoded=JSON.stringify(input.payload);
  if(!encoded||Buffer.byteLength(encoded)>65536||!isDeepStrictEqual(JSON.parse(encoded),input.payload))throw Error('Invalid JSON job payload');
  return {max,encoded};
}
export function jobKinds(kind?:string|readonly string[]) {
  const args=kind===undefined?[]:typeof kind==='string'?[kind]:[...kind];
  if(kind!==undefined&&(!args.length||args.length>16||new Set(args).size!==args.length||args.some(v=>typeof v!=='string'||!/^[a-z][a-z0-9_.-]{0,63}$/.test(v))))throw Error('Invalid job kind');
  return args;
}
export function failureCode(code:string) {
  if(!/^[A-Z][A-Z0-9_]{0,63}$/.test(code))throw Error('Invalid job failure metadata');
}
