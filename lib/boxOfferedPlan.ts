/**
 * Plan d'une box OFFERTE (`billing_source = 'manual'`) — #482, lot 5 PR 6.
 * Une box offerte n'a pas d'abonnement Stripe : son plan se règle depuis
 * /admin, par le super-admin seul (garde dans la route). Aucun appel Stripe.
 *
 * Descendre passe d'abord par `get_refus_changement_plan` (blocages rendus à
 * l'écran) ; les déclencheurs de la base restent la protection finale.
 * Chaque changement est journalisé côté serveur : auteur, ancien plan, nouveau
 * plan — des identifiants techniques, aucune donnée personnelle.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { planFromDatabase, type PlanId } from '@/lib/plans';
import { ecrirePlan, sensDuChangement } from '@/lib/boxPlanChange';
import { parseDescenteRefus, planRefusMessage, type PlanDescenteRefus } from '@/lib/planRefus';

export type OfferedPlanCode = 'BOX_INTROUVABLE' | 'BOX_NON_OFFERTE' | 'MEME_PLAN' | 'PLAN_DESCENTE' | 'PLAN_LIMITE';

export const OFFERED_PLAN_MESSAGES: Record<Exclude<OfferedPlanCode, 'PLAN_DESCENTE' | 'PLAN_LIMITE'>, string> = {
  BOX_INTROUVABLE: 'Cette box n’a pas de ligne d’abonnement.',
  BOX_NON_OFFERTE: 'Cette box est abonnée par Stripe : son plan se change depuis son abonnement, pas ici.',
  MEME_PLAN: 'Cette box est déjà sur ce plan.',
};

export type OfferedPlanResult =
  | { ok: true; plan: PlanId; ancien: PlanId }
  | { ok: false; status: number; code: OfferedPlanCode; message: string; refus?: PlanDescenteRefus };

export async function changeOfferedPlan(supabase: SupabaseClient, boxId: string, cible: PlanId, auteur: string): Promise<OfferedPlanResult> {
  const { data: row, error } = await supabase.from('box_subscriptions')
    .select('plan, billing_source').eq('box_id', boxId).maybeSingle();
  if (error) throw new Error(`box_subscriptions.select: ${error.message}`);
  const r = row as { plan?: unknown; billing_source?: string | null } | null;
  if (!r) return { ok: false, status: 404, code: 'BOX_INTROUVABLE', message: OFFERED_PLAN_MESSAGES.BOX_INTROUVABLE };
  if (r.billing_source !== 'manual') return { ok: false, status: 409, code: 'BOX_NON_OFFERTE', message: OFFERED_PLAN_MESSAGES.BOX_NON_OFFERTE };

  const ancien = planFromDatabase(r.plan);
  const sens = sensDuChangement(ancien, cible);
  if (sens === 'identique') return { ok: false, status: 409, code: 'MEME_PLAN', message: OFFERED_PLAN_MESSAGES.MEME_PLAN };

  if (sens === 'descendre') {
    const { data, error: rpcErr } = await supabase.rpc('get_refus_changement_plan', { p_box_id: boxId, p_plan_cible: cible });
    if (rpcErr) throw new Error(`get_refus_changement_plan: ${rpcErr.message}`);
    if (data) {
      const refus = parseDescenteRefus(data) ?? { code: 'PLAN_DESCENTE' as const, plan_cible: cible, blocages: [] };
      return { ok: false, status: 409, code: 'PLAN_DESCENTE', message: planRefusMessage('PLAN_DESCENTE'), refus };
    }
  }

  // Les déclencheurs de la base peuvent encore refuser (la box a changé entre-temps).
  const refusBase = await ecrirePlan(supabase, boxId, cible);
  if (refusBase && !refusBase.ok) {
    return { ok: false, status: refusBase.status, code: refusBase.code as OfferedPlanCode, message: refusBase.message, ...(refusBase.refus ? { refus: refusBase.refus } : {}) };
  }

  console.info('box-plan-offert', JSON.stringify({ box_id: boxId, auteur, ancien_plan: ancien, nouveau_plan: cible }));
  return { ok: true, plan: cible, ancien };
}
