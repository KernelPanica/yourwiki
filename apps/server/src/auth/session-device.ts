/** Display hint only. Report browser families, never echo a raw or untrusted UA. */
export function sessionDeviceLabel(userAgent?: string | null): string | null {
  const ua = userAgent?.slice(0, 512);
  if (!ua) return null;
  const os = /iPhone|iPod/i.test(ua) ? 'iPhone'
    : /iPad/i.test(ua) ? 'iPad'
    : /Android/i.test(ua) ? 'Android'
    : /Windows/i.test(ua) ? 'Windows'
    : /CrOS/i.test(ua) ? 'ChromeOS'
    : /Macintosh|Mac OS X/i.test(ua) ? 'macOS'
    : /Linux/i.test(ua) ? 'Linux' : null;
  const browser = /Edg(?:e|A|iOS)?\//i.test(ua) ? 'Edge'
    : /(?:Firefox|FxiOS)\//i.test(ua) ? 'Firefox'
    : /SamsungBrowser\//i.test(ua) ? 'Samsung Internet'
    : /YaBrowser\//i.test(ua) ? 'Yandex Browser'
    : /(?:OPR|OPiOS|Opera)\//i.test(ua) ? 'Opera'
    : /; wv\)/i.test(ua) ? 'WebView'
    : /(?:Chrome|CriOS)\//i.test(ua) ? 'Chrome'
    : /Chromium\//i.test(ua) ? 'Chromium'
    : /Safari\//i.test(ua) ? 'Safari' : null;
  return browser && os ? browser + ' · ' + os : browser ?? os;
}
