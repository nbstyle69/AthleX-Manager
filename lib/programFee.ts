/**
 * Commission AthleX sur une vente de programme ou de programmation (#482, lot 5 PR 5).
 *
 * Le taux vient du plan de la box VENDEUSE, lu en base côté serveur au moment
 * de la vente (`programFeePercent` de lib/plans.ts) : 4 % en Coach, 2 % en
 * Coach+ et en Box. Plan illisible ou inconnu : 2 %. Aucune variable
 * d'environnement ne règle ce taux.
 *
 * Les abonnements de salle n'ont pas de commission : rien ici ne les concerne.
 */
import { PLANS, isPlanId } from '@/lib/plans';

/** Taux appliqué quand le plan ne se lit pas ou n'est pas l'un des trois. */
export const FALLBACK_PROGRAM_FEE_PERCENT = 2;

export function programFeePercentForPlan(plan: unknown): number {
  return isPlanId(plan) ? PLANS[plan].programFeePercent : FALLBACK_PROGRAM_FEE_PERCENT;
}

/** Commission en centimes, arrondie au centime le plus proche. */
export function programFeeCents(priceCents: number, percent: number): number {
  return Math.round((priceCents * percent) / 100);
}

type Service = { from: (table: string) => any };

/** Taux de la box vendeuse. Ne jette jamais : une lecture en échec donne 2 %. */
export async function loadProgramFeePercent(service: Service, sellerBoxId: string): Promise<number> {
  try {
    const { data, error } = await service.from('box_subscriptions')
      .select('plan').eq('box_id', sellerBoxId).maybeSingle();
    if (error) {
      console.error('programFee: plan illisible', error.code ?? 'erreur');
      return FALLBACK_PROGRAM_FEE_PERCENT;
    }
    return programFeePercentForPlan((data as { plan?: unknown } | null)?.plan);
  } catch {
    console.error('programFee: plan illisible', 'exception');
    return FALLBACK_PROGRAM_FEE_PERCENT;
  }
}
