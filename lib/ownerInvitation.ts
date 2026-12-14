/**
 * Invitation du gérant d'une box créée depuis /admin, quand il n'a pas encore
 * de compte.
 *
 * Le compte est créé par `auth.admin.generateLink({ type: 'invite' })` : GoTrue
 * crée l'utilisateur (non confirmé) sans envoyer d'e-mail, et le déclencheur
 * `handle_new_user` crée son profil grâce au pseudo passé en métadonnée.
 * L'e-mail part par Resend, comme les invitations d'adhérents. Le lien passe
 * par `/auth/confirm` (vérification côté serveur du `token_hash`), puis la page
 * de mot de passe : rien de neuf dans le parcours de connexion.
 *
 * Une invitation est « en attente » tant que l'adresse n'est pas confirmée :
 * le premier clic sur le lien la confirme.
 */
import { SITE_URL, MAIL_FROM } from '@/lib/site-url';
import { logResendFailure } from '@/lib/resendFailure';

// Le client service de Supabase ; seules ces méthodes sont utilisées.
type Admin = {
  from: (table: string) => any;
  auth: { admin: {
    generateLink: (p: any) => Promise<{ data: any; error: { message: string } | null }>;
    getUserById: (id: string) => Promise<{ data: { user: AuthUserLike | null }; error: unknown }>;
    deleteUser: (id: string) => Promise<{ error: unknown }>;
  } };
};

export type AuthUserLike = { invited_at?: string | null; email_confirmed_at?: string | null };

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Invité et jamais venu : l'adresse n'a pas été confirmée par le lien. */
export function invitationEnAttente(user: AuthUserLike | null | undefined): boolean {
  return !!user?.invited_at && !user.email_confirmed_at;
}

/** Un e-mail en motif ILIKE exact : `_` et `%` sont des jokers, `\` l'échappement. */
export function motifExact(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Pseudo de départ, comme /api/create-box ; `handle_new_user` le rend unique. */
export function pseudoDepuisEmail(email: string, rand: () => number = Math.random): string {
  const base = email.split('@')[0].toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 20) || 'gerant';
  return `${base}_${rand().toString(36).slice(2, 6)}`;
}

export function lienInvitation(hashedToken: string): string {
  const q = new URLSearchParams({ token_hash: hashedToken, type: 'invite', next: '/update-password' });
  return `${SITE_URL}/auth/confirm?${q}`;
}

export type Proprietaire =
  | { ok: true; ownerId: string; invite: null }
  | { ok: true; ownerId: string; invite: { hashedToken: string } }
  | { ok: false; status: number; error: string };

/**
 * Le propriétaire désigné par son e-mail : le compte s'il existe, sinon un
 * compte invité créé ici. `profiles.email` suit `auth.users`.
 */
export async function proprietaireParEmail(supabase: Admin, email: string): Promise<Proprietaire> {
  const adresse = email.trim().toLowerCase();
  if (!EMAIL_RE.test(adresse)) return { ok: false, status: 400, error: 'Adresse e-mail invalide.' };

  const { data: profil } = await supabase.from('profiles').select('id')
    .ilike('email', motifExact(adresse)).limit(1).maybeSingle();
  if (profil) return { ok: true, ownerId: (profil as { id: string }).id, invite: null };

  const { data, error } = await supabase.auth.admin.generateLink({
    type: 'invite',
    email: adresse,
    options: { data: { username: pseudoDepuisEmail(adresse) } },
  });
  const userId: string | undefined = data?.user?.id;
  const hashedToken: string | undefined = data?.properties?.hashed_token;
  if (error || !userId || !hashedToken) {
    console.error('admin-boxes error', JSON.stringify({ etape: 'auth.generateLink', message: error?.message ?? 'réponse incomplète' }));
    return { ok: false, status: 500, error: 'Le compte du gérant n’a pas pu être créé. Rien n’a été créé : réessaie.' };
  }

  // Le profil vient du déclencheur, dans la même transaction que l'utilisateur.
  const { data: cree } = await supabase.from('profiles').select('id').eq('id', userId).maybeSingle();
  if (!cree) {
    await supabase.auth.admin.deleteUser(userId);
    console.error('admin-boxes error', JSON.stringify({ etape: 'profiles.absent', user_id: userId }));
    return { ok: false, status: 500, error: 'Le profil du gérant n’a pas été créé. Rien n’a été créé : réessaie.' };
  }
  return { ok: true, ownerId: userId, invite: { hashedToken } };
}

/** Un nouveau lien pour un compte invité qui n'est jamais venu. */
export async function nouveauLien(supabase: Admin, email: string): Promise<string | null> {
  const { data, error } = await supabase.auth.admin.generateLink({ type: 'invite', email });
  return error ? null : (data?.properties?.hashed_token ?? null);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Envoie l'e-mail d'invitation. Vrai si Resend l'a accepté. */
export async function envoyerInvitation(email: string, boxName: string, hashedToken: string): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return false;
  const link = lienInvitation(hashedToken);
  const html = `<!DOCTYPE html><html><body style="margin:0;background:#000;font-family:Arial,Helvetica,sans-serif;color:#fff">
  <table width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;padding:32px 24px">
    <tr><td>
      <h1 style="font-size:22px;font-weight:800;margin:0 0 16px">Ta box ${esc(boxName)} t'attend sur AthleX</h1>
      <p style="font-size:15px;line-height:1.5;color:#cfcfcf;margin:0 0 24px">
        L'équipe AthleX a créé ta box et ton compte de gérant. Choisis ton mot de passe pour y accéder.
      </p>
      <p style="margin:0 0 24px"><a href="${esc(link)}" style="display:inline-block;background:#fff;color:#000;font-weight:800;font-size:15px;text-decoration:none;padding:14px 22px;border-radius:12px">Choisir mon mot de passe</a></p>
      <p style="font-size:12px;color:#777;margin:0">Ce lien est personnel et ne sert qu'une fois. S'il a expiré, demande-nous-en un nouveau.</p>
    </td></tr>
  </table>
</body></html>`;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: MAIL_FROM, to: email, subject: `Ta box ${boxName} t'attend sur AthleX`, html }),
  });
  if (!res.ok) logResendFailure('invitation-gerant', res.status);
  return res.ok;
}
