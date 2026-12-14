/**
 * Où mène la connexion, et l'accueil d'un compte connecté.
 *
 * La règle (quel titre l'emporte, quelle box) vit dans la base :
 * `get_my_destination(p_box_hint)`. Le site ne garde que cette table, de la
 * valeur rendue vers un chemin. Aucune règle de rôle ici.
 */

export type Destination = 'admin' | 'manager_owner' | 'manager_coach' | 'compte';

export const DESTINATION_PATH: Record<Destination, string> = {
  admin: '/admin',
  manager_owner: '/',
  manager_coach: '/wods',
  compte: '/compte',
};

export const ATHLETE_HOME = DESTINATION_PATH.compte;

/** La route qui calcule la destination, côté serveur. */
export const DESTINATION_ROUTE = '/auth/destination';

/** Chemin d'une valeur rendue par la base ; une valeur inconnue mène à /compte. */
export function destinationPath(value: string | null | undefined): string {
  return Object.prototype.hasOwnProperty.call(DESTINATION_PATH, value ?? '')
    ? DESTINATION_PATH[value as Destination]
    : ATHLETE_HOME;
}

/**
 * Lien vers la route de destination, en transmettant `next` tel quel : c'est
 * la route qui le filtre, une seule fois.
 */
export function destinationHref(next?: string | null): string {
  return next ? `${DESTINATION_ROUTE}?${new URLSearchParams({ next })}` : DESTINATION_ROUTE;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Le cookie de box active, s'il a la forme d'un identifiant ; sinon pas d'indice. */
export function boxHint(value: string | null | undefined): string | null {
  return value && UUID.test(value) ? value : null;
}
