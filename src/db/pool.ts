import pg from 'pg';

const { Pool } = pg;

function normalizeDatabaseUrl(rawUrl: string): { connectionString: string; isLocal: boolean } {
  const isLocal = rawUrl.includes('localhost') || rawUrl.includes('127.0.0.1');
  if (isLocal) {
    return { connectionString: rawUrl, isLocal: true };
  }

  // pg v8.15+ treats sslmode=require in query params as overriding ssl.rejectUnauthorized: false,
  // which causes SELF_SIGNED_CERT_IN_CHAIN errors on managed poolers like Supabase.
  try {
    const parsed = new URL(rawUrl);
    parsed.searchParams.delete('sslmode');
    parsed.searchParams.delete('uselibpqcompat');
    return { connectionString: parsed.toString(), isLocal: false };
  } catch {
    return { connectionString: rawUrl, isLocal: false };
  }
}

export function createPgPool(databaseUrl: string): pg.Pool {
  const { connectionString, isLocal } = normalizeDatabaseUrl(databaseUrl);

  return new Pool({
    connectionString,
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ssl: isLocal ? undefined : { rejectUnauthorized: false },
  });
}
