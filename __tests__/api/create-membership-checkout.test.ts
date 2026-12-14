// Tests for app/api/create-membership-checkout/route.ts
// (moyens de paiement : SEPA sur l'abonnement, carte seule sur Drop-in/Carnet)

process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
// #482 PR 5 : ces variables ne sont plus lues ; posées avant l'import, elles
// doivent rester sans effet (0 % en dur sur une adhésion).
process.env.MEMBERSHIP_FEE_PERCENT = '50';
process.env.PLATFORM_FEE_PERCENT = '50';

const mockSessionsCreate = jest.fn().mockResolvedValue({ url: 'https://checkout.test/s' });
const mockPricesCreate = jest.fn().mockResolvedValue({ id: 'price_new' });
const mockProductsCreate = jest.fn().mockResolvedValue({ id: 'prod_new' });

jest.mock('stripe', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    checkout: { sessions: { create: mockSessionsCreate } },
    prices: { create: mockPricesCreate },
    products: { create: mockProductsCreate },
  })),
}));

interface ChainCfg { single?: any; awaited?: any }

function makeChain(cfg: ChainCfg = {}) {
  const awaited = cfg.awaited ?? { data: null, error: null };
  const c: any = {};
  const ret = () => c;
  ['select', 'insert', 'update', 'upsert', 'eq', 'ilike'].forEach((m) => (c[m] = jest.fn(ret)));
  c.then = (resolve: Function) => Promise.resolve(awaited).then(resolve as any);
  c.single = jest.fn().mockResolvedValue(cfg.single ?? awaited);
  c.maybeSingle = jest.fn().mockResolvedValue(cfg.single ?? awaited);
  return c;
}

let chains: Record<string, any>;
const fromSpy = jest.fn((table: string) => (chains[table] ??= makeChain()));

const mockGetServerUser = jest.fn();
const mockRpc = jest.fn();

jest.mock('@/lib/supabase/server', () => ({
  createServiceClient: jest.fn(() => ({ from: fromSpy, rpc: mockRpc })),
  getServerUser: (...args: unknown[]) => mockGetServerUser(...args),
}));

import { POST } from '../../app/api/create-membership-checkout/route';

const BOX = {
  id: 'box-1', name: 'CrossFit Test', slug: 'cf-test',
  stripe_account_id: 'acct_1', stripe_onboarding_complete: true,
};

function plan(overrides: Record<string, any> = {}) {
  return {
    id: 'plan-1', box_id: 'box-1', name: 'Illimité', description: null,
    price_cents: 8900, currency: 'eur', is_active: true,
    stripe_product_id: 'prod_1', stripe_price_id: 'price_1',
    plan_type: 'subscription', credits: null, validity_days: null,
    commitment_months: null,
    ...overrides,
  };
}

// Lot 3 : un abonnement exige le jour de prélèvement (tests dédiés dans
// membership-billing-routes.test.ts) ; ici on pose le 5 par défaut.
function makeReq(body: any): any {
  return { json: jest.fn().mockResolvedValue({ billing_day: 5, ...body }) };
}

beforeEach(() => {
  jest.clearAllMocks();
  chains = {};
  mockSessionsCreate.mockResolvedValue({ url: 'https://checkout.test/s' });
  mockGetServerUser.mockResolvedValue(null);
  mockRpc.mockReset();
  // #482 : la box a de la place, sauf dans les tests qui disent le contraire.
  mockRpc.mockResolvedValue({ data: { refus_athlete: null }, error: null });
});

describe('adhésion : commission AthleX nulle, en dur (#482 PR 5)', () => {
  it.each([
    ['abonnement', {}],
    ['drop-in', { plan_type: 'drop_in', credits: 1 }],
    ['carnet', { plan_type: 'pack', credits: 10 }],
  ])('%s : aucune commission envoyée à Stripe, platform_fee_cents à 0', async (_nom, overrides) => {
    chains.membership_plans = makeChain({ single: { data: plan(overrides), error: null } });
    chains.boxes = makeChain({ single: { data: BOX, error: null } });

    const res = (await POST(makeReq({ plan_id: 'plan-1' }) as any)) as any;

    expect(res._status).toBe(200);
    expect(process.env.MEMBERSHIP_FEE_PERCENT).toBe('50');
    const [params, opts] = mockSessionsCreate.mock.calls[0];
    expect(opts).toEqual({ stripeAccount: 'acct_1' });
    expect(JSON.stringify(params)).not.toContain('application_fee');
    expect(params.metadata.platform_fee_cents).toBe('0');
  });
});

describe('POST /api/create-membership-checkout', () => {
  it('returns 400 without plan_id', async () => {
    const res = (await POST(makeReq({}) as any)) as any;
    expect(res._status).toBe(400);
  });

  // Lot 7A-bis : le tunnel reste public, mais l'e-mail du body n'attribue rien.
  it('lets Stripe collect the email for an anonymous buyer (body email not trusted)', async () => {
    chains.membership_plans = makeChain({ single: { data: plan(), error: null } });
    chains.boxes = makeChain({ single: { data: BOX, error: null } });

    const res = (await POST(makeReq({ plan_id: 'plan-1', buyer_email: 'victim@b.com' }) as any)) as any;

    expect(res._status).toBe(200);
    const [params] = mockSessionsCreate.mock.calls[0];
    expect(params.customer_email).toBeUndefined();
    expect(params.metadata.user_id).toBeUndefined();
    expect(params.metadata.submitted_email).toBe('victim@b.com');
  });

  it('forces the session identity when the buyer is signed in', async () => {
    mockGetServerUser.mockResolvedValue({ id: 'user-7', email: 'owner@b.com' });
    chains.membership_plans = makeChain({ single: { data: plan(), error: null } });
    chains.boxes = makeChain({ single: { data: BOX, error: null } });

    const res = (await POST(makeReq({ plan_id: 'plan-1', buyer_email: 'victim@b.com' }) as any)) as any;

    expect(res._status).toBe(200);
    const [params] = mockSessionsCreate.mock.calls[0];
    expect(params.customer_email).toBe('owner@b.com');
    expect(params.metadata.user_id).toBe('user-7');
    expect(params.subscription_data.metadata.user_id).toBe('user-7');
  });

  it('offers card + SEPA debit on a euro subscription', async () => {
    chains.membership_plans = makeChain({ single: { data: plan(), error: null } });
    chains.boxes = makeChain({ single: { data: BOX, error: null } });

    const res = (await POST(makeReq({ plan_id: 'plan-1', buyer_email: 'a@b.com' }) as any)) as any;

    expect(res._status).toBe(200);
    expect(mockSessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'subscription', payment_method_types: ['card', 'sepa_debit'] }),
      { stripeAccount: 'acct_1' },
    );
  });

  it('keeps card only when the plan is not priced in euros', async () => {
    chains.membership_plans = makeChain({ single: { data: plan({ currency: 'chf' }), error: null } });
    chains.boxes = makeChain({ single: { data: BOX, error: null } });

    await POST(makeReq({ plan_id: 'plan-1', buyer_email: 'a@b.com' }) as any);

    expect(mockSessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ payment_method_types: ['card'] }),
      { stripeAccount: 'acct_1' },
    );
  });

  it('keeps card only on a one-off Drop-in (SEPA settles too slowly)', async () => {
    chains.membership_plans = makeChain({
      single: { data: plan({ plan_type: 'drop_in', credits: 1, validity_days: 14 }), error: null },
    });
    chains.boxes = makeChain({ single: { data: BOX, error: null } });

    await POST(makeReq({ plan_id: 'plan-1', buyer_email: 'a@b.com' }) as any);

    expect(mockSessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'payment', payment_method_types: ['card'] }),
      { stripeAccount: 'acct_1' },
    );
  });

  // ── Lot 4 : Checkout ouvert depuis une invitation nominative ──────────
  //
  // Le navigateur n'a pas de session (le compte a été créé côté serveur au
  // lot 2) : l'identité et la formule doivent venir du jeton, pas du body.

  it('prend la formule et l’identité dans l’invitation, pas dans le body', async () => {
    mockRpc.mockResolvedValue({
      data: { ok: true, id: 'inv-1', box_id: 'box-1', plan_id: 'plan-1', email: 'invite@b.com', status: 'accepted' },
      error: null,
    });
    chains.profiles = makeChain({ single: { data: { id: 'user-42' }, error: null } });
    chains.membership_plans = makeChain({ single: { data: plan(), error: null } });
    chains.boxes = makeChain({ single: { data: BOX, error: null } });

    const res = (await POST(makeReq({
      invitation_token: 'jeton-brut', plan_id: 'plan-CHER', buyer_email: 'attaquant@b.com',
    }) as any)) as any;

    expect(res._status).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith('resolve_box_invitation_for_checkout', { p_token: 'jeton-brut' });
    expect(chains.membership_plans.eq).toHaveBeenCalledWith('id', 'plan-1');

    const [params] = mockSessionsCreate.mock.calls[0];
    expect(params.customer_email).toBe('invite@b.com');
    expect(params.metadata.user_id).toBe('user-42');
    expect(params.metadata.invitation_id).toBe('inv-1');
    expect(params.subscription_data.metadata.invitation_id).toBe('inv-1');
  });

  // Comptoir P1, PR 5b : la page d'une invitation n'est payable que 31 min
  // (Stripe impose 30 au moins) ; un achat ordinaire garde sa durée.
  describe('durée de la page', () => {
    const NOW = new Date('2026-10-15T10:00:00Z');
    const nowS = NOW.getTime() / 1000;
    beforeEach(() => { jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] }); });
    afterEach(() => { jest.useRealTimers(); });

    it('invitation : expires_at à maintenant + 31 min', async () => {
      mockRpc.mockResolvedValue({
        data: { ok: true, id: 'inv-1', box_id: 'box-1', plan_id: 'plan-1', email: 'invite@b.com', status: 'accepted' },
        error: null,
      });
      chains.profiles = makeChain({ single: { data: { id: 'user-42' }, error: null } });
      chains.membership_plans = makeChain({ single: { data: plan(), error: null } });
      chains.boxes = makeChain({ single: { data: BOX, error: null } });

      const res = (await POST(makeReq({ invitation_token: 'jeton-brut' }) as any)) as any;

      expect(res._status).toBe(200);
      expect(mockSessionsCreate.mock.calls[0][0].expires_at).toBe(nowS + 31 * 60);
    });

    it('achat ordinaire : durée inchangée (24 h ici)', async () => {
      chains.membership_plans = makeChain({ single: { data: plan(), error: null } });
      chains.boxes = makeChain({ single: { data: BOX, error: null } });

      await POST(makeReq({ plan_id: 'plan-1' }) as any);

      expect(mockSessionsCreate.mock.calls[0][0].expires_at).toBe(nowS + 24 * 3600);
    });
  });

  it('refuse un jeton d’invitation révoqué, expiré ou inconnu', async () => {
    mockRpc.mockResolvedValue({ data: { ok: false, reason: 'REVOKED' }, error: null });

    const res = (await POST(makeReq({ invitation_token: 'jeton-mort' }) as any)) as any;

    expect(res._status).toBe(409);
    expect(mockSessionsCreate).not.toHaveBeenCalled();
  });

  it('n’attache aucune invitation à un achat ordinaire', async () => {
    chains.membership_plans = makeChain({ single: { data: plan(), error: null } });
    chains.boxes = makeChain({ single: { data: BOX, error: null } });

    await POST(makeReq({ plan_id: 'plan-1' }) as any);

    const [params] = mockSessionsCreate.mock.calls[0];
    expect(params.metadata.invitation_id).toBeUndefined();
    expect(mockRpc).not.toHaveBeenCalledWith('resolve_box_invitation_for_checkout', expect.anything());
  });

  it('returns 409 when the box has no Stripe account', async () => {
    chains.membership_plans = makeChain({ single: { data: plan(), error: null } });
    chains.boxes = makeChain({ single: { data: { ...BOX, stripe_account_id: null }, error: null } });

    const res = (await POST(makeReq({ plan_id: 'plan-1', buyer_email: 'a@b.com' }) as any)) as any;

    expect(res._status).toBe(409);
    expect(mockSessionsCreate).not.toHaveBeenCalled();
  });
});

// #482, lot 5 PR 4 : box pleine → aucune session de paiement.
describe('place dans la box (plan)', () => {
  const REFUS = { code: 'PLAN_LIMITE', contexte: 'athlete', plan: 'coach', limite: 30, usage: 30 };
  const pleine = () => mockRpc.mockImplementation(async (fn: string) => (fn === 'get_box_plan_serveur'
    ? { data: { plan: 'coach', refus_athlete: REFUS }, error: null }
    : { data: null, error: null }));
  beforeEach(() => {
    chains.membership_plans = makeChain({ single: { data: plan(), error: null } });
    chains.boxes = makeChain({ single: { data: BOX, error: null } });
  });

  it('box pleine : 409, message sans le mot « plan », aucune session ni prix créés', async () => {
    pleine();
    const res = (await POST(makeReq({ plan_id: 'plan-1' }) as any)) as any;
    expect(res._status).toBe(409);
    expect(res._data).toEqual({ error: 'Cette box n’accepte plus de nouveaux membres pour le moment.', reason: 'BOX_PLEINE' });
    expect(mockRpc).toHaveBeenCalledWith('get_box_plan_serveur', { p_box_id: 'box-1' });
    expect(mockSessionsCreate).not.toHaveBeenCalled();
    expect(mockPricesCreate).not.toHaveBeenCalled();
    expect(mockProductsCreate).not.toHaveBeenCalled();
  });

  it('box pleine, Drop-in : même refus', async () => {
    pleine();
    chains.membership_plans = makeChain({ single: { data: plan({ plan_type: 'drop_in', credits: 1 }), error: null } });
    const res = (await POST(makeReq({ plan_id: 'plan-1' }) as any)) as any;
    expect(res._status).toBe(409);
    expect(mockSessionsCreate).not.toHaveBeenCalled();
  });

  it('box pleine mais acheteur déjà actif dans la box : la session est créée', async () => {
    pleine();
    mockGetServerUser.mockResolvedValue({ id: 'user-7', email: 'a@b.com' });
    chains.box_members = makeChain({ single: { data: { status: 'active', stripe_subscription_id: null, subscription_status: null, cash_access_until: null }, error: null } });
    const res = (await POST(makeReq({ plan_id: 'plan-1' }) as any)) as any;
    expect(res._status).toBe(200);
    expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
  });

  it('box avec de la place : la session est créée', async () => {
    const res = (await POST(makeReq({ plan_id: 'plan-1' }) as any)) as any;
    expect(res._status).toBe(200);
    expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
  });

  it('contrôle impossible : 500, aucune session', async () => {
    mockRpc.mockResolvedValue({ data: null, error: { code: 'XX000', message: 'panne' } });
    const res = (await POST(makeReq({ plan_id: 'plan-1' }) as any)) as any;
    expect(res._status).toBe(500);
    expect(res._data.error).not.toContain('panne');
    expect(mockSessionsCreate).not.toHaveBeenCalled();
  });
});
