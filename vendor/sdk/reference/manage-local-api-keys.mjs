// Run with Node 24+ in an application with @yourworkspace/service installed.
import assert from 'node:assert/strict';
import {submitApiKeyForm} from '@yourworkspace/service/api-key-management';

// Deterministic fixture. In a product the callbacks use its persistent key service.
// Call this after the product's authentication, authorization, origin and CSRF checks.
const events=[];
const actions={
  issue: async label=>{events.push(label);return 'example-only';},
  revoke: async id=>{events.push(id);},
};
const result=await submitApiKeyForm({action:'issue',label:'Отчёт',expiresAt:'2099-01-01T10:00'},actions);
assert.deepEqual(result,{kind:'issued',token:'example-only'});
assert.deepEqual(events,['Отчёт']);
