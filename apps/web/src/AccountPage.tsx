import {lazy,Suspense} from 'react';
import type {Account} from './api.ts';
import {GuideHint} from './Onboarding.tsx';
import {tr} from './administration/shared.tsx';
import './account-profile.css';
import './account-compact.css';

const AccountPreferences=lazy(()=>import('./administration/AccountPreferences.tsx'));
const GoogleIdentityPanel=lazy(()=>import('./GoogleIdentityPanel.tsx'));
const AccountSessions=lazy(()=>import('./AccountSessions.tsx'));

export default function AccountPage({account,onSessionLost}:{account:Account;onSessionLost:()=>void}){
 const role=account.user.adminRole;
 return <main id="content" className="account-page account-hub">
  <p className="eyebrow">YourWiki</p><h1>{tr('Мой аккаунт','My account')}</h1>
  <div className="account-layout">
   <div className="account-settings">
    <Suspense fallback={<p role="status">{tr('Загрузка…','Loading…')}</p>}><AccountPreferences csrf={account.csrf} onSessionLost={onSessionLost}/></Suspense>
    <Suspense fallback={<p role="status">{tr('Загрузка…','Loading…')}</p>}><AccountSessions csrf={account.csrf} onSessionLost={onSessionLost}/></Suspense>
    {!account.yourspace&&account.features?.googleIdentity&&<Suspense fallback={<p role="status">{tr('Загрузка…','Loading…')}</p>}><GoogleIdentityPanel csrf={account.csrf} onSessionLost={onSessionLost}/></Suspense>}
   </div>
   <aside className="account-identity">
    <div className="profile-card"><span className="avatar" aria-hidden="true">{account.user.displayName.slice(0,1).toUpperCase()}</span><div><h2>{account.user.displayName}</h2><p className="muted">@{account.user.username}</p></div></div>
    <dl><dt>{tr('Группы','Groups')}</dt><dd>{account.user.groups.map(group=>group.name).join(', ')||'—'}</dd><dt>{tr('Роль','Role')}</dt><dd>{role==='giga'?tr('Гигаадмин','Super administrator'):role==='simple'?tr('Администратор','Administrator'):tr('Участник','Member')}</dd></dl>
    {account.yourspace&&<a className="account-space-link" href={account.yourspace.profileUrl}>{tr('Профиль и безопасность в YourSpace','Profile and security in YourSpace')}</a>}
    {account.yourspace&&<GuideHint topic="profile"/>}
   </aside>
  </div>
 </main>;
}
