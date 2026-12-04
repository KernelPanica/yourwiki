import { test, expect } from '@playwright/test';
import { origins, local } from '../settings.mjs';
// Redirects to Google/production SSO must never leave the loopback environment.
test.beforeEach(async ({context}) => {
  await context.route('**/*',route => {
    const u=new URL(route.request().url());
    return ['http:','https:'].includes(u.protocol) && !['localhost','127.0.0.1','[::1]'].includes(u.hostname) ? route.abort('blockedbyclient') : route.continue();
  });
});
async function json(request,url,status=200) {
  const response=await request.get(url,{maxRedirects:0});
  expect(response.status(),url).toBe(status);
  expect(response.headers()['content-type']).toContain('application/json');
  return response.json();
}
test('YS-01 @smoke public OIDC discovery advertises local issuer',async({request})=>{
  const data=await json(request,origins.space+'/.well-known/openid-configuration');
  expect(data.issuer).toBe(origins.space);
  for(const key of ['authorization_endpoint','token_endpoint','jwks_uri']) expect(new URL(data[key]).origin).toBe(origins.space);
  expect(data.response_types_supported).toContain('code');
});
test('YS-01 @smoke sign-in contains password form without submitting credentials',async({page})=>{
  await page.goto(origins.space+'/login');
  await expect(page.locator('input[type="password"]')).toBeVisible();
  await expect(page.locator('form').filter({has:page.locator('input[type="password"]')})).toBeVisible();
});
test('YS-02 @authenticated profile and directory render for dedicated user',async({page})=>{
  test.skip(!local.spacePersonId,'Set spacePersonId for dedicated acceptance user after local sign-in');
  await page.goto(origins.space+'/people/'+encodeURIComponent(local.spacePersonId));
  await expect(page).toHaveURL(new RegExp('/people/'+encodeURIComponent(local.spacePersonId)+'$'));
  await expect(page.locator('h1')).toBeVisible();
  await page.goto(origins.space+'/people');
  await expect(page).toHaveURL(/\/people$/);
  await expect(page.locator('a[href="/people/'+local.spacePersonId+'"]').first()).toBeVisible();
});
test('WK-02 @smoke unauthenticated document text and metadata cannot be read',async({playwright})=>{
  const anon=await playwright.request.newContext();
  try { for(const suffix of ['', '/text']) await json(anon,origins.wiki+'/api/documents/00000000-0000-4000-8000-000000000000'+suffix,401); }
  finally {await anon.dispose();}
});
test('WK-02 @authenticated known fixture metadata matches expected title',async({request,page})=>{
  test.skip(!local.wikiDocumentId || !local.wikiDocumentTitle,'Set wikiDocumentId and wikiDocumentTitle from isolated acceptance folder');
  const account=await json(request,origins.wiki+'/api/account');
  expect(account.user.id).toBeTruthy();
  const doc=await json(request,origins.wiki+'/api/documents/'+encodeURIComponent(local.wikiDocumentId));
  expect(doc.title).toBe(local.wikiDocumentTitle);
  await page.goto(origins.wiki+'/documents/'+encodeURIComponent(local.wikiDocumentId));
  await expect(page.getByText(local.wikiDocumentTitle,{exact:true}).first()).toBeVisible();
});
test('YT-01 @smoke anonymous ticket API rejects access',async({playwright})=>{
  const anon=await playwright.request.newContext();
  try {await json(anon,origins.task+'/api/v1/tickets',401);} finally {await anon.dispose();}
});
test('YT-06 @authenticated ticket deep link shows seeded title',async({request,page})=>{
  test.skip(!local.taskKey || !local.taskTitle,'Set taskKey and taskTitle in isolated acceptance space');
  const ticket=await json(request,origins.task+'/api/v1/tickets/'+encodeURIComponent(local.taskKey));
  expect(ticket.title).toBe(local.taskTitle);
  const list=await json(request,origins.task+'/api/v1/tickets?spaceId='+encodeURIComponent(ticket.spaceId));
  expect(list.items.some(item=>item.key===local.taskKey && item.title===local.taskTitle),'Seed ticket appears in its visible space list').toBe(true);
  await page.goto(origins.task+'/tickets/'+encodeURIComponent(local.taskKey));
  await expect(page.getByText(local.taskTitle,{exact:true}).first()).toBeVisible();
});
test('YT-16 @authenticated board deep link renders seeded board name',async({request,page})=>{
  test.skip(!local.boardId || !local.boardName,'Set boardId and boardName in isolated acceptance space');
  const boards=await json(request,origins.task+'/api/v1/boards');
  expect(boards.items.some(board=>board.id===local.boardId),'Seed board appears in visible board list').toBe(true);
  await page.goto(origins.task+'/boards/'+encodeURIComponent(local.boardId));
  await expect(page.getByText(local.boardName,{exact:true}).first()).toBeVisible();
});
test('YT-06:AC7 @mutation stale version rejects overwrite and title persists',async({request},info)=>{
  test.skip(process.env.ACCEPTANCE_ALLOW_MUTATIONS!=='1','Explicit opt-in ACCEPTANCE_ALLOW_MUTATIONS=1 required');
  test.skip(!local.mutation,'Configure mutation fixture dedicated user, space and ticket');
  const fixture=local.mutation;
  expect(fixture.namespace).toMatch(/^acceptance-[a-z0-9-]+$/);
  const me=await json(request,origins.task+'/api/v1/me');
  expect(me.user.id).toBe(fixture.userId);
  const url=origins.task+'/api/v1/tickets/'+encodeURIComponent(fixture.ticketKey);
  const before=await json(request,url);
  expect(before.spaceId).toBe(fixture.spaceId);
  expect(before.title.startsWith(fixture.namespace+' ')).toBe(true);
  const headers={'x-yourtask-csrf':me.csrfToken,origin:origins.task};
  const title=fixture.namespace+' '+Date.now();
  let changed=false;
  try {
    const save=await request.patch(url,{maxRedirects:0,headers,data:{version:before.version,title}});
    expect(save.status()).toBe(200);changed=true;
    const current=await json(request,url);
    expect(current.title).toBe(title);expect(current.version).toBeGreaterThan(before.version);
    const stale=await request.patch(url,{maxRedirects:0,headers,data:{version:before.version,title:fixture.namespace+' stale'}});
    expect(stale.status()).toBe(409);
    expect((await json(request,url)).title).toBe(title);
    await info.attach('version-conflict-evidence',{body:JSON.stringify({card:'YT-06',beforeVersion:before.version,afterVersion:current.version,staleStatus:stale.status()}),contentType:'application/json'});
  } finally {
    if(changed){
      const current=await json(request,url);
      // Never overwrite an unrelated concurrent edit during cleanup.
      expect(current.title,'Fixture changed concurrently; manual cleanup required').toBe(title);
      const restore=await request.patch(url,{maxRedirects:0,headers,data:{version:current.version,title:before.title}});
      expect(restore.status(),'Restore original fixture title').toBe(200);
    }
  }
});
test('YS-01 @smoke Wiki ecosystem switcher pins Space and sorts remaining names',async({page})=>{
  await page.goto(origins.wiki+'/');
  await page.locator('.appswitch-trigger').click();
  const names=await page.locator('.appswitch-name').allTextContents();
  expect(names.length).toBeGreaterThanOrEqual(2);expect(names[0]).toBe('YourSpace');
  expect(names.slice(1)).toEqual([...names.slice(1)].sort((a,b)=>a.localeCompare(b,'en',{sensitivity:'base'})));
  await expect(page.locator('.appswitch-item[aria-current="true"]')).toHaveAttribute('href','/');
});
test('WK-02 @authenticated reader fixture exposes read-only capabilities',async({request})=>{
  test.skip(!local.wikiReadOnlyDocumentId,'Set wikiReadOnlyDocumentId for a dedicated reader without inherited write rights');
  const doc=await json(request,origins.wiki+'/api/documents/'+encodeURIComponent(local.wikiReadOnlyDocumentId));
  expect(doc.capabilities.write).toBe(false);expect(doc.title).toBeTruthy();
});
test('YS-02 @authenticated ordinary member cannot edit protected participation fields',async({page})=>{
  test.skip(!local.spacePersonId || !local.spaceOrdinaryMember,'Requires dedicated non-admin member; set spaceOrdinaryMember true');
  await page.goto(origins.space+'/people/'+encodeURIComponent(local.spacePersonId)+'/edit?section=contacts');
  await expect(page).not.toHaveURL(/\/login/);
  await expect(page.locator('input[name="fullName"]')).toBeVisible();
  for(const name of ['roleTitle','membershipStatus','joinedAt']) await expect(page.locator(`[name="${name}"]`)).toHaveCount(0);
});
test('WK-04 @mutation personal language and TUI preferences persist and restore',async({request,page})=>{
  test.skip(process.env.ACCEPTANCE_ALLOW_MUTATIONS!=='1'||!local.wikiMutationUserId,'Explicit opt-in and dedicated wikiMutationUserId required');
  const account=await json(request,origins.wiki+'/api/account');expect(account.user.id).toBe(local.wikiMutationUserId);
  const url=origins.wiki+'/api/account/preferences',before=await json(request,url);
  const headers={origin:origins.wiki,'x-csrf-token':account.csrf};
  try {
    await page.goto(origins.wiki+'/account');
    await page.locator('.account-language-switcher button[lang="en"]').click();
    await expect(page.locator('html')).toHaveAttribute('lang','en');
    await page.locator('#account-theme').selectOption('terminal');
    await expect(page.locator('html')).toHaveAttribute('data-theme','terminal');
    await expect(page.getByRole('switch')).toBeDisabled();
    await page.reload();
    await expect(page.locator('#account-theme')).toHaveValue('terminal');
    await expect(page.locator('html')).toHaveAttribute('data-animations','off');
    expect((await json(request,url)).language).toBe('en');
  } finally {
    const current=await json(request,url);
    const response=await request.put(url,{maxRedirects:0,headers,data:{...before,animations:!!before.animations,baseRevision:current.revision}});
    expect(response.status(),'Restore dedicated user preferences').toBe(200);
  }
});
