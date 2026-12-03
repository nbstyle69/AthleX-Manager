/**
 * Remise sur l'abonnement AthleX d'une box (#482, lot 5 PR 6) — ce que l'écran
 * et le serveur partagent : contrôle de la saisie, libellés, prix remisé.
 * Sans dépendance sur Stripe ni sur `next/*`.
 */
import { euros } from '@/lib/monthlyPrice';
import type { BillingPeriod } from '@/lib/plans';

export const DISCOUNT_DURATIONS = ['once', 'repeating', 'forever'] as const;
export type DiscountDuration = (typeof DISCOUNT_DURATIONS)[number];

/** Plafond de la durée en mois : trois ans. Au-delà, « Sans limite de durée ». */
export const MAX_DISCOUNT_MONTHS = 36;

export const DISCOUNT_DURATION_LABELS: Record<DiscountDuration, string> = {
  once: 'Premier paiement seulement',
  repeating: 'Pendant un nombre de mois',
  forever: 'Sans limite de durée',
};

export interface DiscountInput {
  percent_off: number;
  duration: DiscountDuration;
  /** Nombre de mois : seulement pour `repeating`, null sinon. */
  duration_months: number | null;
}

export type DiscountField = 'percent_off' | 'duration' | 'duration_months';

export const DISCOUNT_FIELD_ERRORS: Record<DiscountField, string> = {
  percent_off: 'Saisis un pourcentage entier, entre 1 et 100.',
  duration: 'Choisis une durée.',
  duration_months: `Saisis un nombre de mois entier, entre 1 et ${MAX_DISCOUNT_MONTHS}.`,
};

/** Entier écrit en chiffres seulement (« 50 », 50) ; tout le reste : NaN. */
function entier(v: unknown): number {
  if (typeof v === 'number') return Number.isInteger(v) ? v : NaN;
  if (typeof v === 'string' && /^\d{1,4}$/.test(v.trim())) return Number(v.trim());
  return NaN;
}

export type DiscountParse =
  | { ok: true; value: DiscountInput }
  | { ok: false; field: DiscountField; message: string };

/** La saisie d'une remise, contrôlée champ par champ (premier champ fautif rendu). */
export function parseDiscountInput(raw: unknown): DiscountParse {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const refus = (field: DiscountField): DiscountParse => ({ ok: false, field, message: DISCOUNT_FIELD_ERRORS[field] });

  const percent = entier(o.percent_off);
  if (!(percent >= 1 && percent <= 100)) return refus('percent_off');

  const duration = o.duration;
  if (typeof duration !== 'string' || !(DISCOUNT_DURATIONS as readonly string[]).includes(duration)) return refus('duration');

  if (duration !== 'repeating') {
    return { ok: true, value: { percent_off: percent, duration: duration as DiscountDuration, duration_months: null } };
  }
  const months = entier(o.duration_months);
  if (!(months >= 1 && months <= MAX_DISCOUNT_MONTHS)) return refus('duration_months');
  return { ok: true, value: { percent_off: percent, duration: 'repeating', duration_months: months } };
}

/** Prix après remise, en centimes, arrondi au centime le plus proche. */
export function discountedCents(priceCents: number, percentOff: number): number {
  return Math.round((priceCents * (100 - percentOff)) / 100);
}

const parPeriode = (period: BillingPeriod) => (period === 'annual' ? 'an' : 'mois');

/** « 69 € / mois », « 660 € / an ». */
export function pricePerPeriod(cents: number, period: BillingPeriod): string {
  return `${euros(cents)} / ${parPeriode(period)}`;
}

/** Durée d'une remise, en clair : « Premier paiement seulement », « 6 mois », « Sans limite de durée ». */
export function discountDurationText(duration: DiscountDuration, months: number | null): string {
  if (duration === 'repeating') return `${months ?? 0} mois`;
  return DISCOUNT_DURATION_LABELS[duration];
}

/** « 50 % · 6 mois » : une remise sur une ligne (confirmation, historique). */
export function discountSummary(d: { percent_off: number; duration: DiscountDuration; duration_months: number | null }): string {
  return `${d.percent_off} % · ${discountDurationText(d.duration, d.duration_months)}`;
}

/**
 * Récapitulatif affiché avant d'appliquer : le prix remisé, sa durée, puis le
 * plein tarif. `abonnee` : la box a un abonnement Stripe (sinon la remise
 * attend la souscription).
 */
export function discountRecap(priceCents: number, period: BillingPeriod, input: DiscountInput, abonnee: boolean): string {
  const remise = `${euros(discountedCents(priceCents, input.percent_off))} TTC`;
  const plein = `${euros(priceCents)} TTC`;
  const par = `par ${parPeriode(period)}`;
  let phrase: string;
  if (input.duration === 'once') phrase = `Prix remisé : ${remise} pour le premier paiement, puis ${plein} ${par}.`;
  else if (input.duration === 'forever') phrase = `Prix remisé : ${remise} ${par}, sans limite de durée.`;
  else if (period === 'annual') phrase = `Prix remisé : ${remise} ${par} pour les factures des ${input.duration_months} prochains mois, puis ${plein}.`;
  else phrase = `Prix remisé : ${remise} ${par} pendant ${input.duration_months} mois, puis ${plein}.`;
  return `${phrase} ${abonnee ? 'La remise s’applique à la prochaine facture.' : 'La remise s’appliquera à la souscription.'}`;
}
