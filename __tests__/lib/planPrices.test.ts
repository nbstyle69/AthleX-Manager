// Résolution des prix des plans par clé de recherche Stripe (#482).

import {
  PlanPriceMissingError, legacyBoxPriceIds, planFromSubscription, resolvePlanPriceId, subscriptionPriceIds,
} from '@/lib/stripe/planPrices';

const list = jest.fn();
const stripe = { prices: { list } } as any;
let journal: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  journal = jest.spyOn(console, 'error').mockImplementation(() => {});
  delete process.env.STRIPE_PRICE_MONTHLY_ID;
  delete process.env.STRIPE_PRICE_ANNUAL_ID;
});
afterEach(() => journal.mockRestore());

describe('resolvePlanPriceId', () => {
  it.each([
    ['coach', 'monthly', 'coach_monthly'],
    ['coach', 'annual', 'coach_annual'],
    ['coach_plus', 'monthly', 'coach_plus_monthly'],
    ['coach_plus', 'annual', 'coach_plus_annual'],
    ['box', 'monthly', 'box_monthly'],
    ['box', 'annual', 'box_annual'],
  ] as const)('%s / %s : interroge Stripe avec la clé %s, prix actifs seulement', async (plan, period, cle) => {
    list.mockResolvedValue({ data: [{ id: `price_${cle}` }] });
    await expect(resolvePlanPriceId(stripe, plan, period)).resolves.toBe(`price_${cle}`);
    expect(list).toHaveBeenCalledWith({ lookup_keys: [cle], active: true, limit: 1 });
  });

  it('clé de recherche sans prix : erreur nommée, journalisée avec la clé, aucun repli', async () => {
    list.mockResolvedValue({ data: [] });
    const err = await resolvePlanPriceId(stripe, 'coach_plus', 'annual').catch((e) => e);
    expect(err).toBeInstanceOf(PlanPriceMissingError);
    expect(err.lookupKey).toBe('coach_plus_annual');
    expect(list).toHaveBeenCalledTimes(1);
    expect(journal).toHaveBeenCalledTimes(1);
    expect(journal.mock.calls[0][1]).toContain('"lookup_key":"coach_plus_annual"');
    expect(journal.mock.calls[0][1]).toContain('cle_de_recherche_introuvable');
  });

  it('une erreur Stripe remonte telle quelle', async () => {
    list.mockRejectedValue(new Error('Stripe indisponible'));
    await expect(resolvePlanPriceId(stripe, 'box', 'monthly')).rejects.toThrow('Stripe indisponible');
  });
});

describe('planFromSubscription', () => {
  const abo = (...prices: any[]) => ({ items: { data: prices.map((price) => ({ price })) } });

  it('le prix souscrit donne le plan', () => {
    expect(planFromSubscription(abo({ id: 'price_1', lookup_key: 'coach_annual' }))).toBe('coach');
    expect(planFromSubscription(abo({ id: 'price_2', lookup_key: 'coach_plus_monthly' }))).toBe('coach_plus');
    expect(planFromSubscription(abo({ id: 'price_3', lookup_key: 'box_annual' }))).toBe('box');
  });

  it('l’ancien « Plan Complet » (variables d’environnement existantes) est lu comme box', () => {
    process.env.STRIPE_PRICE_MONTHLY_ID = 'price_complet_m';
    process.env.STRIPE_PRICE_ANNUAL_ID = 'price_complet_a';
    expect(legacyBoxPriceIds()).toEqual(['price_complet_m', 'price_complet_a']);
    expect(planFromSubscription(abo({ id: 'price_complet_m', lookup_key: null }))).toBe('box');
    expect(planFromSubscription(abo({ id: 'price_complet_a', lookup_key: null }))).toBe('box');
  });

  it('prix inconnu, abonnement sans article ou absent : aucun plan', () => {
    process.env.STRIPE_PRICE_MONTHLY_ID = 'price_complet_m';
    expect(planFromSubscription(abo({ id: 'price_x', lookup_key: null }))).toBeNull();
    expect(planFromSubscription(abo({ id: 'price_x', lookup_key: 'box_extra' }))).toBeNull();
    expect(planFromSubscription({ items: { data: [] } })).toBeNull();
    expect(planFromSubscription({})).toBeNull();
    expect(planFromSubscription(null)).toBeNull();
  });

  it('sans variable d’environnement, l’ancien prix n’est plus reconnu', () => {
    expect(legacyBoxPriceIds()).toEqual([]);
    expect(planFromSubscription(abo({ id: 'price_complet_m', lookup_key: null }))).toBeNull();
  });

  it('le journal ne porte que des identifiants de prix', () => {
    expect(subscriptionPriceIds(abo({ id: 'price_1' }, { id: 'price_2' }, {}))).toEqual(['price_1', 'price_2']);
    expect(subscriptionPriceIds(null)).toEqual([]);
  });
});
