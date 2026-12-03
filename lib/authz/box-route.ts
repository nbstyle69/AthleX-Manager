import { forbidden } from 'next/navigation';
import { createClient, getActiveBox, getServerUser } from '@/lib/supabase/server';
import type { BoxRole } from '@/lib/authz/coach-perimeter';
import { parseBoxPlan, refusDePage, type BoxPlan, type PlanPage } from '@/lib/planDroits';
import type { PlanId } from '@/lib/plans';

export { COACH_ROUTE_SEGMENTS, COACH_HREFS } from '@/lib/authz/coach-perimeter';

/**
 * Refus serveur des routes réservées au gérant/co-gérant.
 *
 * Rend un vrai 403 (`forbidden()`) avant tout rendu : un coach qui tape l'URL
 * à la main n'obtient ni la page, ni un écran vide, ni une redirection
 * client — il obtient un refus, et le statut le nomme.
 */
export async function requireOwnerAdminRoute(): Promise<void> {
  const role = await getMyRoleOnActiveBox();
  if (role !== 'owner') forbidden();
}

/** Titre de l'appelant sur la box active, ou null s'il n'administre rien. */
export async function getMyRoleOnActiveBox(): Promise<BoxRole | null> {
  const user = await getServerUser();
  if (!user) return null;
  const supabase = await createClient();
  const box = await getActiveBox(supabase);
  return box?.my_role ?? null;
}

/**
 * Plan, droits et usage de la box active (`get_box_plan_droits`, ouverte à
 * l'équipe de la box). null si la lecture échoue : l'écran ne masque alors
 * rien, et la base continue de refuser ce que le plan n'inclut pas.
 */
export async function getActiveBoxPlan(): Promise<BoxPlan | null> {
  const supabase = await createClient();
  const box = await getActiveBox(supabase);
  if (!box) return null;
  const { data, error } = await supabase.rpc('get_box_plan_droits', { p_box_id: box.id });
  if (error) {
    console.error('get_box_plan_droits a échoué :', error.code ?? 'error');
    return null;
  }
  return parseBoxPlan(data);
}

/**
 * Garde par plan d'une route (#482) : la page ouverte par son adresse rend
 * l'écran « Non inclus dans ton plan », jamais une page vide ni une erreur.
 * Ce n'est pas une protection : les écritures restent gardées par la base.
 */
export async function planRouteRefus(page: PlanPage): Promise<{ plan: PlanId; requis: PlanId } | null> {
  return refusDePage(await getActiveBoxPlan(), page);
}
