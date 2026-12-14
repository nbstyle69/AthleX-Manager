import type Stripe from 'stripe';
import { PLANS, planFromPrice, type BillingPeriod, type PlanId, type PriceLike } from '@/lib/plans';

/**
 * Les prix des plans chez Stripe (#482) : retrouvés par clé de recherche à
 * l'exécution, jamais par une variable d'environnement par prix.
 */

/** La clé de recherche d'un plan n'a aucun prix actif chez Stripe. */
export class PlanPriceMissingError extends Error {
  readonly lookupKey: string;
  constructor(lookupKey: string) {
    super(`Aucun prix Stripe actif pour la clé de recherche « ${lookupKey} »`);
    this.name = 'PlanPriceMissingError';
    this.lookupKey = lookupKey;
  }
}

type PricesLister = { prices: { list: (params: Stripe.PriceListParams) => PromiseLike<{ data: Array<{ id: string }> }> } };

/**
 * Identifiant du prix Stripe d'un plan pour une période. Une clé sans prix
 * actif est journalisée (la clé seule, aucune donnée personnelle) et lève
 * `PlanPriceMissingError` : l'appelant refuse, il ne retombe sur aucun autre prix.
 */
export async function resolvePlanPriceId(stripe: PricesLister, plan: PlanId, period: BillingPeriod): Promise<string> {
  const lookupKey = PLANS[plan].lookupKeys[period];
  const list = await stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 });
  const price = list.data[0];
  if (!price) {
    console.error('plan-prices error', JSON.stringify({ etape: 'cle_de_recherche_introuvable', lookup_key: lookupKey }));
    throw new PlanPriceMissingError(lookupKey);
  }
  return price.id;
}

/**
 * Anciens prix « Plan Complet » (avant les trois plans) : un abonnement déjà
 * souscrit à l'un d'eux reste lu comme plan box.
 */
export function legacyBoxPriceIds(): string[] {
  return [process.env.STRIPE_PRICE_MONTHLY_ID, process.env.STRIPE_PRICE_ANNUAL_ID]
    .filter((v): v is string => typeof v === 'string' && v.length > 0);
}

export interface SubscriptionItemsLike {
  items?: { data?: Array<{ price?: PriceLike | null } | null> | null } | null;
}

/**
 * Plan d'un abonnement Stripe, d'après le prix réellement souscrit : le
 * premier article dont le prix est celui d'un plan. `null` si aucun article
 * n'est reconnu (prix inconnu) — rien ne doit alors être écrit.
 */
export function planFromSubscription(subscription: SubscriptionItemsLike | null | undefined): PlanId | null {
  const legacy = legacyBoxPriceIds();
  for (const item of subscription?.items?.data ?? []) {
    const plan = planFromPrice(item?.price ?? null, legacy);
    if (plan) return plan;
  }
  return null;
}

/** Identifiants des prix d'un abonnement, pour le journal (aucune donnée personnelle). */
export function subscriptionPriceIds(subscription: SubscriptionItemsLike | null | undefined): string[] {
  return (subscription?.items?.data ?? [])
    .map((item) => item?.price?.id)
    .filter((v): v is string => typeof v === 'string');
}
