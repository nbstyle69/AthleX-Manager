// #482 lot 5 PR 5 — commission par plan : le taux vient du plan de la box
// VENDEUSE, lu en base à la vente. 4 % en Coach, 2 % en Coach+ et en Box,
// 2 % si le plan ne se lit pas. Les variables d'environnement n'ont plus
// d'effet : elles sont posées ici à des valeurs absurdes AVANT l'import.
// Faux Stripe et fausse base : la commission réelle est relevée chez Stripe
// en mode test (rapport de la PR).

process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
process.env.PLATFORM_FEE_PERCENT = '50';
process.env.MEMBERSHIP_FEE_PERCENT = '50';

import fs from 'fs';
import path from 'path';

const mockStripeCalls: { path: string; args: any[] }[] = [];
const mockDeep = (p: string): any => new Proxy(function stripeFn() { /* appelable */ }, {
  get: (_t, k) => (k === 'then' ? undefined : mockDeep(`${p}.${String(k)}`)),
  apply: (_t, _this, args) => { mockStripeCalls.push({ path: p, args }); return Promise.resolve({ id: 'x', url: 'https://stripe.test/x', data: [] }); },
});
jest.mock('stripe', () => ({ __esModule: true, default: jest.fn().mockImplementation(() => mockDeep('stripe')) }));

jest.mock('@/lib/supabase/server', () => ({
  createServiceClient: jest.fn(), createClient: jest.fn(), getServerUser: jest.fn().mockResolvedValue(null),
}));
jest.mock('@/lib/isBoxOwnerAdmin', () => ({ isBoxOwnerAdmin: jest.fn().mockResolvedValue(true) }));

import { createServiceClient, createClient } from '@/lib/supabase/server';
import { fakeSupabase } from '../__fixtures__/fakeSupabase';
import { POST as programCheckout } from '../../app/api/create-program-checkout/route';
import { POST as programmingCheckout } from '../../app/api/create-programming-checkout/route';
import {
  FALLBACK_PROGRAM_FEE_PERCENT, loadProgramFeePercent, programFeeCents, programFeePercentForPlan,
} from '@/lib/programFee';

const req = (body: any): any => ({ json: jest.fn().mockResolvedValue(body), headers: new Map(), url: 'http://x/api' });
const sessionCreate = () => mockStripeCalls.find((c) => c.path === 'stripe.checkout.sessions.create')!.args;

type Setup = {
  /** Plan de la box vendeuse ; undefined : aucune ligne d'abonnement. */
  sellerPlan?: unknown;
  /** Plan de la box acheteuse (programmation) : ne doit jamais compter. */
  buyerPlan?: string;
  priceCents?: number;
  recurring?: boolean;
  /** La lecture du plan échoue. */
  planUnreadable?: 'error' | 'throw';
};

function setup(o: Setup = {}) {
  const subs: any[] = [];
  if (o.sellerPlan !== undefined) subs.push({ box_id: 'vend', plan: o.sellerPlan });
  if (o.buyerPlan) subs.push({ box_id: 'ach', plan: o.buyerPlan });
  const db = fakeSupabase({
    boxes: [
      { id: 'vend', name: 'Box V', slug: 'box-v', stripe_account_id: 'acct_vend', stripe_onboarding_complete: true, archived_at: null, archive_scheduled_at: null },
      { id: 'ach', name: 'Box A', archived_at: null, archive_scheduled_at: null },
    ],
    box_subscriptions: subs,
    programs: [{
      id: 'prog', box_id: 'vend', title: 'Programme', description: null, price_cents: o.priceCents ?? 5000, currency: 'eur',
      type: o.recurring ? 'ongoing' : 'fixed', image_url: null, is_active: true, stripe_product_id: 'prod', stripe_price_id: 'price',
    }],
    box_programming: [{
      id: 'off', publisher_box_id: 'vend', title: 'Offre', description: null, price_cents: o.priceCents ?? 5000, currency: 'eur',
      billing: o.recurring ? 'monthly' : 'one_time', is_published: true, visibility: 'public', stripe_product_id: 'prod', stripe_price_id: 'price',
    }],
    box_programming_subscriptions: [],
    box_programming_invitations: [],
  });
  const client = db.client;
  if (o.planUnreadable) {
    const from = client.from;
    client.from = (table: string) => {
      if (table !== 'box_subscriptions') return from(table);
      if (o.planUnreadable === 'throw') throw new Error('réseau');
      const c: any = { select: () => c, eq: () => c, maybeSingle: async () => ({ data: { plan: 'coach' }, error: { code: 'PGRST301' } }) };
      return c;
    };
  }
  (createServiceClient as jest.Mock).mockReturnValue(client);
  (createClient as jest.Mock).mockResolvedValue({ auth: { getUser: async () => ({ data: { user: { id: 'owner', email: null } } }) } });
  mockStripeCalls.length = 0;
  return db;
}

const sellProgram = () => programCheckout(req({ program_id: 'prog' }));
const sellProgramming = () => programmingCheckout(req({ programming_id: 'off', subscriber_box_id: 'ach' }));

let errorSpy: jest.SpyInstance;
beforeEach(() => { errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => errorSpy.mockRestore());

describe.each([
  ['programme (create-program-checkout)', sellProgram],
  ['programmation de box à box (create-programming-checkout)', sellProgramming],
])('%s', (_nom, sell) => {
  it.each([
    ['coach', 4, 200],
    ['coach_plus', 2, 100],
    ['box', 2, 100],
  ])('box vendeuse en plan %s : %i %%, soit %i centimes sur 50 €', async (plan, percent, cents) => {
    setup({ sellerPlan: plan });
    const res = await sell();
    expect(res.status).toBe(200);
    const [params, opts] = sessionCreate();
    expect(opts).toEqual({ stripeAccount: 'acct_vend' });
    expect(params.payment_intent_data.application_fee_amount).toBe(cents);
    expect(params.metadata.platform_fee_cents).toBe(String(cents));
    expect(params.subscription_data).toBeUndefined();
    void percent;
  });

  it.each([
    ['coach', 4],
    ['coach_plus', 2],
    ['box', 2],
  ])('vente récurrente, plan %s : application_fee_percent %i', async (plan, percent) => {
    setup({ sellerPlan: plan, recurring: true });
    await sell();
    const [params] = sessionCreate();
    expect(params.subscription_data.application_fee_percent).toBe(percent);
    expect(params.metadata.platform_fee_cents).toBe(String(50 * percent));
    expect(params.payment_intent_data).toBeUndefined();
  });

  it.each([
    ['plan inconnu', { sellerPlan: 'premium' }],
    ['plan vide', { sellerPlan: null }],
    ['aucune ligne d’abonnement', {}],
    ['lecture en erreur', { sellerPlan: 'coach', planUnreadable: 'error' as const }],
    ['lecture qui jette', { sellerPlan: 'coach', planUnreadable: 'throw' as const }],
  ])('%s : 2 %%, la vente a lieu', async (_cas, o) => {
    setup(o);
    const res = await sell();
    expect(res.status).toBe(200);
    const [params] = sessionCreate();
    expect(params.payment_intent_data.application_fee_amount).toBe(100);
    expect(params.metadata.platform_fee_cents).toBe('100');
  });

  it('arrondi au centime le plus proche (métadonnées comprises)', async () => {
    setup({ sellerPlan: 'coach', priceCents: 2990 }); // 119,6 → 120
    await sell();
    expect(sessionCreate()[0].payment_intent_data.application_fee_amount).toBe(120);
    expect(sessionCreate()[0].metadata.platform_fee_cents).toBe('120');

    setup({ sellerPlan: 'box', priceCents: 2920 }); // 58,4 → 58
    await sell();
    expect(sessionCreate()[0].payment_intent_data.application_fee_amount).toBe(58);

    setup({ sellerPlan: 'box', priceCents: 2925 }); // 58,5 → 59
    await sell();
    expect(sessionCreate()[0].payment_intent_data.application_fee_amount).toBe(59);
  });

  it('le plan est lu pour la box vendeuse, en base, à chaque vente', async () => {
    const db = setup({ sellerPlan: 'coach' });
    await sell();
    const lectures = db.reads.filter((r) => r.table === 'box_subscriptions');
    expect(lectures).toEqual([{ table: 'box_subscriptions', match: { box_id: 'vend' } }]);
  });
});

describe('programmation de box à box : seul le plan de la vendeuse compte', () => {
  it('vendeuse Coach, acheteuse Box : 4 %', async () => {
    setup({ sellerPlan: 'coach', buyerPlan: 'box' });
    await sellProgramming();
    expect(sessionCreate()[0].payment_intent_data.application_fee_amount).toBe(200);
  });

  it('vendeuse Box, acheteuse Coach : 2 %', async () => {
    setup({ sellerPlan: 'box', buyerPlan: 'coach' });
    await sellProgramming();
    expect(sessionCreate()[0].payment_intent_data.application_fee_amount).toBe(100);
  });
});

describe('lib/programFee', () => {
  it('taux par plan, et 2 % pour tout le reste', () => {
    expect(['coach', 'coach_plus', 'box'].map(programFeePercentForPlan)).toEqual([4, 2, 2]);
    expect([undefined, null, '', 'COACH', 'premium', 4, {}].map(programFeePercentForPlan)).toEqual([2, 2, 2, 2, 2, 2, 2]);
    expect(FALLBACK_PROGRAM_FEE_PERCENT).toBe(2);
  });

  it('arrondi au centime', () => {
    expect(programFeeCents(5000, 4)).toBe(200);
    expect(programFeeCents(2990, 4)).toBe(120);
    expect(programFeeCents(2920, 2)).toBe(58);
    expect(programFeeCents(2925, 2)).toBe(59);
    expect(programFeeCents(1, 2)).toBe(0);
    expect(programFeeCents(5000, 0)).toBe(0);
  });

  it('lecture en échec : 2 %, journalisée sans donnée de la box', async () => {
    const service = { from: () => { const c: any = { select: () => c, eq: () => c, maybeSingle: async () => ({ data: null, error: { code: '42501', message: 'box 123 refusée' } }) }; return c; } };
    expect(await loadProgramFeePercent(service, 'box-secrete')).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith('programFee: plan illisible', '42501');
    expect(JSON.stringify(errorSpy.mock.calls)).not.toMatch(/box-secrete|refusée/);
  });
});

describe('variables d’environnement de commission : plus lues nulle part', () => {
  const racine = path.join(__dirname, '..', '..');
  const sources = (dir: string): string[] => fs.readdirSync(path.join(racine, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return sources(rel);
    return /\.(ts|tsx|js|mjs)$/.test(e.name) ? [rel] : [];
  });

  it('aucun fichier de app, lib, components ni scripts ne les nomme', () => {
    const fautifs = ['app', 'lib', 'components', 'scripts'].flatMap(sources)
      .filter((f) => /PLATFORM_FEE_PERCENT|MEMBERSHIP_FEE_PERCENT/.test(fs.readFileSync(path.join(racine, f), 'utf8')));
    expect(fautifs).toEqual([]);
  });

  it('PLATFORM_FEE_PERCENT=50 est sans effet (vérifié plus haut : 4 % et 2 %)', async () => {
    expect(process.env.PLATFORM_FEE_PERCENT).toBe('50');
    setup({ sellerPlan: 'coach' });
    await sellProgram();
    expect(sessionCreate()[0].payment_intent_data.application_fee_amount).toBe(200);
  });
});
