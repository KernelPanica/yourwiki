export const apiKeyPagePaths = ['/API','/api','/API/','/api/'] as const;
export const apiSessionScriptPath = '/api/assets/sdk-session-heartbeat.js';
export const apiKeyCssPath = '/api/assets/sdk-api-keys.css';
export const apiKeyStyles = `
:root{font:16px/1.5 Raleway,system-ui,sans-serif;--bg:var(--yws-color-surface-subtle);--card:var(--yws-color-surface);--fg:var(--yws-color-text);--line:var(--yws-color-border);--muted:var(--yws-color-text-secondary)}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg)}main{max-width:48rem;padding:2rem 1rem;margin:auto}header{display:flex;align-items:center;justify-content:space-between}a{color:inherit}h1{font-size:2rem;margin:2rem 0 1rem}h2{font-size:1.15rem;margin:0 0 .75rem}section{background:var(--card);border:1px solid var(--line);border-radius:.7rem;padding:1.2rem;margin:1rem 0}label{display:grid;gap:.3rem;flex:1;min-width:0}input,button{font:inherit;border:1px solid var(--line);border-radius:.4rem;padding:.45rem .7rem;color:inherit;background:var(--bg)}button{cursor:pointer}form>button{margin-top:.8rem}input{width:100%;min-width:0}.fields,li{display:flex;gap:1rem;align-items:end}ul{padding:0;list-style:none}li{align-items:center;justify-content:space-between;border-top:1px solid var(--line);padding:.65rem 0;overflow-wrap:anywhere}small,p{color:var(--muted)}small{display:block}li form{flex-shrink:0}li button{margin:0;white-space:nowrap}code{overflow-wrap:anywhere}@media(max-width:34rem){.fields{display:grid;gap:.65rem}main{padding:1rem}h1{margin-top:1.2rem}}`;
const escapeHtml = (value:string) => value.replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!));

export interface ApiKeyManagementPage {
  product:string;
  keys:ReadonlyArray<{id:string;label:string;expiresAt:string|null;revoked:boolean}>;
  issuedToken?:string;
  csrfToken?:string;
  scopeDescription?:string;
  error?:string;
}

export function renderApiKeyManagement(page:ApiKeyManagementPage):string {
  const hidden = (name:string,value:string) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
  const csrf = hidden('csrfToken',page.csrfToken ?? '');
  const rows = page.keys.map(key => {
    const expired = !!key.expiresAt && Date.parse(key.expiresAt) <= Date.now();
    const status = key.revoked ? 'Отозван' : expired ? 'Истёк' : 'Действует';
    const date = key.expiresAt ? new Date(key.expiresAt).toLocaleString('ru-RU',{timeZone:'UTC'})+' UTC' : 'Без срока';
    const revoke = key.revoked || expired ? '' : `<form method="post" action="/API">${csrf}${hidden('action','revoke')}${hidden('id',key.id)}<button>Отозвать</button></form>`;
    return `<li><div><strong>${escapeHtml(key.label)}</strong><small>${status} · ${escapeHtml(date)}</small></div>${revoke}</li>`;
  }).join('');
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Ключи API · ${escapeHtml(page.product)}</title><link rel="stylesheet" href="${apiKeyCssPath}"><script src="${apiKeyThemePath}"></script><script defer src="${apiSessionScriptPath}"></script></head><body><main>
<header><strong>${escapeHtml(page.product)}</strong><a href="/">В приложение</a></header><h1>Ключи API</h1>
${page.error ? '<p role="alert">'+escapeHtml(page.error)+'</p>' : ''}
${page.issuedToken ? '<section role="status"><h2>Ключ создан</h2><p>Скопируйте ключ сейчас. Он показывается один раз.</p><input readonly aria-label="Новый ключ" autocomplete="off" value="'+escapeHtml(page.issuedToken)+'"><p><a href="/API">Вернуться к списку ключей</a></p></section>' : ''}
<section><h2>Выдать ключ</h2>${page.scopeDescription ? '<p>'+escapeHtml(page.scopeDescription)+'</p>' : ''}<form method="post" action="/API">${csrf}${hidden('action','issue')}<div class="fields"><label>Название<input name="label" required maxlength="100" placeholder="Например, отчёт команды"></label><label>Действует до (UTC)<input type="datetime-local" name="expiresAt" required></label></div><button>Выдать ключ</button></form></section>
<section><h2>Выданные ключи</h2>${rows ? '<ul>'+rows+'</ul>' : '<p>Пока нет ключей.</p>'}</section></main></body></html>`;
}

/** HTML datetime-local on this form is explicitly UTC. Reject impossible calendar dates. */
export function apiKeyExpirySeconds(value:unknown,now=Date.now()):number|undefined {
  if(typeof value !== 'string')return;
  const match=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2})(?:\.(\d{3}))?)?Z?$/.exec(value);
  if(!match)return;
  const iso=match[1]+':'+(match[2]??'00')+'.'+(match[3]??'000')+'Z';
  const date=Date.parse(iso);
  if(!Number.isFinite(date)||new Date(date).toISOString()!==iso)return;
  const seconds=Math.floor(date/1000)-Math.floor(now/1000);
  return seconds>0 ? seconds : undefined;
}

export const apiKeyRevokeRedirect = {status:303, location:'/API'} as const;

interface KeyFormActions {
  issue(label:string,expiresAt:string,ttlSeconds:number):Promise<string>|string;
  revoke(id:string):Promise<void>|void;
}

export type KeyFormResult =
  | {kind:'invalid'; message:string}
  | {kind:'issued'; token:string}
  | {kind:'revoked'};

/** The caller verifies the session, role, origin and CSRF before dispatch. */
export async function submitApiKeyForm(input:unknown,actions:KeyFormActions):Promise<KeyFormResult> {
  const invalid = {kind:'invalid',message:'Проверьте название ключа и будущую дату окончания (UTC).'} as const;
  if (!input || typeof input!=='object' || Array.isArray(input)) return invalid;
  const form=input as Record<string,unknown>;
  if (form.action==='revoke') {
    if (Object.keys(form).some(key=>!['action','csrfToken','id'].includes(key)) ||
        typeof form.id!=='string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(form.id)) return invalid;
    await actions.revoke(form.id);
    return {kind:'revoked'};
  }
  if (form.action!=='issue' || Object.keys(form).some(key=>!['action','csrfToken','label','expiresAt'].includes(key)) ||
      typeof form.label!=='string' || typeof form.expiresAt!=='string') return invalid;
  const label=form.label.trim();
  const ttl=apiKeyExpirySeconds(form.expiresAt);
  if (!label || label.length>100 || ttl===undefined) return invalid;
  return {kind:'issued',token:await actions.issue(label,form.expiresAt,ttl)};
}

export const apiKeyThemePath = '/api/assets/sdk-api-theme.js';

const preferenceStores = {
  YourSpace: {key:'yourspace.theme',json:false},
  YourTask: {key:'yourtask.theme',json:false},
  YourWiki: {key:'yourwiki.preferences',json:true},
  YourDash: {key:'yourdash.preferences.v1',json:true},
} as const;

/** A static same-origin script. Each installed service exposes its own preference key. */
export function apiKeyThemeScript(product:keyof typeof preferenceStores, mode: "light" | "dark" | "adaptive" = "adaptive"):string {
  const accent = `(() => {
    const key = ${JSON.stringify('yws.' + product.toLowerCase() + '.accent')};
    function restore() {
      try {
        const value = localStorage.getItem(key);
        const dataset = document.documentElement.dataset;
        if (['blue','olive','orange','purple','green'].includes(value)) dataset.ywsAccent = value;
        else delete dataset.ywsAccent;
      } catch {}
    }
    restore();
    if (typeof window !== 'undefined') window.addEventListener('storage', e => { if (!e.key || e.key === key) restore(); });
  })();`;
  if (mode !== "adaptive") return accent + `document.documentElement.dataset.theme = ${JSON.stringify(mode)};`;
  const {key,json}=preferenceStores[product];
  return accent + `(() => {
    const key = ${JSON.stringify(key)};
    function apply() {
      let preference;
      try {
        const saved = localStorage.getItem(key);
        preference = ${json ? "saved && JSON.parse(saved)?.theme" : "saved"};
      } catch {}
      const allowed = ${JSON.stringify(product==='YourWiki'?['light','dark','terminal']:['light','dark'])};
      document.documentElement.dataset.theme = allowed.includes(preference) ? preference : 'auto';
    }
    apply();
    window.addEventListener('storage', event => { if (!event.key || event.key === key) apply(); });
  })();`;
}
