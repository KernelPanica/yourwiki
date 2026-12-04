import { test } from '@playwright/test';
import { cards, reason, executableCriteria } from '../scripts/inventory.mjs';
// Each criterion is independently discoverable and honestly skipped until its exact scenario exists.
for(const card of cards){
 for(const [index,text] of card.acceptance.entries()) if(!executableCriteria[`${card.id}:AC${index+1}`]) if(!['WK-02:4','WK-04:3'].includes(`${card.id}:${index+1}`)) test(`${card.id}:AC${index+1} ${text}`,async()=>{test.skip(true,reason(card.id));});
 if(card.demo) test(`${card.id}:DEMO ${card.demo}`,async()=>{test.skip(true,reason(card.id));});
}
