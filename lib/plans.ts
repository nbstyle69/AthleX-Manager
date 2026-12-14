import { destinationHref } from './auth/destination';

/**
 * Les trois plans AthleX (#482) — source unique côté Manager.
 *
 * La base porte le plan d'une box (`box_subscriptions.plan`) et ses droits
 * (`internal.plan_droits`) ; ce fichier porte ce que la base ne connaît pas :
 * les prix, leurs clés de recherche Stripe et le taux de commission.
 *
 * Les prix Stripe sont retrouvés par clé de recherche (lookup key), sans
 * variable d'environnement par prix : voir `lib/stripe/planPrices.ts`.
 * Montants TTC, en centimes.
 */

export const PLAN_IDS = ['coach', 'coach_plus', 'box'] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export const BILLING_PERIODS = ['monthly', 'annual'] as const;
export type BillingPeriod = (typeof BILLING_PERIODS)[number];

/** Essai gratuit, en jours : le même pour toute box et tout plan. */
export const TRIAL_DAYS = 14;

/** Sans plan fourni, et pour une box sans ligne d'abonnement : box (comme la base). */
export const DEFAULT_PLAN: PlanId = 'box';

/**
 * Les trois offres sur le site public (landing, /pricing, inscription ; #482
 * lot 7). Stripe est encore en mode test : la production garde l'ancien site.
 * Partout ailleurs (preview, local), les trois offres s'affichent. Le jour de
 * la bascule Stripe live, cette constante passe à `true`.
 *
 * Lue côté serveur seulement : `VERCEL_ENV` n'existe pas dans le navigateur
 * (un composant client y lirait `undefined`, donc `true`). Les pages serveur la
 * passent en propriété ; un test garde qu'aucun composant client ne l'importe.
 */
export const OFFRES_PUBLIQUES = offresPubliques(process.env.VERCEL_ENV);

export function offresPubliques(vercelEnv: string | undefined): boolean {
  return vercelEnv !== 'production';
}

export interface PlanDefinition {
  id: PlanId;
  label: string;
  lookupKeys: Record<BillingPeriod, string>;
  /** Montant facturé par période, TTC, en centimes. */
  priceCents: Record<BillingPeriod, number>;
  /** Commission AthleX sur les programmes vendus par la box, en pourcentage. */
  programFeePercent: number;
}

export const PLANS: Record<PlanId, PlanDefinition> = {
  coach: {
    id: 'coach',
    label: 'Coach',
    lookupKeys: { monthly: 'coach_monthly', annual: 'coach_annual' },
    priceCents: { monthly: 2900, annual: 27600 },
    programFeePercent: 4,
  },
  coach_plus: {
    id: 'coach_plus',
    label: 'Coach+',
    lookupKeys: { monthly: 'coach_plus_monthly', annual: 'coach_plus_annual' },
    priceCents: { monthly: 3900, annual: 37200 },
    programFeePercent: 2,
  },
  box: {
    id: 'box',
    label: 'Box',
    lookupKeys: { monthly: 'box_monthly', annual: 'box_annual' },
    priceCents: { monthly: 6900, annual: 66000 },
    programFeePercent: 2,
  },
};

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === 'string' && (PLAN_IDS as readonly string[]).includes(value);
}

export function isBillingPeriod(value: unknown): value is BillingPeriod {
  return typeof value === 'string' && (BILLING_PERIODS as readonly string[]).includes(value);
}

/**
 * Plan demandé à la création d'une box : absent → box ; valeur inconnue → null
 * (l'appelant refuse, il ne devine pas).
 */
export function parseRequestedPlan(value: unknown): PlanId | null {
  if (value === undefined || value === null || value === '') return DEFAULT_PLAN;
  return isPlanId(value) ? value : null;
}

/** Période demandée au paiement : absente → mensuel ; valeur inconnue → null. */
export function parseBillingPeriod(value: unknown): BillingPeriod | null {
  if (value === undefined || value === null || value === '') return 'monthly';
  return isBillingPeriod(value) ? value : null;
}

/**
 * Plan présélectionné par le site public (`?plan=` de /pricing/onboarding, #482
 * lot 7b) : absent ou inconnu → box, comme avant. create-box le revalide.
 */
export function planDemande(value: unknown): PlanId {
  return isPlanId(value) ? value : DEFAULT_PLAN;
}

/** Lien du tunnel de création avec le plan choisi. */
export function onboardingHref(plan: PlanId): string {
  return `/pricing/onboarding?plan=${plan}`;
}

/** Plan envoyé à create-box : rien sans offres (production, comme avant), sinon
 * le plan demandé (absent ou inconnu → box). */
export function planDuCorps(offres: boolean, planParam: unknown): { plan?: PlanId } {
  return offres ? { plan: planDemande(planParam) } : {};
}

/**
 * Boutons génériques « Essai gratuit » / « Créer ma box » (#482 lot 7c) : sans
 * offres, le tunnel comme avant (plan Box) ; avec, /pricing pour choisir son plan.
 */
export function essaiHref(offres: boolean): string {
  return offres ? '/pricing' : '/pricing/onboarding';
}

/** Compte existant : « Créer ma box » avec le plan choisi. */
export function creerMaBoxHref(plan: PlanId): string {
  return `/compte/creer-ma-box?plan=${plan}`;
}

/**
 * « J'ai déjà un compte » : sans offres, /compte comme avant. Avec, « Créer ma
 * box » et le plan choisi, via `next` : /auth/destination envoie à la connexion
 * sans session (en gardant `next`), et droit à la page avec session.
 */
export function connexionHref(offres: boolean, planParam: string | null): string {
  if (!offres) return '/login?next=%2Fcompte';
  return destinationHref(creerMaBoxHref(planDemande(planParam)));
}

/** Plans Coach et Coach+ : « espace coach » au lieu de « box » (#482 lot 7d). */
export function estEspaceCoach(plan: PlanId | null | undefined): boolean {
  return plan === 'coach' || plan === 'coach_plus';
}

/** Texte du plan choisi : {plan}, {prix} (mensuel TTC, en euros) et {jours} lus ici. */
export function textePlan(modele: string, plan: PlanId): string {
  return modele
    .replace('{plan}', PLANS[plan].label)
    .replace('{prix}', String(monthlyDisplayEuros(plan, 'monthly')))
    .replace('{jours}', String(TRIAL_DAYS));
}

/** Plan lu en base : une valeur absente ou inconnue est traitée comme box. */
export function planFromDatabase(value: unknown): PlanId {
  return isPlanId(value) ? value : DEFAULT_PLAN;
}

/** Clé de recherche Stripe → plan et période ; null si la clé n'est pas la nôtre. */
export function planFromLookupKey(lookupKey: unknown): { plan: PlanId; period: BillingPeriod } | null {
  if (typeof lookupKey !== 'string' || lookupKey.length === 0) return null;
  for (const id of PLAN_IDS) {
    for (const period of BILLING_PERIODS) {
      if (PLANS[id].lookupKeys[period] === lookupKey) return { plan: id, period };
    }
  }
  return null;
}

export interface PriceLike {
  id?: string | null;
  lookup_key?: string | null;
}

/**
 * Prix réellement souscrit → plan.
 *   - clé de recherche d'un des six prix : son plan ;
 *   - ancien « Plan Complet » (identifiants fournis par l'appelant) : box ;
 *   - tout autre prix : null — l'appelant n'écrit rien et journalise.
 */
export function planFromPrice(price: PriceLike | null | undefined, legacyBoxPriceIds: readonly string[] = []): PlanId | null {
  if (!price) return null;
  const known = planFromLookupKey(price.lookup_key);
  if (known) return known.plan;
  if (price.id && legacyBoxPriceIds.includes(price.id)) return 'box';
  return null;
}

/** Prix affiché, par mois : le mensuel, ou l'annuel ramené au mois (arrondi à l'euro). */
export function monthlyDisplayEuros(plan: PlanId, period: BillingPeriod): number {
  const cents = PLANS[plan].priceCents[period];
  return period === 'annual' ? Math.round(cents / 12 / 100) : cents / 100;
}

/** Montant facturé une fois par an, en euros. */
export function annualBilledEuros(plan: PlanId): number {
  return PLANS[plan].priceCents.annual / 100;
}
