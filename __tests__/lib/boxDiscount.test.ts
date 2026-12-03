// Remise sur l'abonnement AthleX d'une box (#482, lot 5 PR 6) — saisie, libellés, prix remisé.

import {
  DISCOUNT_FIELD_ERRORS, MAX_DISCOUNT_MONTHS, discountDurationText, discountRecap, discountSummary,
  discountedCents, parseDiscountInput, pricePerPeriod,
} from '@/lib/boxDiscount';

const plat = (s: string) => s.replace(/\s/g, ' ');

describe('saisie d’une remise', () => {
  it.each([
    [{ percent_off: 1, duration: 'once' }, { percent_off: 1, duration: 'once', duration_months: null }],
    [{ percent_off: 100, duration: 'forever' }, { percent_off: 100, duration: 'forever', duration_months: null }],
    [{ percent_off: '50', duration: 'repeating', duration_months: '6' }, { percent_off: 50, duration: 'repeating', duration_months: 6 }],
    [{ percent_off: 50, duration: 'repeating', duration_months: 1 }, { percent_off: 50, duration: 'repeating', duration_months: 1 }],
    [{ percent_off: 50, duration: 'repeating', duration_months: MAX_DISCOUNT_MONTHS }, { percent_off: 50, duration: 'repeating', duration_months: 36 }],
    // Un nombre de mois traînant hors « repeating » est ignoré, pas envoyé.
    [{ percent_off: 50, duration: 'once', duration_months: 9 }, { percent_off: 50, duration: 'once', duration_months: null }],
  ])('%j est acceptée', (raw, value) => {
    expect(parseDiscountInput(raw)).toEqual({ ok: true, value });
  });

  it.each([
    [{ percent_off: 0, duration: 'once' }, 'percent_off'],
    [{ percent_off: 101, duration: 'once' }, 'percent_off'],
    [{ percent_off: 12.5, duration: 'once' }, 'percent_off'],
    [{ percent_off: '-5', duration: 'once' }, 'percent_off'],
    [{ percent_off: '5e1', duration: 'once' }, 'percent_off'],
    [{ percent_off: '', duration: 'once' }, 'percent_off'],
    [{ duration: 'once' }, 'percent_off'],
    [null, 'percent_off'],
    [{ percent_off: 50 }, 'duration'],
    [{ percent_off: 50, duration: 'toujours' }, 'duration'],
    [{ percent_off: 50, duration: 'repeating' }, 'duration_months'],
    [{ percent_off: 50, duration: 'repeating', duration_months: 0 }, 'duration_months'],
    [{ percent_off: 50, duration: 'repeating', duration_months: MAX_DISCOUNT_MONTHS + 1 }, 'duration_months'],
    [{ percent_off: 50, duration: 'repeating', duration_months: 2.5 }, 'duration_months'],
  ])('%j est refusée sur le champ %s, avec son message', (raw, field) => {
    expect(parseDiscountInput(raw)).toEqual({ ok: false, field, message: DISCOUNT_FIELD_ERRORS[field as keyof typeof DISCOUNT_FIELD_ERRORS] });
  });
});

describe('prix remisé', () => {
  it.each([[6900, 50, 3450], [2900, 100, 0], [6900, 1, 6831], [2900, 33, 1943], [66000, 20, 52800], [6999, 50, 3500]])(
    '%i centimes à %i %% → %i', (prix, pc, attendu) => { expect(discountedCents(prix, pc)).toBe(attendu); });

  it('prix par période', () => {
    expect(plat(pricePerPeriod(6900, 'monthly'))).toBe('69 € / mois');
    expect(plat(pricePerPeriod(3450, 'monthly'))).toBe('34,50 € / mois');
    expect(plat(pricePerPeriod(66000, 'annual'))).toBe('660 € / an');
  });
});

describe('libellés', () => {
  it('durée et résumé d’une ligne', () => {
    expect(discountDurationText('once', null)).toBe('Premier paiement seulement');
    expect(discountDurationText('repeating', 6)).toBe('6 mois');
    expect(discountDurationText('forever', null)).toBe('Sans limite de durée');
    expect(plat(discountSummary({ percent_off: 50, duration: 'repeating', duration_months: 6 }))).toBe('50 % · 6 mois');
  });

  it('récapitulatif : prix remisé, durée, plein tarif, et quand la remise s’applique', () => {
    expect(plat(discountRecap(6900, 'monthly', { percent_off: 50, duration: 'repeating', duration_months: 6 }, true)))
      .toBe('Prix remisé : 34,50 € TTC par mois pendant 6 mois, puis 69 € TTC. La remise s’applique à la prochaine facture.');
    expect(plat(discountRecap(6900, 'monthly', { percent_off: 50, duration: 'once', duration_months: null }, false)))
      .toBe('Prix remisé : 34,50 € TTC pour le premier paiement, puis 69 € TTC par mois. La remise s’appliquera à la souscription.');
    expect(plat(discountRecap(2900, 'monthly', { percent_off: 100, duration: 'forever', duration_months: null }, true)))
      .toBe('Prix remisé : 0 € TTC par mois, sans limite de durée. La remise s’applique à la prochaine facture.');
    expect(plat(discountRecap(66000, 'annual', { percent_off: 20, duration: 'repeating', duration_months: 12 }, true)))
      .toBe('Prix remisé : 528 € TTC par an pour les factures des 12 prochains mois, puis 660 € TTC. La remise s’applique à la prochaine facture.');
  });
});
