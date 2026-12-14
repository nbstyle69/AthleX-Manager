/**
 * Changer de plan (#482, lot 5 PR 3) — logique serveur, sans dépendance sur
 * `next/*` : la route `/api/box-plan` et le webhook de la plateforme s'en servent.
 *
 * Trois situations, traitées séparément :
 *   1. `sans_stripe`  — essai (ou box sans abonnement Stripe) : aucun appel
 *      Stripe. Monter écrit le plan tout de suite ; descendre passe par
 *      `get_refus_changement_plan`, puis écrit le plan tout de suite.
 *   2. `stripe_essai` — abonnement Stripe en essai : changement de prix
 *      immédiat dans les deux sens, sans prorata (contrôle de la base avant
 *      une descente).
 *   3. `stripe_actif` — abonnement Stripe actif : monter = changement de prix
 *      immédiat avec facture de prorata ; descendre = bascule programmée à la
 *      fin de la période (subscription schedule), sans prorata.
 *
 * La période (mensuel / annuel) de l'abonnement est conservée.
 * L'état est lu chez Stripe avant toute création. Les clés d'idempotence sont
 * dérivées de l'état (abonnement, prix, échéancier, rang de changement porté
 * par l'abonnement), jamais de l'heure.
 * Les déclencheurs de la base restent la protection finale : un refus
 * `PLAN_DESCENTE` à l'écriture remet Stripe sur l'ancien prix.
 */
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { PLAN_IDS, isPlanId, planFromDatabase, planFromLookupKey, type BillingPeriod, type PlanId } from '@/lib/plans';
import { resolvePlanPriceId, planFromSubscription, type SubscriptionItemsLike } from '@/lib/stripe/planPrices';
import { subscriptionPeriodEnd } from '@/lib/stripeSubscription';
import { descenteRefusFromError, parseDescenteRefus, planRefusCode, planRefusMessage, type PlanDescenteRefus } from '@/lib/planRefus';

/** Marque de NOS échéanciers de descente (métadonnée du subscription schedule). */
export const SCHEDULE_MARK = 'athlex_box_plan_change';
/** Rang de changement porté par l'abonnement : il avance à chaque changement de prix. */
export const RANG_KEY = 'athlex_plan_rang';

export type Situation = 'sans_stripe' | 'stripe_essai' | 'stripe_actif';

export type PlanChangeRefus =
  | 'MEME_PLAN' | 'IMPAYE' | 'RESILIATION_PROGRAMMEE' | 'ABONNEMENT_OFFERT'
  | 'ABONNEMENT_INTROUVABLE' | 'ABONNEMENT_INDISPONIBLE' | 'ECHEANCIER_ETRANGER' | 'PAIEMENT_REFUSE';

export const PLAN_CHANGE_MESSAGES: Record<PlanChangeRefus, string> = {
  MEME_PLAN: 'Ta box est déjà sur ce plan.',
  IMPAYE: 'Un paiement de ton abonnement AthleX est en échec. Règle-le depuis « Gérer mon abonnement », puis change de plan.',
  RESILIATION_PROGRAMMEE: 'Ton abonnement AthleX est résilié à la fin de la période. Réactive-le depuis « Gérer mon abonnement » avant de changer de plan.',
  ABONNEMENT_OFFERT: 'L’abonnement de ta box est géré par AthleX. Écris-nous pour changer de plan.',
  ABONNEMENT_INTROUVABLE: 'Ta box n’a pas encore d’abonnement. Souscris d’abord, puis change de plan.',
  ABONNEMENT_INDISPONIBLE: 'Ton abonnement ne permet pas de changer de plan pour l’instant. Écris-nous si cela dure.',
  ECHEANCIER_ETRANGER: 'Un changement est déjà programmé sur ton abonnement par AthleX. Écris-nous pour changer de plan.',
  PAIEMENT_REFUSE: 'Le paiement du changement de plan a été refusé : ton plan n’a pas changé. Mets à jour ta carte depuis « Gérer mon abonnement », puis réessaie.',
};

export function planRank(plan: PlanId): number {
  return (PLAN_IDS as readonly string[]).indexOf(plan);
}

export function sensDuChangement(from: PlanId, to: PlanId): 'monter' | 'descendre' | 'identique' {
  const d = planRank(to) - planRank(from);
  return d > 0 ? 'monter' : d < 0 ? 'descendre' : 'identique';
}

/** Clé d'idempotence : dérivée de l'état, jamais de l'heure. */
export function planChangeKey(...parts: (string | number | null | undefined)[]): string {
  return ['box-plan', ...parts.map((p) => (p === null || p === undefined || p === '' ? 'aucun' : p))].join(':');
}

type SubLike = Stripe.Subscription & { items: { data: Array<Stripe.SubscriptionItem & { current_period_end?: number | null }> } };

/** Période de l'abonnement, d'après son prix (clé de recherche, sinon intervalle). */
export function periodOfSubscription(sub: { items?: { data?: Array<{ price?: { lookup_key?: string | null; recurring?: { interval?: string | null } | null } | null }> } }): BillingPeriod {
  const price = sub.items?.data?.[0]?.price;
  return planFromLookupKey(price?.lookup_key)?.period ?? (price?.recurring?.interval === 'year' ? 'annual' : 'monthly');
}

export function rangDeChangement(sub: { metadata?: Record<string, string> | null }): number {
  const n = Number(sub.metadata?.[RANG_KEY] ?? 0);
  return Number.isInteger(n) && n >= 0 ? n : 0;
}

export interface BoxPlanState {
  plan: PlanId;
  /** Période de l'abonnement Stripe ; null sans abonnement Stripe. */
  period: BillingPeriod | null;
  /** Montant du prix en cours chez Stripe, par période, en centimes (hors remise) ; null sans abonnement Stripe. */
  montantCents: number | null;
  situation: Situation | null;
  /** Raison pour laquelle le plan ne peut pas changer maintenant, ou null. */
  refus: PlanChangeRefus | null;
  /** Descente déjà programmée chez Stripe (la nôtre), ou null. */
  programmee: { plan: PlanId; at: string } | null;
}

interface Contexte {
  state: BoxPlanState;
  sub: SubLike | null;
  schedule: Stripe.SubscriptionSchedule | null;
}

export interface Deps {
  supabase: SupabaseClient;
  stripe: Stripe;
}

const SCHEDULE_VIVANT = ['not_started', 'active'];

/** L'état du plan d'une box, lu en base puis chez Stripe. Rien n'est écrit. */
export async function readBoxPlanContext({ supabase, stripe }: Deps, boxId: string): Promise<Contexte> {
  const { data: row, error } = await supabase.from('box_subscriptions')
    .select('plan, status, billing_source, stripe_subscription_id')
    .eq('box_id', boxId)
    .maybeSingle();
  if (error) throw new Error(`box_subscriptions.select: ${error.message}`);

  const r = row as { plan?: unknown; status?: string; billing_source?: string | null; stripe_subscription_id?: string | null } | null;
  const base: BoxPlanState = { plan: planFromDatabase(r?.plan), period: null, montantCents: null, situation: null, refus: null, programmee: null };
  if (!r) return { state: { ...base, refus: 'ABONNEMENT_INTROUVABLE' }, sub: null, schedule: null };
  if (r.billing_source === 'manual') return { state: { ...base, refus: 'ABONNEMENT_OFFERT' }, sub: null, schedule: null };
  if (!r.stripe_subscription_id) {
    return { state: { ...base, situation: 'sans_stripe', refus: r.status === 'past_due' ? 'IMPAYE' : null }, sub: null, schedule: null };
  }

  const sub = await stripe.subscriptions.retrieve(r.stripe_subscription_id) as unknown as SubLike;
  // Abonnement terminé chez Stripe : plus rien à y changer, le plan s'écrit en base.
  if (sub.status === 'canceled' || sub.status === 'incomplete_expired') {
    return { state: { ...base, situation: 'sans_stripe' }, sub: null, schedule: null };
  }
  const state: BoxPlanState = { ...base, period: periodOfSubscription(sub), montantCents: sub.items?.data?.[0]?.price?.unit_amount ?? null };

  let schedule: Stripe.SubscriptionSchedule | null = null;
  const scheduleId = typeof sub.schedule === 'string' ? sub.schedule : sub.schedule?.id ?? null;
  if (scheduleId) {
    const s = await stripe.subscriptionSchedules.retrieve(scheduleId);
    if (SCHEDULE_VIVANT.includes(s.status)) {
      const ours = s.metadata?.[SCHEDULE_MARK] === '1' && s.metadata?.box_id === boxId;
      if (!ours) return { state: { ...state, refus: 'ECHEANCIER_ETRANGER' }, sub, schedule: null };
      schedule = s;
      const cible = s.metadata?.plan_cible;
      const fin = s.current_phase?.end_date ?? subscriptionPeriodEnd(sub);
      // Après la bascule, l'échéancier vit encore le temps de sa dernière phase :
      // le prix en cours est déjà celui du plan visé, plus rien n'est « programmé ».
      const dejaBascule = planFromSubscription(sub) === cible;
      if (isPlanId(cible) && fin && !dejaBascule) state.programmee = { plan: cible, at: new Date(fin * 1000).toISOString() };
    }
  }

  if (sub.status === 'past_due' || sub.status === 'unpaid' || r.status === 'past_due') state.refus = 'IMPAYE';
  else if (sub.cancel_at_period_end || sub.cancel_at) state.refus = 'RESILIATION_PROGRAMMEE';
  else if (sub.status === 'trialing') state.situation = 'stripe_essai';
  else if (sub.status === 'active') state.situation = 'stripe_actif';
  else state.refus = 'ABONNEMENT_INDISPONIBLE';
  if (!state.refus && sub.items.data.length !== 1) { state.situation = null; state.refus = 'ABONNEMENT_INDISPONIBLE'; }

  return { state, sub, schedule };
}

export type PlanChangeResult =
  | { ok: true; mode: 'immediat'; plan: PlanId }
  | { ok: true; mode: 'programme'; plan: PlanId; effective_at: string }
  | { ok: false; status: number; code: PlanChangeRefus | 'PLAN_DESCENTE' | 'PLAN_LIMITE'; message: string; refus?: PlanDescenteRefus };

const refuse = (code: PlanChangeRefus, status = 409): PlanChangeResult =>
  ({ ok: false, status, code, message: PLAN_CHANGE_MESSAGES[code] });

function journal(etape: string, champs: Record<string, unknown>) {
  console.error('box-plan error', JSON.stringify({ etape, ...champs }));
}

/** Écrit le plan en base (clé serveur). Les déclencheurs de la base peuvent refuser. */
export async function ecrirePlan(supabase: SupabaseClient, boxId: string, plan: PlanId): Promise<PlanChangeResult | null> {
  const { data, error } = await supabase.from('box_subscriptions').update({ plan }).eq('box_id', boxId).select('box_id');
  if (!error) {
    if (!data || data.length !== 1) throw new Error('box_subscriptions.update_plan: aucune ligne écrite');
    return null;
  }
  const code = planRefusCode(error);
  if (!code) throw new Error(`box_subscriptions.update_plan: ${error.message}`);
  const refus = descenteRefusFromError(error) ?? undefined;
  return { ok: false, status: 409, code, message: planRefusMessage(code), ...(refus ? { refus } : {}) };
}

/** Relâche NOTRE échéancier ; déjà relâché, annulé ou terminé : rien à faire. */
export async function releaseOurSchedule(stripe: Stripe, scheduleId: string, motif: string) {
  try {
    await stripe.subscriptionSchedules.release(scheduleId, {}, { idempotencyKey: planChangeKey('relache', scheduleId, motif) });
  } catch (err) {
    const s = await stripe.subscriptionSchedules.retrieve(scheduleId);
    if (SCHEDULE_VIVANT.includes(s.status)) throw err;
  }
}

/** Change le prix de l'abonnement, tout de suite. Le rang de changement avance. */
async function changerPrix(stripe: Stripe, sub: SubLike, priceId: string, motif: string, prorata: boolean) {
  const item = sub.items.data[0];
  const rang = rangDeChangement(sub);
  return stripe.subscriptions.update(
    sub.id,
    {
      items: [{ id: item.id, price: priceId }],
      proration_behavior: prorata ? 'always_invoice' : 'none',
      // Avec prorata : pas de changement si le paiement de la facture échoue.
      ...(prorata ? { payment_behavior: 'error_if_incomplete' as const } : {}),
      metadata: { ...(sub.metadata ?? {}), [RANG_KEY]: String(rang + 1) },
    },
    { idempotencyKey: planChangeKey(motif, sub.id, item.price.id, priceId, rang) },
  );
}

const estRefusDePaiement = (err: any) =>
  err?.type === 'StripeCardError' || err?.code === 'card_declined' || err?.statusCode === 402
  || err?.code === 'subscription_payment_intent_requires_action';

/**
 * Change le plan d'une box. Le plan visé vient de la requête ; tout le reste
 * (plan actuel, situation, période, prix) est lu en base et chez Stripe.
 */
export async function changeBoxPlan(deps: Deps, boxId: string, cible: PlanId): Promise<PlanChangeResult> {
  const { supabase, stripe } = deps;
  const { state, sub, schedule } = await readBoxPlanContext(deps, boxId);
  if (state.refus) return refuse(state.refus);

  const sens = sensDuChangement(state.plan, cible);
  if (sens === 'identique') return refuse('MEME_PLAN');

  // Descendre : la base dit d'abord si l'existant tient. Aucun appel Stripe en cas de blocage.
  if (sens === 'descendre') {
    const { data, error } = await supabase.rpc('get_refus_changement_plan', { p_box_id: boxId, p_plan_cible: cible });
    if (error) throw new Error(`get_refus_changement_plan: ${error.message}`);
    if (data) {
      const refus = parseDescenteRefus(data) ?? { code: 'PLAN_DESCENTE' as const, plan_cible: cible, blocages: [] };
      return { ok: false, status: 409, code: 'PLAN_DESCENTE', message: planRefusMessage('PLAN_DESCENTE'), refus };
    }
  }

  // 1. Sans abonnement Stripe : le plan s'écrit tout de suite.
  if (state.situation === 'sans_stripe' || !sub) {
    return (await ecrirePlan(supabase, boxId, cible)) ?? { ok: true, mode: 'immediat', plan: cible };
  }

  const period = state.period ?? 'monthly';
  const prixVise = await resolvePlanPriceId(stripe, cible, period);
  const prixActuel = sub.items.data[0].price.id;

  // 3. Abonnement actif, descente : bascule programmée à la fin de la période.
  if (state.situation === 'stripe_actif' && sens === 'descendre') {
    return programmerDescente(deps, boxId, cible, sub, schedule, state, prixVise);
  }

  // 2. Essai Stripe (deux sens, sans prorata) et 3. actif, montée (avec prorata) :
  // changement de prix immédiat. Une descente programmée est annulée d'abord.
  if (schedule) await releaseOurSchedule(stripe, schedule.id, `avant-${cible}`);
  const prorata = state.situation === 'stripe_actif';
  try {
    await changerPrix(stripe, sub, prixVise, 'prix', prorata);
  } catch (err: any) {
    if (prorata && estRefusDePaiement(err)) return refuse('PAIEMENT_REFUSE', 402);
    throw err;
  }

  const refusBase = await ecrirePlan(supabase, boxId, cible);
  if (refusBase) {
    // La base a refusé après coup (la box a changé entre le contrôle et l'écriture) :
    // Stripe est remis sur l'ancien prix, sans prorata.
    const frais = await stripe.subscriptions.retrieve(sub.id) as unknown as SubLike;
    await changerPrix(stripe, frais, prixActuel, 'retour', false);
    journal('ecriture_refusee', { code: refusBase.ok ? null : refusBase.code, plan_vise: cible, plan_remis: state.plan });
    return refusBase;
  }
  return { ok: true, mode: 'immediat', plan: cible };
}

/** Les remises de la phase en cours, à reporter telles quelles sur les phases réécrites. */
export function remisesDesPhases(phase: { discounts?: Array<{ discount?: unknown; coupon?: unknown }> | null } | undefined): { discounts?: Array<{ discount: string } | { coupon: string }> } {
  const id = (v: unknown) => (typeof v === 'string' ? v : (v as { id?: string } | null)?.id ?? null);
  const liste = (phase?.discounts ?? []).flatMap((d): Array<{ discount: string } | { coupon: string }> => {
    const discount = id(d.discount); const coupon = id(d.coupon);
    return discount ? [{ discount }] : coupon ? [{ coupon }] : [];
  });
  return liste.length > 0 ? { discounts: liste } : {};
}

async function programmerDescente(
  { stripe }: Deps, boxId: string, cible: PlanId, sub: SubLike,
  existant: Stripe.SubscriptionSchedule | null, state: BoxPlanState, prixVise: string,
): Promise<PlanChangeResult> {
  const periodEnd = subscriptionPeriodEnd(sub);
  if (!periodEnd) return refuse('ABONNEMENT_INDISPONIBLE');
  const item = sub.items.data[0];
  const rang = rangDeChangement(sub);

  let schedule = existant;
  let cree: string | null = null;
  if (!schedule) {
    // Stripe n'accepte que `from_subscription` à la création : la marque est
    // posée par la mise à jour des phases, juste après.
    const creer = (suffixe?: string) => stripe.subscriptionSchedules.create(
      { from_subscription: sub.id },
      { idempotencyKey: planChangeKey('echeancier', sub.id, item.price.id, prixVise, rang, suffixe) },
    );
    schedule = await creer();
    // Même état et même choix qu'avant une annulation : Stripe rejoue la
    // réponse d'alors, et cet échéancier est relâché depuis. Seule une
    // relecture le dit.
    schedule = await stripe.subscriptionSchedules.retrieve(schedule.id);
    if (!SCHEDULE_VIVANT.includes(schedule.status)) schedule = await creer(`apres-${schedule.id}`);
    cree = schedule.id;
  }

  const current = schedule.phases.find((ph) => ph.start_date === schedule!.current_phase?.start_date) ?? schedule.phases[0];
  // Remise de l'abonnement (PR 6) : une phase sans `discounts` la ferait tomber.
  // Les deux phases reprennent donc les remises en cours, par leur identifiant :
  // la remise continue (même échéance), elle n'est pas reposée.
  const discounts = remisesDesPhases(current);
  try {
    await stripe.subscriptionSchedules.update(
      schedule.id,
      {
        end_behavior: 'release',
        proration_behavior: 'none',
        metadata: { [SCHEDULE_MARK]: '1', box_id: boxId, plan_cible: cible },
        phases: [
          { start_date: current.start_date, end_date: periodEnd, items: [{ price: item.price.id, quantity: item.quantity ?? 1 }], proration_behavior: 'none', ...discounts },
          // Une période au prix visé, puis l'échéancier se relâche. (`iterations`
          // n'existe plus dans la version d'API de la plateforme : `duration`.)
          { items: [{ price: prixVise, quantity: item.quantity ?? 1 }], duration: { interval: periodOfSubscription(sub) === 'annual' ? 'year' : 'month', interval_count: 1 }, proration_behavior: 'none', ...discounts },
        ],
      },
      { idempotencyKey: planChangeKey('phases', schedule.id, current.start_date, state.programmee?.plan, cible) },
    );
  } catch (err) {
    // Un échéancier que nous venons de créer, sans marque ni phases : relâché,
    // sinon il resterait attaché et passerait ensuite pour étranger.
    if (cree) await releaseOurSchedule(stripe, cree, 'echec-phases').catch(() => {});
    throw err;
  }
  return { ok: true, mode: 'programme', plan: cible, effective_at: new Date(periodEnd * 1000).toISOString() };
}

/** Annule la descente programmée (la nôtre). Sans descente programmée : rien à faire. */
export async function cancelScheduledDescent(deps: Deps, boxId: string): Promise<{ ok: true; annulee: boolean } | Extract<PlanChangeResult, { ok: false }>> {
  const { state, schedule } = await readBoxPlanContext(deps, boxId);
  if (state.refus === 'ECHEANCIER_ETRANGER') return refuse('ECHEANCIER_ETRANGER') as Extract<PlanChangeResult, { ok: false }>;
  if (!schedule) return { ok: true, annulee: false };
  await releaseOurSchedule(deps.stripe, schedule.id, `annulation-${state.programmee?.plan ?? 'aucun'}`);
  return { ok: true, annulee: true };
}

/**
 * Webhook, `customer.subscription.updated` : la base a refusé le plan du prix
 * souscrit avec `PLAN_DESCENTE` (la box a grossi entre la programmation et la
 * bascule). Le plan n'est pas descendu : l'abonnement Stripe est remis sur le
 * prix du plan resté en base, sans prorata.
 *
 * Pas de boucle : l'événement que cette remise déclenche porte le prix du plan
 * en base ; son écriture ne change rien et n'appelle plus Stripe.
 * Rend le plan remis, ou null si rien n'était à remettre.
 */
export async function remettreAncienPrix(
  { supabase, stripe }: Deps,
  subscription: SubscriptionItemsLike & { id: string },
): Promise<{ plan_remis: PlanId; plan_vise: PlanId } | null> {
  const planVise = planFromSubscription(subscription);
  const { data: row, error } = await supabase.from('box_subscriptions')
    .select('plan').eq('stripe_subscription_id', subscription.id).maybeSingle();
  if (error) throw new Error(`box_subscriptions.select_plan: ${error.message}`);
  const enBase = (row as { plan?: unknown } | null)?.plan;
  if (!planVise || !isPlanId(enBase) || enBase === planVise) return null;

  // L'état chez Stripe fait foi pour la remise (articles, échéancier, rang).
  const sub = await stripe.subscriptions.retrieve(subscription.id) as unknown as SubLike;
  const item = sub.items.data[0];
  if (!item || planFromSubscription(sub) === enBase) return null;

  // Notre échéancier pilote encore l'abonnement pendant sa dernière phase :
  // il est relâché, sinon il réécrirait le prix.
  const scheduleId = typeof sub.schedule === 'string' ? sub.schedule : sub.schedule?.id ?? null;
  if (scheduleId) await releaseOurSchedule(stripe, scheduleId, `retour-${enBase}`);

  const prixRemis = await resolvePlanPriceId(stripe, enBase, periodOfSubscription(sub));
  await changerPrix(stripe, sub, prixRemis, 'retour', false);
  return { plan_remis: enBase, plan_vise: planVise };
}
