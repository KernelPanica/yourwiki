export type CanvasLinkTarget = { href: string; external: boolean };
const documentId = /^[A-Za-z0-9_.:-]{1,128}$/;

/** Local paths in imported canvases stay as text; only Wiki UUID references can be opened. */
export function documentHref(file: string): string | null {
  return /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(file)
    ? '/documents/' + encodeURIComponent(file)
    : null;
}

/** Restrict canvas navigation to HTTP(S) and existing Wiki document routes. */
export function canvasLinkTarget(value: string): CanvasLinkTarget | null {
  const href = value.trim();
  if (!href || /[\u0000-\u0020\u007f\\]/.test(href)) return null;
  if (/^https?:\/\//i.test(href)) {
    try {
      const url = new URL(href);
      if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) return null;
      return { href: url.href, external: true };
    } catch {
      return null;
    }
  }
  const match = /^\/documents\/([^/?#]+)([?#].*)?$/.exec(href);
  if (!match) return null;
  try {
    const id = decodeURIComponent(match[1]);
    if (!documentId.test(id) || id === '.' || id === '..') return null;
    return { href: '/documents/' + encodeURIComponent(id) + (match[2] ?? ''), external: false };
  } catch {
    return null;
  }
}
