import {mkdtemp,rm} from 'node:fs/promises';

/** Stage privately and clean up on both success and failure. Create the parent before staging. */
export async function withBackupStage<T>(prefix:string,work:(staging:string)=>Promise<T>):Promise<T> {
  const staging=await mkdtemp(prefix);
  try {
    return await work(staging);
  } finally {
    await rm(staging,{recursive:true,force:true});
  }
}
