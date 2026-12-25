/**
 * Checks whether an HTTP Origin header matches a project's allowlist.
 * Supports exact origin matches (e.g. "https://app.example.com"),
 * wildcard "*" (explicit opt-in), and subdomain wildcards ("https://*.example.com").
 */
export function isOriginAllowed(origin: string | undefined, allowedOrigins: string[]): boolean {
  if (allowedOrigins.length === 0) return false;
  if (allowedOrigins.includes('*')) return true;
  if (!origin) return false;

  const normalizedOrigin = origin.replace(/\/+$/, '').toLowerCase();

  for (const entry of allowedOrigins) {
    const pattern = entry.replace(/\/+$/, '').toLowerCase();
    if (pattern === normalizedOrigin) return true;

    if (pattern.includes('://*.')) {
      const [scheme, rest] = pattern.split('://*.');
      if (!scheme || !rest) continue;
      if (normalizedOrigin.startsWith(`${scheme}://`)) {
        const host = normalizedOrigin.slice(scheme.length + 3);
        if (host.endsWith(`.${rest}`) && host.length > rest.length + 1) {
          return true;
        }
      }
    }
  }

  return false;
}
