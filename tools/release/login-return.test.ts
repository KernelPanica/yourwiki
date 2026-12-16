import {test} from 'node:test';
import assert from 'node:assert/strict';
import {wikiLoginStart} from '../../apps/web/src/auth/login-return.ts';

test('login entry captures the original view, exact query bytes and fragment',()=>{
 for(const path of ['/documents/shared-id?search=a%20b&share=opaque%2Btoken#heading-2','/folders/folder?sort=name#selected','/dashboard?tab=overview#summary','/settings?section=site#maintenance','/recent?q=hello+world#item','/account#profile','/main#section','/?q=%D1%82%D0%B5%D1%81%D1%82#top']){
  const url=new URL(path,'https://wiki.test'),result=wikiLoginStart(url);
  assert.equal(result.returnTo,path);
  assert.equal(new URL(result.loginHref,url).searchParams.get('return'),path);
  assert.equal(result.errorCode,null);
 }
});

test('failure and MFA retries restore the saved destination without accumulating login control parameters',()=>{
 const destination='/documents/shared-id?share=opaque%2Btoken&search=a%20b#heading-2';
 for(const code of ['unavailable','invalid','mfa_required']){
  const url=new URL('/?'+new URLSearchParams({sso:code,returnTo:destination}),'https://wiki.test'),result=wikiLoginStart(url),start=new URL(result.loginHref,url);
  assert.equal(result.returnTo,destination);assert.equal(start.searchParams.get('return'),destination);
  assert.equal(result.errorCode,code);assert.equal(start.searchParams.get('mfa'),code==='mfa_required'?'1':null);
  assert.equal(start.searchParams.has('returnTo'),false);assert.equal(start.searchParams.has('sso'),false);
 }
});

test('login entry falls back safely for malformed, external, auth, API and nonexistent view destinations',()=>{
 for(const value of ['https://outside.test','//outside.test','/\\outside.test','/%2foutside.test','/documents/%2e%2e','/documents/%ZZ','/api/account','/api/auth/logout','/auth/login','/documents/id/delete','/missing']){
  const result=wikiLoginStart({pathname:'/',search:'?'+new URLSearchParams({sso:'invalid',returnTo:value}),hash:''});
  assert.equal(result.returnTo,'/',value);
 }
 assert.equal(wikiLoginStart({pathname:'/',search:'?sso=invalid',hash:''}).returnTo,'/');
});
