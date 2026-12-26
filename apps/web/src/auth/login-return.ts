import {safeLoginReturn} from '@yourworkspace/client/return-path';
/** These are the browser view routes; resource ACLs are checked after authentication. */
const viewPath=(pathname:string)=>/^\/(?:$|API\/?$|api\/?$|account$|settings$|recent$|main$|dashboard$|(?:documents|folders)\/[^/]+$)/.test(pathname);
export function wikiLoginStart(location:{pathname:string;search:string;hash:string}){
 const params=new URLSearchParams(location.search),errorCode=params.get('sso');
 // Read the browser fragment before leaving the page: it is never sent with the initial HTTP request.
 const returnTo=safeLoginReturn(errorCode?params.get('returnTo'):location.pathname+location.search+location.hash,viewPath);
 const query=new URLSearchParams({return:returnTo});if(errorCode==='mfa_required')query.set('mfa','1');
 return {returnTo,errorCode,loginHref:'/api/auth/yourspace/start?'+query};
}
