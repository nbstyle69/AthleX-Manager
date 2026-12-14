/**
 * Filtre unique des liens de retour (`?next=`) : après connexion, après
 * vérification d'un lien d'e-mail, et pour construire « me connecter puis
 * revenir ici ». Seul un chemin de ce site est suivi.
 *
 * Le contrôle se fait en deux temps :
 * 1. sur la valeur brute, avant tout parseur : un caractère de contrôle ou une
 *    barre oblique inversée est refusé, parce que le parseur d'URL les retire
 *    ou les réinterprète, et qu'une valeur d'apparence interne peut alors
 *    désigner un autre hôte ;
 * 2. sur l'URL résolue contre l'origine attendue : même origine exigée, et l'on
 *    ne rend que chemin + requête + ancre, jamais la valeur reçue ;
 * 3. sur ce qui est rendu, relu contre la même origine : même origine exigée.
 *
 * Un retour vers la connexion ou vers `/auth/*` est refusé (boucle).
 *
 * Renvoie `null` quand la valeur est refusée : chaque appelant applique son
 * propre repli.
 */
export function safeReturnPath(raw: string | null | undefined, origin: string): string | null {
  if (!raw) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) return null;
  if (raw.startsWith('//')) return null;
  // Un chemin, ou une URL http(s) absolue (le `redirectTo` des modèles
  // d'e-mail arrive en absolu). Tout autre schéma, ou un chemin relatif, est
  // refusé.
  if (!raw.startsWith('/') && !/^https?:\/\//i.test(raw)) return null;

  let base: URL;
  let url: URL;
  try {
    base = new URL(origin);
    url = new URL(raw, base);
  } catch {
    return null;
  }
  if (url.origin !== base.origin) return null;

  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    /* chemin mal encodé : on contrôle la forme brute */
  }
  path = path.toLowerCase();
  if (path === '/login' || path.startsWith('/login/') || path === '/auth' || path.startsWith('/auth/')) {
    return null;
  }

  // Garantie du filtre : ce que le navigateur fera de la valeur rendue reste
  // sur ce site. La valeur est relue comme la relira l'appelant (la résolution
  // des segments « . » et « .. » peut faire naître un « // » de tête, lu comme
  // un autre hôte). L'appelant ne doit jamais décoder la valeur rendue.
  const rendu = `${url.pathname}${url.search}${url.hash}`;
  let relu: URL;
  try {
    relu = new URL(rendu, base);
  } catch {
    return null;
  }
  if (relu.origin !== base.origin) return null;

  return rendu;
}
