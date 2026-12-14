/**
 * Invitation du gérant d'une box créée depuis /admin, quand il n'a pas encore
 * de compte (#518).
 *
 * Le compte est créé par `auth.admin.generateLink({ type: 'invite' })` : GoTrue
 * crée l'utilisateur (non confirmé, `invited_at` posé) sans envoyer d'e-mail, et
 * le déclencheur `handle_new_user` crée son profil grâce au pseudo passé en
 * métadonnée. Le profil reçoit le rôle `box_owner`, comme /api/create-box.
 *
 * Le lien de GoTrue vit une heure (durée des e-mails Auth du projet, commune
 * au mot de passe oublié), et aucun réglage Auth n'est modifié. L'e-mail porte
 * donc un lien AthleX valable 24 h : un jeton aléatoire dont seule l'empreinte
 * SHA-256 et l'expiration sont gardées, dans `app_metadata.owner_invite` du
 * compte.
 *
 * Aucun effet sur un GET : la page `/auth/invitation-gerant` vérifie le jeton
 * sans rien générer ni écrire, et n'affiche qu'un bouton. C'est le POST de ce
 * bouton (`/api/auth/invitation-gerant`) qui revérifie le jeton, génère le
 * lien GoTrue et mène à `/auth/confirm` (vérification, session, mot de passe).
 * Un aperçu de messagerie ou un scanner de liens (Safe Links, antivirus) qui
 * suit le lien ne grille donc rien : rien n'est fait avant le clic sur le
 * bouton. Le lien reste utilisable jusqu'à son expiration ou l'activation du
 * compte. Un renvoi remplace le jeton : l'ancien lien ne marche plus.
 *
 * Une invitation est « en attente » tant que l'adresse n'est pas confirmée :
 * la vérification du lien GoTrue la confirme.
 */
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { SITE_URL, MAIL_FROM } from '@/lib/site-url';
import { logResendFailure } from '@/lib/resendFailure';

// Le client service de Supabase ; seules ces méthodes sont utilisées.
type Admin = {
  from: (table: string) => any;
  auth: { admin: {
    generateLink: (p: any) => Promise<{ data: any; error: { message: string } | null }>;
    getUserById: (id: string) => Promise<{ data: { user: AuthUserLike | null }; error: unknown }>;
    updateUserById: (id: string, attrs: any) => Promise<{ data: any; error: unknown }>;
    deleteUser: (id: string) => Promise<{ error: unknown }>;
  } };
};

export type AuthUserLike = {
  id?: string;
  email?: string;
  invited_at?: string | null;
  email_confirmed_at?: string | null;
  app_metadata?: Record<string, unknown>;
};

export type OwnerInvite = { hash: string; expires_at: string };

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const INVITE_TTL_MS = 24 * 60 * 60 * 1000;
export const INVITATION_ROUTE = '/auth/invitation-gerant';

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

const empreinte = (jeton: string) => createHash('sha256').update(jeton).digest();

/** Un jeton neuf et ce qui en est gardé : l'empreinte et l'expiration, jamais le jeton. */
export function nouveauJeton(now: Date = new Date()): { jeton: string; invite: OwnerInvite } {
  const jeton = randomBytes(32).toString('base64url');
  return { jeton, invite: { hash: empreinte(jeton).toString('hex'), expires_at: new Date(now.getTime() + INVITE_TTL_MS).toISOString() } };
}

/**
 * Le jeton ouvre-t-il l'invitation de ce compte ? Compte invité jamais venu,
 * invitation non expirée, empreinte identique (comparaison en temps constant).
 */
export function jetonValide(user: AuthUserLike | null | undefined, jeton: string, now: Date = new Date()): boolean {
  if (!user || !invitationEnAttente(user)) return false;
  const invite = user.app_metadata?.owner_invite as Partial<OwnerInvite> | undefined;
  if (typeof invite?.hash !== 'string' || typeof invite.expires_at !== 'string') return false;
  if (!(Date.parse(invite.expires_at) > now.getTime())) return false;
  const attendu = Buffer.from(invite.hash, 'hex');
  const recu = empreinte(jeton);
  return attendu.length === recu.length && timingSafeEqual(attendu, recu);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Le compte que ce lien (`u`, `t`) a le droit d'activer, ou null. Lecture
 * seule : rien n'est généré ni écrit.
 */
export async function compteInvitable(supabase: Admin, userId: string, jeton: string): Promise<(AuthUserLike & { email: string }) | null> {
  if (!UUID.test(userId) || !jeton) return null;
  const { data } = await supabase.auth.admin.getUserById(userId).catch(() => ({ data: { user: null } }));
  const user = data?.user;
  return user?.email && jetonValide(user, jeton) ? (user as AuthUserLike & { email: string }) : null;
}

export function lienInvitation(userId: string, jeton: string): string {
  return `${SITE_URL}${INVITATION_ROUTE}?${new URLSearchParams({ u: userId, t: jeton })}`;
}

/**
 * Pose un jeton neuf sur le compte (remplace le précédent), en gardant les
 * autres clés d'`app_metadata`. Rend le jeton, ou null si l'écriture échoue.
 */
export async function poserJeton(supabase: Admin, user: AuthUserLike & { id: string }, now: Date = new Date()): Promise<string | null> {
  const { jeton, invite } = nouveauJeton(now);
  const { error } = await supabase.auth.admin.updateUserById(user.id, {
    app_metadata: { ...(user.app_metadata ?? {}), owner_invite: invite },
  });
  if (error) {
    console.error('owner-invitation error', JSON.stringify({ etape: 'auth.updateUserById', user_id: user.id }));
    return null;
  }
  return jeton;
}

export type Proprietaire =
  | { ok: true; ownerId: string; invite: null }
  | { ok: true; ownerId: string; invite: { jeton: string } }
  | { ok: false; status: number; error: string };

/**
 * Le propriétaire désigné par son e-mail : le compte s'il existe (son rôle ne
 * change pas), sinon un compte invité créé ici, gérant, avec son jeton.
 * `profiles.email` suit `auth.users`.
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
  const user: (AuthUserLike & { id: string }) | undefined = data?.user?.id ? data.user : undefined;
  if (error || !user) {
    console.error('admin-boxes error', JSON.stringify({ etape: 'auth.generateLink', message: error?.message ?? 'réponse incomplète' }));
    return { ok: false, status: 500, error: 'Le compte du gérant n’a pas pu être créé. Rien n’a été créé : réessaie.' };
  }
  const echec = async (etape: string, error: string) => {
    await supabase.auth.admin.deleteUser(user.id);
    console.error('admin-boxes error', JSON.stringify({ etape, user_id: user.id }));
    return { ok: false as const, status: 500, error };
  };

  // Le profil vient du déclencheur, dans la même transaction que l'utilisateur.
  const { data: cree } = await supabase.from('profiles').select('id').eq('id', user.id).maybeSingle();
  if (!cree) return echec('profiles.absent', 'Le profil du gérant n’a pas été créé. Rien n’a été créé : réessaie.');

  // Gérant, comme /api/create-box : seulement ce compte, créé par cette requête.
  const { error: roleErr } = await supabase.from('profiles').update({ role: 'box_owner' }).eq('id', user.id);
  if (roleErr) return echec('profiles.role', 'Le compte du gérant n’a pas pu être préparé. Rien n’a été créé : réessaie.');

  const jeton = await poserJeton(supabase, user);
  if (!jeton) return echec('auth.owner_invite', 'L’invitation du gérant n’a pas pu être préparée. Rien n’a été créé : réessaie.');
  return { ok: true, ownerId: user.id, invite: { jeton } };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Envoie l'e-mail d'invitation. Vrai si Resend l'a accepté. */
export async function envoyerInvitation(email: string, boxName: string, userId: string, jeton: string): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return false;
  const link = lienInvitation(userId, jeton);
  const html = `<!DOCTYPE html><html><body style="margin:0;background:#000;font-family:Arial,Helvetica,sans-serif;color:#fff">
  <table width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;padding:32px 24px">
    <tr><td>
      <h1 style="font-size:22px;font-weight:800;margin:0 0 16px">Ta box ${esc(boxName)} t'attend sur AthleX</h1>
      <p style="font-size:15px;line-height:1.5;color:#cfcfcf;margin:0 0 24px">
        L'équipe AthleX a créé ta box et ton compte de gérant. Choisis ton mot de passe pour y accéder.
      </p>
      <p style="margin:0 0 24px"><a href="${esc(link)}" style="display:inline-block;background:#fff;color:#000;font-weight:800;font-size:15px;text-decoration:none;padding:14px 22px;border-radius:12px">Choisir mon mot de passe</a></p>
      <p style="font-size:12px;color:#777;margin:0">Ce lien est personnel et valable 24 heures. S'il a expiré, demande-nous-en un nouveau.</p>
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
