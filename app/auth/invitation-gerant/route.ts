import { NextResponse, type NextRequest } from 'next/server';
import { createServiceClient } from '@/lib/supabase/server';
import { jetonValide } from '@/lib/ownerInvitation';

/**
 * Lien de l'e-mail d'invitation d'un gérant (#518), public : `?u=<compte>&t=<jeton>`.
 *
 * Le jeton est vérifié contre l'empreinte gardée dans `app_metadata.owner_invite`
 * (compte invité jamais venu, invitation non expirée). Alors seulement, un lien
 * GoTrue est généré pour ce compte et vérifié par `/auth/confirm`, qui ouvre la
 * session et mène au choix du mot de passe. Rien n'est consommé ici : le lien
 * reste utilisable jusqu'à son expiration ou l'activation du compte.
 *
 * Refus : la page de mot de passe affiche le message d'invitation ; l'URL ne
 * porte aucune donnée du compte.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: NextRequest) {
  const here = new URL(request.url);
  const refus = () => NextResponse.redirect(new URL('/update-password?error=invitation', here));
  const userId = here.searchParams.get('u') ?? '';
  const jeton = here.searchParams.get('t') ?? '';
  if (!UUID.test(userId) || !jeton) return refus();

  const supabase = createServiceClient();
  const { data } = await supabase.auth.admin.getUserById(userId).catch(() => ({ data: { user: null } }));
  const user = data?.user;
  if (!user?.email || !jetonValide(user, jeton)) return refus();

  // Compte invité non confirmé : GoTrue accepte un nouveau lien `invite` (il
  // ne refuse qu'un compte confirmé) et remplace le précédent.
  const { data: lien, error } = await supabase.auth.admin.generateLink({ type: 'invite', email: user.email });
  const tokenHash = lien?.properties?.hashed_token;
  if (error || !tokenHash) {
    console.error('owner-invitation error', JSON.stringify({ etape: 'auth.generateLink', user_id: userId }));
    return refus();
  }
  const q = new URLSearchParams({ token_hash: tokenHash, type: 'invite', next: '/update-password' });
  return NextResponse.redirect(new URL(`/auth/confirm?${q}`, here));
}
