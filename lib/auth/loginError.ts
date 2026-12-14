/**
 * Message d'échec de connexion. Tout refus de GoTrue (mauvais mot de passe,
 * compte inconnu, e-mail non confirmé, trop d'essais) donne le même message :
 * la page ne dit jamais si un compte existe. Seules les pannes (réseau, GoTrue
 * en erreur 5xx) gardent un message à part. Jamais le texte brut de GoTrue.
 */
export type LoginFailure = 'invalid' | 'network' | 'server';

export function loginFailure(error: { status?: number } | null | undefined): LoginFailure {
  const status = error?.status ?? 0;
  if (status >= 400 && status < 500) return 'invalid';
  if (status >= 500) return 'server';
  return 'network';
}
