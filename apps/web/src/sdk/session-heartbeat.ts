import { sessionBannerMarkup } from './session-banner-template.js';

interface SessionHeartbeatOptions {
  signInHref: () => string;
  attachTo?: HTMLElement | null;
  retainEditor?: () => boolean;
  onExpire: (retainingEditor: boolean, rejected: boolean) => void;
}

export function startSessionHeartbeat({signInHref, attachTo, retainEditor, onExpire}: SessionHeartbeatOptions) {
  const request = new AbortController();
  const wrapper = document.createElement('div');
  wrapper.className = 'yws-session-heartbeat';
  wrapper.hidden = true;
  wrapper.innerHTML = sessionBannerMarkup;
  const fallback = wrapper.querySelector('template')!;
  const timer = document.createElement('div');
  timer.className = 'yws-session-countdown';
  timer.setAttribute('role','timer');
  timer.setAttribute('aria-live','off');
  // A modal makes the rest of the page inert, including the sign-in link.
  // Mount in the active dialog while it is open, then restore the normal host.
  function placeBanner() {
    const modal = document.querySelector<HTMLElement>('dialog[open]:modal:not([hidden]):not([inert])');
    const host = modal?.querySelector<HTMLElement>('.yws-dialog-body') ?? modal ??
      (attachTo?.isConnected ? attachTo : document.querySelector<HTMLElement>('[data-yws-session-host]'));
    wrapper.toggleAttribute('data-in-flow', !!host);
    const parent = host ?? document.body;
    if (wrapper.parentElement !== parent) parent.prepend(wrapper);
  }
  const placement = new MutationObserver(placeBanner);

  let expiration: number | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let probeRunning = false, ended = false;
  let failedProbes = 0;
  let alert: HTMLElement | undefined;
  let phase: 'checking' | 'degraded' | 'ended' | undefined;

  function show(next: NonNullable<typeof phase>, keepingEditor = false) {
    if (phase === next) return;
    phase = next;
    alert?.remove();
    alert = fallback.content.firstElementChild!.cloneNode(true) as HTMLElement;
    const ru = /^ru(?:-|$)/i.test(document.documentElement.lang);
    const title = alert.querySelector('.yws-banner-title')!;
    const description = alert.querySelector('.yws-banner-description')!;
    const signIn = alert.querySelector('a')!;
    if (next === 'checking') {
      alert.classList.replace('yws-banner--error','yws-banner--warning');
      alert.setAttribute('role','status');
      title.textContent = ru ? 'Нестабильная связь с сервером' : 'The connection to the server is unstable';
      description.textContent = ru
        ? 'Проверяем соединение снова.'
        : 'Retrying the connection.';
    } else if (next === 'degraded') {
      title.textContent = ru ? 'Нет связи с системой входа' : 'Connection to the sign-in service was lost';
      description.textContent = ru
        ? 'Сохраните изменения до конца отсчёта.'
        : 'Save your changes before the countdown ends.';
    } else {
      title.textContent = ru ? 'Сессия завершена' : 'Your session ended';
      description.textContent = keepingEditor
        ? (ru ? 'Скопируйте изменения из открытого редактора перед перезагрузкой.' : 'Copy changes from the open editor before reloading.')
        : (ru ? 'Войдите снова, чтобы продолжить работу.' : 'Sign in again to continue.');
    }
    signIn.textContent = ru ? 'Войти снова' : 'Sign in again';
    signIn.hidden = next !== 'ended';
    if (next === 'ended') {
      signIn.href = signInHref();
      if (keepingEditor) {
        signIn.target = '_blank';
        signIn.rel = 'noopener';
      }
    }
    placeBanner();
    placement.observe(document.body, {subtree:true, childList:true, attributes:true, attributeFilter:['open','inert']});
    wrapper.hidden = false;
    wrapper.prepend(alert);
    if (next === 'degraded') alert.querySelector('.yws-banner-actions')!.append(timer);
    else timer.remove();
  }

  function expire() {
    if (ended || request.signal.aborted) return;
    ended = true;
    clearTimeout(timeout);
    clearInterval(ticker);
    request.abort();
    const retaining = retainEditor?.() === true;
    onExpire(retaining,true);
    show('ended', retaining);
  }

  function tick() {
    if (expiration === undefined) return;
    const seconds = Math.ceil((expiration - Date.now()) / 1000);
    if (seconds <= 0) { show('checking'); return; }
    show('degraded');
    const ru = /^ru(?:-|$)/i.test(document.documentElement.lang);
    const display = String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
    if (timer.textContent !== display) {
      timer.textContent = display;
      timer.setAttribute('aria-label', ru ? 'До завершения сессии ' + seconds + ' с' : 'Session ends in ' + seconds + ' s');
    }
  }

  function checking(offline = false) {
    if (ended || request.signal.aborted) return;
    if (expiration !== undefined) { tick(); return; }
    if (offline || ++failedProbes >= 2) show('checking');
  }

  function recovered() {
    expiration = undefined;
    failedProbes = 0;
    phase = undefined;
    alert?.remove();
    alert = undefined;
    timer.remove();
    placement.disconnect();
    wrapper.hidden = true;
  }

  async function probe() {
    if (probeRunning || ended || request.signal.aborted) return;
    clearTimeout(timeout);
    probeRunning = true;
    try {
      const response = await fetch('/api/session/heartbeat', {
        cache: 'no-store', credentials: 'same-origin', redirect: 'error',
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(12000)]),
      });
      const result = await response.json().catch(() => null);
      if (request.signal.aborted || ended) return;
      if (response.status === 401) { expire(); return; }
      if (response.ok && result?.state === 'ok') recovered();
      else if (response.status === 503 && result?.code === 'IDENTITY_UNAVAILABLE' &&
        result?.state === 'degraded' && Number.isSafeInteger(result.expiresAt)) {
        failedProbes = 0;
        expiration = result.expiresAt;
        tick();
      } else checking();
    } catch {
      checking();
    } finally {
      probeRunning = false;
      if (!request.signal.aborted) timeout = setTimeout(probe, expiration === undefined ? 5000 : 1000);
    }
  }

  function offline() { checking(true); }
  function visible() { if (document.visibilityState === 'visible') { tick(); void probe(); } }
  const ticker = setInterval(tick, 250);
  window.addEventListener('online', probe);
  window.addEventListener('offline', offline);
  document.addEventListener('visibilitychange', visible);
  void probe();

  return {
    expire,
    stop() {
      request.abort();
      clearTimeout(timeout);
      clearInterval(ticker);
      window.removeEventListener('online', probe);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', visible);
      placement.disconnect();
      wrapper.remove();
    },
  };
}

/** Keep an expired local editor selectable and fence submissions/navigation until reload. */
export function freezeSessionDrafts() {
  const address = location.href;
  for (const control of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input,textarea')) {
    if (control.type !== 'hidden') control.readOnly = true;
  }
  for (const element of document.querySelectorAll<HTMLElement>('[contenteditable="true"]')) element.contentEditable = 'false';
  const shield = (event: Event) => event.preventDefault();
  document.addEventListener('submit', shield, true);
  document.addEventListener('beforeinput', shield, true);
  document.addEventListener('drop', shield, true);
  document.addEventListener('click', event => {
    const target = event.target as HTMLElement;
    if (target.closest('a,button') && !target.closest('.yws-session-heartbeat')) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  window.addEventListener('popstate', event => {
    if (location.href !== address) history.replaceState(null, '', address);
    event.stopImmediatePropagation();
  }, true);
}
