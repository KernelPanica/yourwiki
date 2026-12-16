// Canonical SDK source. Product copies are written by sync-login-return.mjs.
export function safeLoginReturn(value: unknown, allowed?: (pathname: string) => boolean): string {
  if (typeof value !== 'string' || value.length > 4096 || !value.startsWith('/') ||
      value.startsWith('//') || /[\s\\\u0000-\u001f\u007f]/u.test(value) || /%(?![\da-f]{2})/i.test(value)) return '/';

  const pathname = value.split(/[?#]/, 1)[0]!;
  try {
    const segments = pathname.split('/').map(decodeURIComponent);
    if (segments.some(segment => segment === '.' || segment === '..' || /[\/\\?#\u0000-\u001f\u007f]/u.test(segment))) return '/';
    const decoded = segments.join('/');
    const keyManagement = ['/API','/api','/API/','/api/'].includes(pathname);
    if ((!keyManagement && /^\/api(?:\/|$)/i.test(decoded)) || (allowed && !allowed(decoded))) return '/';
    return value;
  } catch {
    return '/';
  }
}
