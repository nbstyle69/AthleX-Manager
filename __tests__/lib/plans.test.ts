// Les trois plans (#482) : source unique des clés de recherche, des prix
// affichés, du taux de commission et de la correspondance prix → plan.

import {
  DEFAULT_PLAN, PLANS, PLAN_IDS, TRIAL_DAYS,
  annualBilledEuros, monthlyDisplayEuros,
  parseBillingPeriod, parseRequestedPlan, planFromDatabase, planFromLookupKey, planFromPrice,
} from '@/lib/plans';

describe('définition des plans', () => {
  it('trois plans, six clés de recherche distinctes', () => {
    expect([...PLAN_IDS]).toEqual(['coach', 'coach_plus', 'box']);
    const cles = PLAN_IDS.flatMap((id) => [PLANS[id].lookupKeys.monthly, PLANS[id].lookupKeys.annual]);
    expect(cles).toEqual(['coach_monthly', 'coach_annual', 'coach_plus_monthly', 'coach_plus_annual', 'box_monthly', 'box_annual']);
    expect(new Set(cles).size).toBe(6);
  });

  it('prix TTC en centimes : 29 / 276, 39 / 372, 69 / 660', () => {
    expect(PLANS.coach.priceCents).toEqual({ monthly: 2900, annual: 27600 });
    expect(PLANS.coach_plus.priceCents).toEqual({ monthly: 3900, annual: 37200 });
    expect(PLANS.box.priceCents).toEqual({ monthly: 6900, annual: 66000 });
  });

  it('prix affiché par mois : le mensuel, ou l’annuel ramené au mois', () => {
    expect(PLAN_IDS.map((id) => monthlyDisplayEuros(id, 'monthly'))).toEqual([29, 39, 69]);
    expect(PLAN_IDS.map((id) => monthlyDisplayEuros(id, 'annual'))).toEqual([23, 31, 55]);
    expect(PLAN_IDS.map((id) => annualBilledEuros(id))).toEqual([276, 372, 660]);
  });

  it('commission sur les programmes : 4 % en Coach, 2 % en Coach+ et en Box', () => {
    expect(PLAN_IDS.map((id) => PLANS[id].programFeePercent)).toEqual([4, 2, 2]);
  });

  it('essai : 14 jours, plan par défaut : box', () => {
    expect(TRIAL_DAYS).toBe(14);
    expect(DEFAULT_PLAN).toBe('box');
  });
});

describe('correspondance prix → plan', () => {
  it('chaque clé de recherche rend son plan et sa période', () => {
    expect(planFromLookupKey('coach_monthly')).toEqual({ plan: 'coach', period: 'monthly' });
    expect(planFromLookupKey('coach_annual')).toEqual({ plan: 'coach', period: 'annual' });
    expect(planFromLookupKey('coach_plus_monthly')).toEqual({ plan: 'coach_plus', period: 'monthly' });
    expect(planFromLookupKey('coach_plus_annual')).toEqual({ plan: 'coach_plus', period: 'annual' });
    expect(planFromLookupKey('box_monthly')).toEqual({ plan: 'box', period: 'monthly' });
    expect(planFromLookupKey('box_annual')).toEqual({ plan: 'box', period: 'annual' });
  });

  it('une clé inconnue, vide ou absente ne rend aucun plan', () => {
    for (const cle of ['coach', 'COACH_MONTHLY', 'box_weekly', '', null, undefined, 42]) {
      expect(planFromLookupKey(cle)).toBeNull();
    }
  });

  it('prix souscrit : la clé de recherche fait foi', () => {
    expect(planFromPrice({ id: 'price_a', lookup_key: 'coach_plus_annual' })).toBe('coach_plus');
    expect(planFromPrice({ id: 'price_b', lookup_key: 'coach_monthly' }, ['price_b'])).toBe('coach');
  });

  it('l’ancien « Plan Complet » est lu comme box', () => {
    expect(planFromPrice({ id: 'price_complet_mensuel', lookup_key: null }, ['price_complet_mensuel', 'price_complet_annuel'])).toBe('box');
    expect(planFromPrice({ id: 'price_complet_annuel' }, ['price_complet_mensuel', 'price_complet_annuel'])).toBe('box');
  });

  it('un prix inconnu ne rend aucun plan, jamais box par défaut', () => {
    expect(planFromPrice({ id: 'price_inconnu', lookup_key: null }, ['price_complet_mensuel'])).toBeNull();
    expect(planFromPrice({ id: 'price_inconnu', lookup_key: 'autre_produit' }, [])).toBeNull();
    expect(planFromPrice({ id: 'price_complet_mensuel' })).toBeNull();
    expect(planFromPrice(null, ['price_complet_mensuel'])).toBeNull();
    expect(planFromPrice({}, ['price_complet_mensuel'])).toBeNull();
  });
});

describe('lecture des entrées', () => {
  it('plan demandé à la création : absent → box, connu → lui-même, inconnu → refus', () => {
    expect(parseRequestedPlan(undefined)).toBe('box');
    expect(parseRequestedPlan(null)).toBe('box');
    expect(parseRequestedPlan('')).toBe('box');
    expect(parseRequestedPlan('coach')).toBe('coach');
    expect(parseRequestedPlan('coach_plus')).toBe('coach_plus');
    expect(parseRequestedPlan('box')).toBe('box');
    for (const v of ['Coach', 'complete', 'trial', 'gold', 0, {}, ['coach']]) expect(parseRequestedPlan(v)).toBeNull();
  });

  it('période : absente → mensuel, connue → elle-même, inconnue → refus', () => {
    expect(parseBillingPeriod(undefined)).toBe('monthly');
    expect(parseBillingPeriod('monthly')).toBe('monthly');
    expect(parseBillingPeriod('annual')).toBe('annual');
    for (const v of ['yearly', 'Annual', 12, {}]) expect(parseBillingPeriod(v)).toBeNull();
  });

  it('plan lu en base : une valeur absente ou inconnue est box', () => {
    expect(planFromDatabase('coach')).toBe('coach');
    expect(planFromDatabase('coach_plus')).toBe('coach_plus');
    expect(planFromDatabase(undefined)).toBe('box');
    expect(planFromDatabase(null)).toBe('box');
    expect(planFromDatabase('complete')).toBe('box');
  });
});
