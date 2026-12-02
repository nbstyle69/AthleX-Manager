import { NextResponse, type NextRequest } from 'next/server';
import {
  ACTIVE_BOX_COOKIE,
  ACTIVE_BOX_COOKIE_OPTIONS,
  getMyDestination,
  getServerUser,
} from '@/lib/supabase/server';
import { safeReturnPath } from '@/lib/auth/safeNext';
import { ATHLETE_HOME, destinationPath } from '@/lib/auth/destination';

/**
 * Seule route qui décide où va un compte connecté (#483).
 *
 * 1. Pas de session : /login, en gardant `next` filtré.
 * 2. `next` accepté par le filtre : on y va. La valeur rendue par le filtre
 *    n'est jamais décodée.
 * 3. Sinon la base tranche (`get_my_destination`, cookie de box active en
 *    indice), on pose la box retenue, et la table destination → chemin donne
 *    la page.
 *
 * Avec une session, jamais de retour vers /login : une panne de la base mène à
 * l'espace athlète, ouvert à tout compte.
 */
export async function GET(request: NextRequest) {
  const here = new URL(request.url);
  const next = safeReturnPath(here.searchParams.get('next'), here.origin);

  if (!(await getServerUser())) {
    const login = new URL('/login', here);
    if (next) login.searchParams.set('next', next);
    return NextResponse.redirect(login);
  }

  if (next) return NextResponse.redirect(new URL(next, here));

  let dest;
  try {
    dest = await getMyDestination();
  } catch (err) {
    console.error('destination : repli sur l’espace athlète', err);
    return NextResponse.redirect(new URL(ATHLETE_HOME, here));
  }

  const response = NextResponse.redirect(new URL(destinationPath(dest.destination), here));
  if (dest.box_id) {
    response.cookies.set({ name: ACTIVE_BOX_COOKIE, value: dest.box_id, ...ACTIVE_BOX_COOKIE_OPTIONS });
  }
  return response;
}
