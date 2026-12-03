import { NextResponse, type NextRequest } from 'next/server';

const EXPIRE = 'Path=/; HttpOnly; SameSite=Lax; Max-Age=0';
/** Une révocation qui ne répond pas ne doit pas retenir la déconnexion. */
const REVOCATION_TIMEOUT_MS = 3000;

/**
 * Révoque auprès de GoTrue la session portée par le jeton du cookie, et elle
 * seule (`scope=local` : les autres appareils restent connectés). Sans elle, une
 * déconnexion faite alors que la session du navigateur avait déjà disparu
 * effaçait les cookies mais laissait la session ouverte côté GoTrue.
 *
 * Ne lève jamais et ne journalise jamais le jeton : l'échec de la révocation
 * n'empêche pas d'effacer les cookies.
 */
async function revokeSession(accessToken: string): Promise<void> {
  try {
    const res = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/logout?scope=local`, {
      method: 'POST',
      headers: {
        apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '',
        Authorization: `Bearer ${accessToken}`,
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(REVOCATION_TIMEOUT_MS),
    });
    if (!res.ok) console.warn('clear-session : révocation refusée par GoTrue', res.status);
  } catch {
    console.warn('clear-session : GoTrue injoignable, cookies effacés quand même');
  }
}

export async function POST(request: NextRequest) {
  const accessToken = request.cookies.get('sb-access-token')?.value;
  if (accessToken) await revokeSession(accessToken);

  const response = NextResponse.json({ ok: true });
  response.headers.append('Set-Cookie', `sb-access-token=; ${EXPIRE}`);
  response.headers.append('Set-Cookie', `sb-refresh-token=; ${EXPIRE}`);
  return response;
}
