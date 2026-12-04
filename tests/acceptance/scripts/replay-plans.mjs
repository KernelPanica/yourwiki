import { writeFileSync } from 'node:fs';
import { cards, reason } from './inventory.mjs';
const plans=cards.map(card=>({
 id:card.id,title:card.title,status:'pending',
 fixtureBoundary:card.id.startsWith('WK-')?'Dedicated acceptance user and acceptance-<run> folder; disposable Google owner folder where source integration is required':card.id.startsWith('YS-')?'Dedicated ordinary member, separate administrator, local mail sink and local OIDC clients':card.id.startsWith('YT-')?'Dedicated acceptance user, acceptance-<run> space, seeded types/statuses/tickets; second permission-limited account':card.id.startsWith('YD-')?'Dedicated acceptance-<run> Task space with fixed ticket history, dates, absence calendar and independently calculated expected metrics':card.id.startsWith('AI-')?'Local model only, dedicated rule author, isolated acceptance-<run> space and reversible change set':'Dedicated local integration sandbox; no live account, production connector or personal device data',
 steps:card.demo ? card.demo.split(/\s*→\s*/).map((action,i)=>({step:i+1,action})) : [{step:1,action:card.description.split('Задача\n')[1]?.split('\nДокументы')[0]??card.title}],
 expectedAssertions:card.acceptance.map((expected,i)=>({criterion:`${card.id}:AC${i+1}`,expected,evidenceRequired:'Record observed result and assertion outcome for this exact criterion; retain relevant screenshot/trace/API response with credentials redacted'})),
 missingPrerequisites:reason(card.id),
 evidence:{required:['fixture identifiers and baseline','each criterion assertion result','demo sequence recording or Playwright trace','cleanup result'],privateDirectory:`.private/runs/<run>/${card.id}`}
}));
writeFileSync(new URL('../replay-plans.json',import.meta.url),JSON.stringify(plans,null,2)+'\n');
console.log(`Wrote ${plans.length} source-backed replay plans; none executed`);
