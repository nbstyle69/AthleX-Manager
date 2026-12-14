import { SITE_URL } from '@/lib/site-url';
import { safeReturnPath } from '@/lib/auth/safeNext';

/** Page de connexion qui ramène sur `path` une fois connecté. */
export function loginThenReturnTo(path: string): string {
  const next = safeReturnPath(path, SITE_URL);
  return next ? `/login?next=${encodeURIComponent(next)}` : '/login';
}
