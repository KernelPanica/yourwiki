/** Installation policy can only remove built-in administrative ACL exceptions. */
export type AdminAclExceptions = Readonly<{
 simpleRead:boolean; simpleWrite:boolean; gigaRead:boolean; gigaWrite:boolean; gigaExport:boolean;
}>;
const keys=['simpleRead','simpleWrite','gigaRead','gigaWrite','gigaExport'] as const;
export const defaultAdminAclExceptions:AdminAclExceptions=Object.freeze({simpleRead:true,simpleWrite:true,gigaRead:true,gigaWrite:true,gigaExport:true});
export function adminAclExceptions(input:unknown=undefined):AdminAclExceptions {
 if(input===undefined)return defaultAdminAclExceptions;
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!keys.includes(k as typeof keys[number]))||Object.values(input).some(v=>typeof v!=='boolean'))throw Error('Invalid YOURWIKI_ACL_ADMIN_EXCEPTIONS');
 return Object.freeze({...defaultAdminAclExceptions,...input});
}
export function configuredAdminAclExceptions(env:NodeJS.ProcessEnv):AdminAclExceptions {
 const value=env.YOURWIKI_ACL_ADMIN_EXCEPTIONS;
 if(value===undefined)return defaultAdminAclExceptions;
 try{return adminAclExceptions(JSON.parse(value));}catch{throw Error('Invalid YOURWIKI_ACL_ADMIN_EXCEPTIONS');}
}
