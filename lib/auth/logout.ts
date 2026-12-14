import { createClient } from '@/lib/supabase/client';

/**
 * Déconnexion du site, partagée par /compte, le Manager et l'admin.
 *
 * Le site porte deux sessions : celle du navigateur (client Supabase) et celle
 * du serveur, dans les cookies httpOnly `sb-access-token` / `sb-refresh-token`
 * que lisent le middleware et les pages serveur. Le JavaScript de la page ne
 * peut pas effacer un cookie httpOnly : seule la route serveur
 * `/api/auth/clear-session` le peut. On la rappelle même si la fermeture côté
 * navigateur échoue, puis on recharge sur /login.
 */
export async function logout(): Promise<void> {
  try {
    await createClient().auth.signOut();
  } catch {
    /* la session serveur doit tomber quand même */
  }
  try {
    await fetch('/api/auth/clear-session', { method: 'POST' });
  } catch {
    /* réseau coupé : /login s'affiche quand même, sans boucle */
  }
  window.location.href = '/login';
}
