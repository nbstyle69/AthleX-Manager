import { DESTINATION_ROUTE } from '@/lib/auth/destination';

/**
 * Lien de récupération de mot de passe : ce que la route `/auth/confirm`
 * accepte, et ce qu'elle a le droit de dire au visiteur.
 *
 * Le lien de l'e-mail est ouvert dans n'importe quel navigateur (webmail,
 * application Gmail, téléphone). Le flux PKCE ne peut donc pas servir : le
 * `code_verifier` n'existe que dans le navigateur qui a demandé le lien. La
 * vérification se fait côté serveur, sur `token_hash`, et n'a besoin d'aucun
 * état local.
 */

/** Types de jeton qu'un lien d'e-mail AthleX peut porter vers cette route. */
export const CONFIRM_TYPES = ['recovery', 'email', 'invite', 'magiclink'] as const;
export type ConfirmType = (typeof CONFIRM_TYPES)[number];

export function isConfirmType(value: string | null): value is ConfirmType {
  return value !== null && (CONFIRM_TYPES as readonly string[]).includes(value);
}

/**
 * Codes d'erreur rendus dans l'URL. Le message brut de GoTrue n'est jamais
 * exposé : il est en anglais, il change sans préavis, et il décrit l'état du
 * jeton plus précisément que nécessaire.
 */
// `invitation` : lien d'invitation de gérant refusé par `/auth/invitation-gerant` (#518).
export const RECOVERY_ERRORS = ['incomplete', 'expired', 'invalid', 'invitation'] as const;
export type RecoveryError = (typeof RECOVERY_ERRORS)[number];

export function isRecoveryError(value: string | null): value is RecoveryError {
  return value !== null && (RECOVERY_ERRORS as readonly string[]).includes(value);
}

/** Un lien expiré et un lien déjà consommé se disent de la même façon. */
export function recoveryErrorFrom(message?: string | null): RecoveryError {
  const m = (message ?? '').toLowerCase();
  if (m.includes('expired') || m.includes('already') || m.includes('not found')) return 'expired';
  return 'invalid';
}

/**
 * Destination par défaut après vérification d'un lien, quand `next` manque ou
 * est refusé par le filtre des liens de retour (`lib/auth/safeNext.ts`).
 */
export const RECOVERY_DEFAULT_NEXT = '/update-password';

/**
 * Destination après un lien vérifié sans `next` : une confirmation d'e-mail ou
 * un lien de connexion mène à la destination calculée par la base ; un lien de
 * récupération (et une invitation) garde la page de mot de passe.
 */
export function confirmDefaultNext(type: ConfirmType): string {
  return type === 'email' || type === 'magiclink' ? DESTINATION_ROUTE : RECOVERY_DEFAULT_NEXT;
}
