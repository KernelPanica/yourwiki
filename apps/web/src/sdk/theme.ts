export function resolveTheme(installation: unknown, preference: unknown, systemDark: boolean, extra?: string): string {
  if (installation === 'light' || installation === 'dark') return installation;
  if (preference === 'light' || preference === 'dark') return preference;
  if (extra && preference === extra) return extra;
  return systemDark ? 'dark' : 'light';
}
