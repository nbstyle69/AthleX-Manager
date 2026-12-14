import Stripe from 'stripe';
import { detachPlanChange } from '@/lib/membership/server';
import { SCHEDULE_MARK, releaseOurSchedule } from '@/lib/boxPlanChange';

/**
 * Arrêt d'un abonnement Stripe : sur le compte connecté d'une box, ou sur le
 * compte de la plateforme quand `stripeAccount` est absent (abonnement de la
 * box à AthleX, archivage PR 2).
 *
 * Module partagé (S2 : abonnements de salle ; S4 : programmes et offres ;
 * archivage d'une box) :
 * - `period_end` : l'abonnement se termine à la fin de la période payée ;
 * - `now` : annulation immédiate, sans prorata ni facture finale.
 * Aucun remboursement ici (option A) : un éventuel remboursement viendra en S3.
 *
 * La clé d'idempotence est fournie par l'appelant : rejouer le même arrêt ne
 * crée pas de seconde opération chez Stripe.
 */
export type StopMode = 'period_end' | 'now';

export interface StopSubscriptionParams {
  /** Compte connecté de la box ; absent = compte de la plateforme. */
  stripeAccount?: string;
  subscriptionId: string;
  mode: StopMode;
  idempotencyKey: string;
  /**
   * Source de l'arrêt, écrite dans la métadonnée `ATHLEX_ARRET_KEY` de
   * l'abonnement (fin de période) : `box:<arrêt>` pour l'arrêt de
   * l'abonnement AthleX d'une box (#501), sinon `autre`. Un arrêt postérieur
   * écrase la marque : la reprise d'un arrêt de box la vérifie.
   */
  source?: string;
  /**
   * Défaut `true` : le changement de formule programmé est détaché ici
   * (`detachPlanChange`, qui vide aussi les colonnes `scheduled_*` de
   * `box_members`). `false` : l'appelant a déjà relâché l'échéancier et
   * n'écrit pas `box_members` (arrêt par l'adhérent, athlex-app #673 : le
   * webhook `subscription_schedule.released` vide les colonnes).
   */
  detach?: boolean;
}

/** Métadonnée de la source du dernier arrêt fait par notre code (#501). */
export const ATHLEX_ARRET_KEY = 'athlex_arret';

function getStripe() {
  return new Stripe(process.env.STRIPE_SECRET_KEY!, {
    apiVersion: '2023-10-16' as any,
  });
}

/** En-têtes Stripe : le compte connecté seulement s'il est donné. */
const onAccount = (stripeAccount: string | undefined) => (stripeAccount ? { stripeAccount } : {});

/**
 * État Stripe d'un abonnement (lecture serveur) : déjà en voie d'arrêt, et fin
 * de la période payée. Sert là où la base ne garde pas de drapeau « fin
 * programmée » (programmes, offres, abonnement de la box à AthleX) : relancer
 * un arrêt déjà fait ne doit ni re-journaliser ni re-prévenir.
 */
export async function readSubscriptionState({
  stripeAccount,
  subscriptionId,
}: { stripeAccount?: string; subscriptionId: string }): Promise<{ stopping: boolean; status: string | null; periodEnd: string | null }> {
  const stripe = getStripe();
  const sub: any = await stripe.subscriptions.retrieve(subscriptionId, {}, onAccount(stripeAccount));
  const epoch = sub?.current_period_end ?? sub?.items?.data?.[0]?.current_period_end ?? null;
  return {
    stopping: !!sub?.cancel_at_period_end || sub?.status === 'canceled',
    status: sub?.status ?? null,
    periodEnd: epoch ? new Date(epoch * 1000).toISOString() : null,
  };
}

/** Relâche l'échéancier de descente de plan d'une box s'il est le nôtre (`SCHEDULE_MARK`). */
async function releaseBoxPlanSchedule(stripe: Stripe, subscriptionId: string) {
  const sub = await stripe.subscriptions.retrieve(subscriptionId);
  const sid = typeof sub.schedule === 'string' ? sub.schedule : sub.schedule?.id ?? null;
  if (!sid) return;
  const s = await stripe.subscriptionSchedules.retrieve(sid);
  if (['not_started', 'active'].includes(s.status) && s.metadata?.[SCHEDULE_MARK] === '1') {
    await releaseOurSchedule(stripe, sid, `arret-${subscriptionId}`);
  }
}

export async function stopSubscription({
  stripeAccount,
  subscriptionId,
  mode,
  idempotencyKey,
  source,
  detach = true,
}: StopSubscriptionParams): Promise<Stripe.Subscription> {
  const stripe = getStripe();
  if (mode === 'period_end') {
    // Arrêter annule le changement de formule programmé, et Stripe refuse de
    // modifier l'annulation d'un abonnement piloté par un échéancier.
    if (detach) await detachPlanChange({ stripeAccount, subscriptionId, motif: 'arret' });
    // Abonnement de la box à AthleX (archivage) : NOTRE descente de plan est
    // relâchée de même (#501). Un échéancier étranger reste : Stripe refusera.
    if (!stripeAccount) await releaseBoxPlanSchedule(stripe, subscriptionId);
    return stripe.subscriptions.update(
      subscriptionId,
      { cancel_at_period_end: true, metadata: { [ATHLEX_ARRET_KEY]: source ?? 'autre' } },
      { ...onAccount(stripeAccount), idempotencyKey },
    );
  }
  const cancelled = await stripe.subscriptions.cancel(
    subscriptionId,
    { prorate: false, invoice_now: false },
    { ...onAccount(stripeAccount), idempotencyKey },
  );
  // Annulation immédiate : Stripe l'accepte avec un échéancier ; reste à vider les colonnes.
  await detachPlanChange({ stripeAccount, subscriptionId, motif: 'arret', release: false });
  return cancelled;
}
