import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
export const cards=JSON.parse(readFileSync(new URL('../../../evidence/card-acceptance/cards.json',import.meta.url),'utf8'));
const supplemental={ 'WK-02':['metadata fixture','anonymous text/metadata rejection'], 'YS-01':['local OIDC discovery','password form'], 'YS-02':['profile/directory fixture'], 'YT-01':['anonymous ticket API rejection'], 'YT-06':['ticket fixture UI/API','opt-in title/version conflict mutation'], 'YT-16':['board fixture UI'] };
export function reason(id){
 if(id==='WK-01')return 'Requires disposable Google Drive owner folder, OnlyOffice, OAuth, rclone/copy-switch inventory, concurrent editors and before/after measurements; never run against live Drive';
 if(id.startsWith('NX-'))return 'Post-base feature: requires dedicated integration/device environment and explicit manual evidence; no implemented acceptance automation';
 if(id.startsWith('AI-'))return 'Requires configured local model/automation runner, scoped author permissions and disposable apply/rollback fixtures; not validated by generic page checks';
 if(id.startsWith('YD-'))return 'Requires seeded YourDash timeline/metric fixtures and independent expected calculations; browser scenario pending';
 if(id==='YT-31')return 'MVP Gate requires human usability review, migration rehearsal and approved integration/load/security evidence';
 if(id==='YT-29'||id==='YT-30')return 'Requires disposable import/restore infrastructure and measured load/recovery evidence';
 if(id==='YS-01')return 'OAuth linking, recovery mail, MFA and cross-product sessions require dedicated test identities/manual provider consent';
 return 'Exact acceptance/demo scenario pending dedicated isolated fixtures and assertions; supplemental smoke does not establish this criterion';
}
const wikiChecks={'WK-02:AC4':'specs/wiki-fixture.spec.mjs › WK-02:AC04','WK-04:AC3':'specs/wiki-fixture.spec.mjs › WK-04:AC03'};
export const executableCriteria={...wikiChecks,'YT-06:AC7':'specs/local.spec.mjs › YT-06:AC7 @mutation'};
export const manifest=cards.map(card=>({id:card.id,title:card.title, supplementalTests:supplemental[card.id]??[], criteria:card.acceptance.map((text,i)=>({id:`${card.id}:AC${i+1}`,text,status:wikiChecks[`${card.id}:AC${i+1}`]?'passed-local':'pending',automation:wikiChecks[`${card.id}:AC${i+1}`]?'implemented':executableCriteria[`${card.id}:AC${i+1}`]?'implemented-opt-in':'pending',test:executableCriteria[`${card.id}:AC${i+1}`]??`specs/cards.spec.mjs › ${card.id}:AC${i+1}`,reason:wikiChecks[`${card.id}:AC${i+1}`]?'Local isolated fixture passed; see evidence/wk/browser.txt':executableCriteria[`${card.id}:AC${i+1}`]?'Requires explicit mutation opt-in and dedicated user/space/ticket fixture; runtime not executed':reason(card.id)})),demo:card.demo ? {text:card.demo,status:'pending',test:`specs/cards.spec.mjs › ${card.id}:DEMO`,reason:reason(card.id)} : null}));
if(process.argv[1]===fileURLToPath(import.meta.url)){
 if(cards.length!==63||new Set(cards.map(c=>c.id)).size!==63)throw new Error('Expected 63 unique source cards');
 for(const c of cards)if(!c.id||!c.title||!Array.isArray(c.acceptance)||(c.demo!==null && typeof c.demo!=='string'))throw new Error('Invalid card '+c.id);
 const target=new URL('../manifest.json',import.meta.url),serialized=JSON.stringify(manifest,null,2)+'\n';
 if(process.argv.includes('--check')){if(readFileSync(target,'utf8')!==serialized)throw new Error('Manifest is stale: npm run inventory');}
 else writeFileSync(target,serialized);
 console.log(`${cards.length} cards; ${manifest.reduce((n,c)=>n+c.criteria.length,0)} criteria and ${cards.filter(c=>c.demo).length} demos mapped; runtime status pending`);
}
