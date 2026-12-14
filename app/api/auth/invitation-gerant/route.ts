import { NextResponse, type NextRequest } from 'next/server';
import { createServiceClient } from '@/lib/supabase/server';
import { compteInvitable } from '@/lib/ownerInvitation';

/**
 * Bouton « Choisir mon mot de passe » de la page d'invitation d'un gérant
 * (#518), public. Seul endroit où l'invitation agit : le jeton est revérifié,
 * puis un lien GoTrue `invite` est généré et vérifié par `/auth/confirm`, qui
 * ouvre la session et mène au choix du mot de passe. Redirections en 303 : le
 * navigateur suit en GET.
 */
export async function POST(request: NextRequest) {
  const here = new URL(request.url);
  const vers = (chemin: string) => NextResponse.redirect(new URL(chemin, here), 303);
  const refus = () => vers('/update-password?error=invitation');

  const form = await request.formData().catch(() => null);
  const userId = String(form?.get('u') ?? '');
  const jeton = String(form?.get('t') ?? '');

  const supabase = createServiceClient();
  const compte = await compteInvitable(supabase as any, userId, jeton);
  if (!compte) return refus();

  // Compte invité non confirmé : GoTrue accepte un nouveau lien `invite` (il
  // ne refuse qu'un compte confirmé) et remplace le précédent.
  const { data: lien, error } = await supabase.auth.admin.generateLink({ type: 'invite', email: compte.email });
  const tokenHash = lien?.properties?.hashed_token;
  if (error || !tokenHash) {
    console.error('owner-invitation error', JSON.stringify({ etape: 'auth.generateLink', user_id: userId }));
    return refus();
  }
  return vers(`/auth/confirm?${new URLSearchParams({ token_hash: tokenHash, type: 'invite', next: '/update-password' })}`);
}
