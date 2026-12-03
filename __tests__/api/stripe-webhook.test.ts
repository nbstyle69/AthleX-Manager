// Tests for app/api/stripe-webhook/route.ts (AthleX platform subscription webhook).

process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_dummy';

const mockConstructEvent = jest.fn();
const mockRetrieve = jest.fn();
const mockSubUpdate = jest.fn();
const mockSchedRelease = jest.fn();
const mockSchedRetrieve = jest.fn();
const mockPricesList = jest.fn();

jest.mock('stripe', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    webhooks: { constructEvent: mockConstructEvent },
    subscriptions: { retrieve: mockRetrieve, update: mockSubUpdate },
    subscriptionSchedules: { retrieve: mockSchedRetrieve, release: mockSchedRelease },
    prices: { list: mockPricesList },
  })),
}));

function makeChain(cfg: { awaited?: any } = {}) {
  const awaited = cfg.awaited ?? { data: null, error: null };
  const c: any = {};
  const ret = () => c;
  ['select', 'insert', 'update', 'upsert', 'delete', 'eq', 'neq', 'ilike', 'in', 'order'].forEach(
    (m) => (c[m] = jest.fn(ret)),
  );
  c.then = (resolve: Function) => Promise.resolve(awaited).then(resolve as any);
  c.catch = (reject: Function) => Promise.resolve(awaited).catch(reject as any);
  return c;
}

let currentChain: any;
jest.mock('@/lib/supabase/server', () => ({
  createServiceClient: jest.fn(() => ({ from: jest.fn(() => currentChain) })),
}));

import { POST } from '../../app/api/stripe-webhook/route';

function makeReq(opts: { signature?: string | null; body?: string } = {}): any {
  const signature = opts.signature === undefined ? 'sig_dummy' : opts.signature;
  return {
    headers: { get: (k: string) => (k === 'stripe-signature' ? signature : null) },
    text: jest.fn().mockResolvedValue(opts.body ?? '{}'),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  currentChain = makeChain();
});

describe('POST /api/stripe-webhook', () => {
  it('returns 400 when the stripe-signature header is missing', async () => {
    const res = (await POST(makeReq({ signature: null }) as any)) as any;
    expect(res._status).toBe(400);
    expect(mockConstructEvent).not.toHaveBeenCalled();
  });

  it('returns 400 when signature verification fails', async () => {
    mockConstructEvent.mockImplementation(() => {
      throw new Error('bad sig');
    });
    const res = (await POST(makeReq() as any)) as any;
    expect(res._status).toBe(400);
    expect(res._data.error).toBe('bad sig');
  });

  it('activates the box subscription on checkout.session.completed (active)', async () => {
    mockConstructEvent.mockReturnValue({
      type: 'checkout.session.completed',
      data: { object: { metadata: { box_id: 'box-1' }, customer: 'cus_1', subscription: 'sub_1' } },
    });
    mockRetrieve.mockResolvedValue({ status: 'active', current_period_end: 1800000000, trial_end: null });

    const res = (await POST(makeReq() as any)) as any;

    expect(res._status).toBe(200);
    expect(res._data).toEqual({ received: true });
    // Upsert sur box_id : une box sans ligne en reçoit une (A2, #438).
    expect(currentChain.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        box_id: 'box-1',
        stripe_customer_id: 'cus_1',
        stripe_subscription_id: 'sub_1',
        plan_tier: 'complete',
        status: 'active',
      }),
      { onConflict: 'box_id' },
    );
  });

  it('marks the subscription trialing when Stripe reports a trial', async () => {
    mockConstructEvent.mockReturnValue({
      type: 'checkout.session.completed',
      data: { object: { metadata: { box_id: 'box-1' }, customer: 'cus_1', subscription: 'sub_1' } },
    });
    mockRetrieve.mockResolvedValue({ status: 'trialing', current_period_end: 1800000000, trial_end: 1790000000 });

    await POST(makeReq() as any);

    expect(currentChain.upsert).toHaveBeenCalledWith(expect.objectContaining({ status: 'trialing' }), { onConflict: 'box_id' });
  });

  it('ignores checkout.session.completed without box_id (no write)', async () => {
    mockConstructEvent.mockReturnValue({
      type: 'checkout.session.completed',
      data: { object: { metadata: {}, customer: 'cus_1', subscription: 'sub_1' } },
    });
    const res = (await POST(makeReq() as any)) as any;
    expect(res._status).toBe(200);
    expect(mockRetrieve).not.toHaveBeenCalled();
    expect(currentChain.update).not.toHaveBeenCalled();
  });

  it('cancels the subscription on customer.subscription.deleted', async () => {
    mockConstructEvent.mockReturnValue({
      type: 'customer.subscription.deleted',
      data: { object: { customer: 'cus_9' } },
    });
    await POST(makeReq() as any);
    expect(currentChain.update).toHaveBeenCalledWith({ status: 'canceled', stripe_subscription_id: null });
    expect(currentChain.eq).toHaveBeenCalledWith('stripe_customer_id', 'cus_9');
  });

  it('customer.subscription.updated : période lue dans items.data[] (racine absente, API >= 2025-03-31)', async () => {
    mockConstructEvent.mockReturnValue({
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_1TsSrdJDlbyV6Ki3GmhQTY7G',
          customer: 'cus_UKQF',
          status: 'active',
          trial_end: null,
          items: { data: [{ current_period_start: 1786562193, current_period_end: 1789240593 }] },
        },
        previous_attributes: { items: { data: [{ current_period_end: 1786562193 }] } },
      },
    });
    await POST(makeReq() as any);
    expect(currentChain.update).toHaveBeenCalledWith({
      status: 'active',
      current_period_end: '2026-09-12T19:16:33.000Z',
      trial_ends_at: null,
    });
    expect(currentChain.eq).toHaveBeenCalledWith('stripe_customer_id', 'cus_UKQF');
  });

  it('customer.subscription.updated : sans période nulle part, status seul est écrit', async () => {
    mockConstructEvent.mockReturnValue({
      type: 'customer.subscription.updated',
      data: { object: { customer: 'cus_UKQF', status: 'past_due', trial_end: null } },
    });
    await POST(makeReq() as any);
    expect(currentChain.update).toHaveBeenCalledWith({ status: 'past_due', trial_ends_at: null });
  });

  it('checkout.session.completed : période depuis les items quand retrieve ne la met pas à la racine', async () => {
    mockConstructEvent.mockReturnValue({
      type: 'checkout.session.completed',
      data: { object: { metadata: { box_id: 'box-1' }, customer: 'cus_1', subscription: 'sub_1' } },
    });
    mockRetrieve.mockResolvedValue({ status: 'active', trial_end: null, items: { data: [{ current_period_end: 1789240593 }] } });
    await POST(makeReq() as any);
    expect(currentChain.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'active', current_period_end: '2026-09-12T19:16:33.000Z' }),
      { onConflict: 'box_id' },
    );
  });

  it('sets past_due on invoice.payment_failed', async () => {
    mockConstructEvent.mockReturnValue({
      type: 'invoice.payment_failed',
      data: { object: { customer: 'cus_9' } },
    });
    await POST(makeReq() as any);
    expect(currentChain.update).toHaveBeenCalledWith({ status: 'past_due' });
    expect(currentChain.eq).toHaveBeenCalledWith('stripe_customer_id', 'cus_9');
  });

  it('returns 500 when downstream processing throws', async () => {
    mockConstructEvent.mockReturnValue({
      type: 'checkout.session.completed',
      data: { object: { metadata: { box_id: 'box-1' }, customer: 'cus_1', subscription: 'sub_1' } },
    });
    mockRetrieve.mockRejectedValue(new Error('stripe down'));
    const res = (await POST(makeReq() as any)) as any;
    expect(res._status).toBe(500);
    // Corps générique : le détail de l'erreur reste dans le journal, nettoyé.
    expect(res._data.error).toBe('Webhook processing failed');
  });

  describe('billing_source : les lignes manual ne sont jamais touchées', () => {
    // Chaque écriture Stripe est filtrée par .eq('billing_source', 'stripe') sur
    // box_subscriptions ET owner_subscriptions : une ligne manual est hors cible.
    function expectStripeOnlyFilter(times: number) {
      const calls = currentChain.eq.mock.calls.filter((c: any[]) => c[0] === 'billing_source');
      expect(calls).toHaveLength(times);
      calls.forEach((c: any[]) => expect(c[1]).toBe('stripe'));
    }

    it('customer.subscription.updated filtre billing_source = stripe (box + owner)', async () => {
      mockConstructEvent.mockReturnValue({
        type: 'customer.subscription.updated',
        data: { object: { customer: 'cus_manual', status: 'canceled', trial_end: null } },
      });
      await POST(makeReq() as any);
      expect(currentChain.update).toHaveBeenCalledTimes(2);
      expectStripeOnlyFilter(2);
    });

    it('customer.subscription.deleted filtre billing_source = stripe', async () => {
      mockConstructEvent.mockReturnValue({ type: 'customer.subscription.deleted', data: { object: { customer: 'cus_manual' } } });
      await POST(makeReq() as any);
      expectStripeOnlyFilter(2);
    });

    it('invoice.payment_failed filtre billing_source = stripe', async () => {
      mockConstructEvent.mockReturnValue({ type: 'invoice.payment_failed', data: { object: { customer: 'cus_manual' } } });
      await POST(makeReq() as any);
      expectStripeOnlyFilter(2);
    });

    it('checkout.session.completed pose billing_source = stripe (box et owner)', async () => {
      mockConstructEvent.mockReturnValue({
        type: 'checkout.session.completed',
        data: { object: { metadata: { box_id: 'box-1' }, customer: 'cus_1', subscription: 'sub_1' } },
      });
      mockRetrieve.mockResolvedValue({ status: 'active', current_period_end: 1800000000, trial_end: null });
      await POST(makeReq() as any);
      expect(currentChain.upsert).toHaveBeenCalledWith(expect.objectContaining({ billing_source: 'stripe' }), { onConflict: 'box_id' });

      jest.clearAllMocks();
      mockConstructEvent.mockReturnValue({
        type: 'checkout.session.completed',
        data: { object: { metadata: { owner_subscription: '1', supabase_owner_id: 'own-1', box_quota: '3' }, customer: 'cus_o', subscription: 'sub_o' } },
      });
      mockRetrieve.mockResolvedValue({ status: 'active', current_period_end: 1800000000, trial_end: null });
      await POST(makeReq() as any);
      expect(currentChain.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ owner_id: 'own-1', billing_source: 'stripe', status: 'active' }),
        { onConflict: 'owner_id' },
      );
    });
  });

  describe('cycle de vie : past_due / unpaid / incomplete / invoice.paid', () => {
    it('past_due est écrit tel quel, accès conservé côté layout', async () => {
      mockConstructEvent.mockReturnValue({
        type: 'customer.subscription.updated',
        data: { object: { customer: 'cus_1', status: 'past_due', trial_end: null, items: { data: [{ current_period_end: 1789240593 }] } } },
      });
      await POST(makeReq() as any);
      expect(currentChain.update).toHaveBeenCalledWith({ status: 'past_due', current_period_end: '2026-09-12T19:16:33.000Z', trial_ends_at: null });
    });

    it('unpaid → canceled (réglage Stripe « cancel après retries »)', async () => {
      mockConstructEvent.mockReturnValue({
        type: 'customer.subscription.updated',
        data: { object: { customer: 'cus_1', status: 'unpaid', trial_end: null } },
      });
      await POST(makeReq() as any);
      expect(currentChain.update).toHaveBeenCalledWith({ status: 'canceled', trial_ends_at: null });
    });

    it.each(['incomplete', 'incomplete_expired', 'paused'])('%s : aucune écriture', async (status) => {
      mockConstructEvent.mockReturnValue({
        type: 'customer.subscription.updated',
        data: { object: { customer: 'cus_1', status, trial_end: null } },
      });
      const res = (await POST(makeReq() as any)) as any;
      expect(res._status).toBe(200);
      expect(currentChain.update).not.toHaveBeenCalled();
    });

    it('invoice.paid : seule une ligne past_due repasse active (box + owner, stripe uniquement)', async () => {
      mockConstructEvent.mockReturnValue({ type: 'invoice.paid', data: { object: { customer: 'cus_1' } } });
      await POST(makeReq() as any);
      expect(currentChain.update).toHaveBeenCalledTimes(2);
      expect(currentChain.update).toHaveBeenCalledWith({ status: 'active' });
      expect(currentChain.eq).toHaveBeenCalledWith('status', 'past_due');
      expect(currentChain.eq.mock.calls.filter((c: any[]) => c[0] === 'billing_source' && c[1] === 'stripe')).toHaveLength(2);
    });
  });
});


// ── #482, lot 5 PR 2 : box_subscriptions.plan vient du prix réellement souscrit ──
describe('plan écrit d’après le prix souscrit', () => {
  let journal: jest.SpyInstance;
  beforeEach(() => {
    journal = jest.spyOn(console, 'error').mockImplementation(() => {});
    process.env.STRIPE_PRICE_MONTHLY_ID = 'price_complet_m';
    process.env.STRIPE_PRICE_ANNUAL_ID = 'price_complet_a';
  });
  afterEach(() => {
    journal.mockRestore();
    delete process.env.STRIPE_PRICE_MONTHLY_ID;
    delete process.env.STRIPE_PRICE_ANNUAL_ID;
  });

  const checkout = () => mockConstructEvent.mockReturnValue({
    type: 'checkout.session.completed',
    data: { object: { metadata: { box_id: 'box-1' }, customer: 'cus_1', subscription: 'sub_1' } },
  });
  const abo = (price: any, extra: any = {}) => ({ id: 'sub_1', status: 'active', trial_end: null, items: { data: [{ current_period_end: 1800000000, price }] }, ...extra });
  const journalPrixInconnu = () => journal.mock.calls.filter((c) => String(c[1]).includes('PRIX_INCONNU'));

  it.each([
    ['coach_monthly', 'coach'], ['coach_annual', 'coach'],
    ['coach_plus_monthly', 'coach_plus'], ['coach_plus_annual', 'coach_plus'],
    ['box_monthly', 'box'], ['box_annual', 'box'],
  ])('checkout.session.completed : prix %s → plan %s, plan_tier reste « complete »', async (cle, plan) => {
    checkout();
    mockRetrieve.mockResolvedValue(abo({ id: `price_${cle}`, lookup_key: cle }));
    const res = (await POST(makeReq() as any)) as any;
    expect(res._status).toBe(200);
    expect(currentChain.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ box_id: 'box-1', plan, plan_tier: 'complete', status: 'active' }),
      { onConflict: 'box_id' },
    );
    expect(journalPrixInconnu()).toHaveLength(0);
  });

  it('checkout.session.completed : ancien « Plan Complet » → plan box', async () => {
    checkout();
    mockRetrieve.mockResolvedValue(abo({ id: 'price_complet_a', lookup_key: null }));
    await POST(makeReq() as any);
    expect(currentChain.upsert.mock.calls[0][0]).toEqual(expect.objectContaining({ plan: 'box', plan_tier: 'complete' }));
  });

  it('checkout.session.completed : prix inconnu → aucun plan écrit, journalisé, le reste de la ligne est écrit', async () => {
    checkout();
    mockRetrieve.mockResolvedValue(abo({ id: 'price_inconnu', lookup_key: 'autre_produit' }));
    const res = (await POST(makeReq() as any)) as any;
    expect(res._status).toBe(200);
    const ecrit = currentChain.upsert.mock.calls[0][0];
    expect(ecrit).not.toHaveProperty('plan');
    expect(ecrit).toEqual(expect.objectContaining({ box_id: 'box-1', plan_tier: 'complete', status: 'active' }));
    expect(journalPrixInconnu()).toHaveLength(1);
    expect(journalPrixInconnu()[0][1]).toContain('price_inconnu');
  });

  it('customer.subscription.updated : le plan suit le prix, sur la ligne de CET abonnement seulement', async () => {
    mockConstructEvent.mockReturnValue({
      type: 'customer.subscription.updated',
      data: { object: abo({ id: 'price_cp', lookup_key: 'coach_plus_monthly' }, { id: 'sub_9', customer: 'cus_1' }) },
    });
    const res = (await POST(makeReq() as any)) as any;
    expect(res._status).toBe(200);
    expect(currentChain.update).toHaveBeenCalledWith({ plan: 'coach_plus' });
    expect(currentChain.eq).toHaveBeenCalledWith('stripe_subscription_id', 'sub_9');
    // Le statut reste écrit sans le plan (comportement d'avant, par client).
    expect(currentChain.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'active' }));
    expect(currentChain.update.mock.calls.filter((c: any[]) => 'plan' in c[0])).toHaveLength(1);
  });

  it('customer.subscription.updated : prix inconnu → statut écrit, plan jamais, journalisé', async () => {
    mockConstructEvent.mockReturnValue({
      type: 'customer.subscription.updated',
      data: { object: abo({ id: 'price_extra_box', lookup_key: null }, { id: 'sub_9', customer: 'cus_1' }) },
    });
    const res = (await POST(makeReq() as any)) as any;
    expect(res._status).toBe(200);
    expect(currentChain.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'active' }));
    expect(currentChain.update.mock.calls.filter((c: any[]) => 'plan' in c[0])).toHaveLength(0);
    expect(currentChain.eq).not.toHaveBeenCalledWith('stripe_subscription_id', 'sub_9');
    expect(journalPrixInconnu()).toHaveLength(1);
  });

  it('abonnement Multi du propriétaire : aucun plan écrit sur owner_subscriptions', async () => {
    mockConstructEvent.mockReturnValue({
      type: 'checkout.session.completed',
      data: { object: { metadata: { owner_subscription: '1', supabase_owner_id: 'owner-1', box_quota: '2' }, customer: 'cus_1', subscription: 'sub_m' } },
    });
    mockRetrieve.mockResolvedValue(abo({ id: 'price_complet_m', lookup_key: null }));
    await POST(makeReq() as any);
    expect(currentChain.upsert.mock.calls[0][0]).not.toHaveProperty('plan');
    expect(currentChain.upsert.mock.calls[0][0]).toEqual(expect.objectContaining({ plan_tier: 'multi' }));
  });
});


// #482, lot 5 PR 3 — la base refuse la descente à la bascule (PLAN_DESCENTE) :
// le plan ne descend pas, Stripe est remis sur l'ancien prix, et le webhook
// répond 200 (un 500 serait rejoué pendant des jours pour le même refus).
describe('customer.subscription.updated : refus PLAN_DESCENTE de la base', () => {
  const ERR = { code: '23514', message: 'PLAN_DESCENTE: L’existant de ta box dépasse le plan Coach : athletes.', details: '{}', hint: 'box' };
  const prix = (cle: string) => ({ id: `price_${cle}`, lookup_key: cle, recurring: { interval: 'month' } });
  const abo = (cle: string, extra: any = {}) => ({
    id: 'sub_9', customer: 'cus_1', status: 'active', trial_end: null, schedule: null, metadata: {},
    items: { data: [{ id: 'si_1', quantity: 1, current_period_end: 1800000000, price: prix(cle) }] }, ...extra,
  });
  const evenement = (cle: string) => mockConstructEvent.mockReturnValue({ type: 'customer.subscription.updated', data: { object: abo(cle) } });

  /** Base : plan `enBase` ; l'écriture d'un plan plus bas est refusée par `erreur`. */
  function base(enBase: string, erreur: any) {
    const ecritures: any[] = [];
    const c: any = {};
    let dernier: any = null;
    ['select', 'insert', 'upsert', 'delete', 'eq', 'neq', 'in'].forEach((m) => (c[m] = jest.fn(() => c)));
    c.update = jest.fn((v: any) => { dernier = v; ecritures.push(v); return c; });
    c.maybeSingle = jest.fn(async () => ({ data: { plan: enBase }, error: null }));
    c.then = (resolve: Function) => {
      const refuse = dernier && 'plan' in dernier && dernier.plan !== enBase;
      dernier = null;
      return Promise.resolve(refuse ? { data: null, error: erreur } : { data: null, error: null }).then(resolve as any);
    };
    currentChain = c;
    return ecritures;
  }

  let journal: jest.SpyInstance;
  let chezStripe: any;
  beforeEach(() => {
    journal = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockPricesList.mockImplementation(async ({ lookup_keys }: any) => ({ data: [{ id: `price_${lookup_keys[0]}` }] }));
    mockRetrieve.mockImplementation(async () => chezStripe);
    mockSubUpdate.mockImplementation(async (_id: string, p: any) => {
      chezStripe = abo(String(p.items[0].price).replace('price_', ''), { metadata: p.metadata });
      return chezStripe;
    });
  });
  afterEach(() => journal.mockRestore());

  it('répond 200, ne descend pas le plan, remet Stripe sur l’ancien prix sans prorata, et journalise', async () => {
    base('box', ERR);
    chezStripe = abo('coach_monthly');
    evenement('coach_monthly');
    const res = (await POST(makeReq() as any)) as any;
    expect(res._status).toBe(200);
    expect(res._data).toEqual({ received: true });
    expect(mockSubUpdate).toHaveBeenCalledTimes(1);
    const [id, params, opts] = mockSubUpdate.mock.calls[0];
    expect(id).toBe('sub_9');
    expect(params.items).toEqual([{ id: 'si_1', price: 'price_box_monthly' }]);
    expect(params.proration_behavior).toBe('none');
    expect(opts.idempotencyKey).toBe('box-plan:retour:sub_9:price_coach_monthly:price_box_monthly:0');
    const ligne = journal.mock.calls.map((c) => String(c[1])).find((l) => l.includes('PLAN_DESCENTE'));
    expect(JSON.parse(ligne as string)).toEqual({ etape: 'customer.subscription.updated', code: 'PLAN_DESCENTE', plan_vise: 'coach', plan_remis: 'box', remise: 'faite' });
    // Le statut de l'abonnement Multi du propriétaire reste écrit : le refus n'interrompt pas la suite.
    expect(currentChain.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'active', updated_at: expect.any(String) }));
  });

  it('pas de boucle : l’événement né de la remise (ancien prix) écrit le plan en base et n’appelle plus Stripe', async () => {
    base('box', ERR);
    chezStripe = abo('coach_monthly');
    evenement('coach_monthly');
    await POST(makeReq() as any);
    expect(mockSubUpdate).toHaveBeenCalledTimes(1);

    // Stripe émet customer.subscription.updated pour la remise : prix box.
    evenement('box_monthly');
    const res = (await POST(makeReq() as any)) as any;
    expect(res._status).toBe(200);
    expect(mockSubUpdate).toHaveBeenCalledTimes(1);
    expect(mockSchedRelease).not.toHaveBeenCalled();
  });

  it('le même événement rejoué après la remise : toujours 200, Stripe n’est pas rappelé', async () => {
    base('box', ERR);
    chezStripe = abo('coach_monthly');
    evenement('coach_monthly');
    await POST(makeReq() as any);
    const res = (await POST(makeReq() as any)) as any;
    expect(res._status).toBe(200);
    expect(mockSubUpdate).toHaveBeenCalledTimes(1);
    expect(journal.mock.calls.map((c) => String(c[1])).filter((l) => l.includes('sans_objet'))).toHaveLength(1);
  });

  it('l’échéancier encore attaché est relâché avant la remise', async () => {
    base('box', ERR);
    chezStripe = abo('coach_monthly', { schedule: 'sched_1' });
    mockSchedRetrieve.mockResolvedValue({ id: 'sched_1', status: 'active', metadata: { athlex_box_plan_change: '1' } });
    evenement('coach_monthly');
    const res = (await POST(makeReq() as any)) as any;
    expect(res._status).toBe(200);
    expect(mockSchedRelease).toHaveBeenCalledWith('sched_1', {}, expect.objectContaining({ idempotencyKey: expect.stringContaining('sched_1') }));
    expect(mockSchedRelease.mock.invocationCallOrder[0]).toBeLessThan(mockSubUpdate.mock.invocationCallOrder[0]);
  });

  it('une autre erreur de la base sur le plan reste un 500 (rejouable), sans toucher Stripe', async () => {
    base('box', { code: '42501', message: 'permission denied for table box_subscriptions' });
    chezStripe = abo('coach_monthly');
    evenement('coach_monthly');
    const res = (await POST(makeReq() as any)) as any;
    expect(res._status).toBe(500);
    expect(mockSubUpdate).not.toHaveBeenCalled();
  });

  it('un refus PLAN_LIMITE n’est pas pris pour une descente : 500, sans toucher Stripe', async () => {
    base('box', { code: '23514', message: 'PLAN_LIMITE: non inclus', details: '{}' });
    chezStripe = abo('coach_monthly');
    evenement('coach_monthly');
    const res = (await POST(makeReq() as any)) as any;
    expect(res._status).toBe(500);
    expect(mockSubUpdate).not.toHaveBeenCalled();
  });

  it('la remise échoue chez Stripe : 500, l’événement sera rejoué', async () => {
    base('box', ERR);
    chezStripe = abo('coach_monthly');
    mockSubUpdate.mockRejectedValue(new Error('stripe down'));
    evenement('coach_monthly');
    const res = (await POST(makeReq() as any)) as any;
    expect(res._status).toBe(500);
  });
});
