import { timingSafeEqual } from 'node:crypto';

export function verifyAdminBearerToken(
  authorizationHeader: string | undefined,
  expectedApiKey: string | null | undefined,
): boolean {
  if (!expectedApiKey || !authorizationHeader) return false;
  if (!authorizationHeader.startsWith('Bearer ')) return false;

  const provided = authorizationHeader.slice('Bearer '.length).trim();
  if (!provided) return false;

  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expectedApiKey, 'utf8');
  if (a.length !== b.length) return false;

  return timingSafeEqual(a, b);
}
