import { useState } from 'react';
import { ProviderLoginPage } from '@yourworkspace/ui';
import { api } from '../api.ts';
import {wikiLoginStart} from './login-return.ts';

type Locale = 'ru' | 'en';

async function loadProvider(signal: AbortSignal): Promise<'yourspace' | 'external'> {
  const options = await api<{ mode?: string; available?: boolean }>('/api/auth/options', { signal });
  if (options.available === false) throw new Error('Sign-in is unavailable');
  if (options.mode === 'yourspace') return 'yourspace';
  if (options.mode === 'oidc') return 'external';
  throw new Error('Sign-in provider is unavailable');
}

export default function YourSpaceSignIn() {
  const [locale, setLocale] = useState<Locale>(document.documentElement.lang === 'ru' ? 'ru' : 'en');
  const {loginHref,errorCode}=wikiLoginStart(location);

  function changeLocale(nextLocale: Locale) {
    setLocale(nextLocale);
    document.documentElement.lang = nextLocale;
    try {
      const preferences = JSON.parse(localStorage.getItem('yourwiki.preferences') ?? '{}');
      localStorage.setItem('yourwiki.preferences', JSON.stringify({ ...preferences, language: nextLocale }));
    } catch { /* The selected language remains available for this page. */ }
  }

  return <ProviderLoginPage
    product="YourWiki"
    locale={locale}
    onLocaleChange={changeLocale}
    loadProvider={loadProvider}
    loginHref={loginHref}
    errorCode={errorCode}
    hint={locale === 'ru' ? 'Права на документы сохраняются в YourWiki.' : 'Document permissions are managed in YourWiki.'}
  />;
}
