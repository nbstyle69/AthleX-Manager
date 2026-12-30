// #541 — codes promo : tout écart entre Stripe et la base reste du côté sûr
// (code inutilisable). Création et réactivation : la base d'abord ;
// désactivation : Stripe d'abord. Stripe et Supabase simulés ; un journal
// commun garde l'ordre exact des écritures.

process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';

const journal: string[] = [];
const mockPromoUpdate = jest.fn();
const mockPromoCreate = jest.fn();
const mockCouponCreate = jest.fn();
const mockCouponDel = jest.fn();

jest.mock('stripe', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    promotionCodes: {
      update: (...a: any[]) => { journal.push(`stripe.promotionCodes.update:${a[1].active}`); return mockPromoUpdate(...a); },
      create: (...a: any[]) => { journal.push('stripe.promotionCodes.create'); return mockPromoCreate(...a); },
    },
    coupons: {
      create: (...a: any[]) => { journal.push('stripe.coupons.create'); return mockCouponCreate(...a); },
      del: (...a: any[]) => { journal.push('stripe.coupons.del'); return mockCouponDel(...a); },
    },
  })),
}));

jest.mock('@/lib/supabase/server', () => ({
  getServerUser: jest.fn(),
  createServiceClient: jest.fn(),
}));
jest.mock('@/lib/isBoxOwnerAdmin', () => ({ isBoxOwnerAdmin: jest.fn() }));

import { PATCH } from '../../app/api/promo-codes/[id]/route';
import { POST } from '../../app/api/promo-codes/route';
import { getServerUser, createServiceClient } from '@/lib/supabase/server';
import { isBoxOwnerAdmin } from '@/lib/isBoxOwnerAdmin';

const REFUS_PLAN = {
  code: '23514',
  message: 'PLAN_LIMITE: les codes promo sont réservés au plan Box.',
  details: JSON.stringify({ code: 'PLAN_LIMITE', contexte: 'code_promo', valeur: null, plan: 'coach', plan_requis: 'box', limite: null, usage: null }),
  hint: 'box',
};
const MESSAGE_PLAN = 'Les codes promo sont réservés au plan Box. Passe au plan Box depuis Réglages.';
const ECHEC_STRIPE = Object.assign(new Error('Stripe indisponible.'), { code: 'api_error', type: 'StripeAPIError' });

/**
 * Table `membership_promo_codes` simulée : chaque écriture passe au journal et
 * prend la réponse suivante de sa file (`{ data: null, error: null }` sinon).
 */
function promoTable(row: any) {
  const answers: Record<string, any[]> = { update: [], insert: [], delete: [] };
  const writes: { op: string; values?: any }[] = [];
  const table = () => {
    let op = 'select';
    let values: any;
    const settle = () => {
      if (op === 'select') return { data: row, error: null };
      return answers[op].shift() ?? { data: op === 'insert' ? row : null, error: null };
    };
    const c: any = {};
    ['eq', 'ilike', 'order'].forEach(m => (c[m] = jest.fn(() => c)));
    c.select = jest.fn(() => c);
    for (const w of ['insert', 'update', 'delete']) {
      c[w] = jest.fn((v?: any) => {
        op = w; values = v;
        journal.push(w === 'update' ? `base.update:${JSON.stringify(v)}` : `base.${w}`);
        writes.push({ op: w, values: v });
        return c;
      });
    }
    let result: any;
    const once = () => (result ??= settle());
    c.maybeSingle = jest.fn(async () => (op === 'select' ? { data: row, error: null } : once()));
    c.single = jest.fn(async () => once());
    c.then = (r: any, j: any) => Promise.resolve(once()).then(r, j);
    return c;
  };
  return { table, answers, writes };
}

let promo: ReturnType<typeof promoTable>;
let existing: any;
const boxes = () => {
  const c: any = {};
  c.select = jest.fn(() => c);
  c.eq = jest.fn(() => c);
  c.single = jest.fn(async () => ({ data: { stripe_account_id: 'acct_1', stripe_onboarding_complete: true }, error: null }));
  return c;
};

function setup(row: any) {
  promo = promoTable(row);
  existing = null;
  (createServiceClient as jest.Mock).mockReturnValue({
    from: (t: string) => {
      if (t === 'boxes') return boxes();
      const c = promo.table();
      // Refus précoce d'un doublon (POST) : maybeSingle sur ilike.
      const ilike = c.ilike;
      c.ilike = jest.fn((...a: any[]) => { ilike(...a); c.maybeSingle = jest.fn(async () => ({ data: existing, error: null })); return c; });
      return c;
    },
  });
}

let errSpy: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  journal.length = 0;
  (getServerUser as jest.Mock).mockResolvedValue({ id: 'owner-1' });
  (isBoxOwnerAdmin as jest.Mock).mockResolvedValue(true);
  mockPromoUpdate.mockResolvedValue({ id: 'promo_1' });
  mockCouponCreate.mockResolvedValue({ id: 'co_1' });
  mockPromoCreate.mockResolvedValue({ id: 'promo_1' });
  mockCouponDel.mockResolvedValue({ deleted: true });
  errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => errSpy.mockRestore());

/** Aucune donnée personnelle ni message brut dans le journal serveur. */
function journalSansDonneePersonnelle() {
  const texte = JSON.stringify(errSpy.mock.calls);
  expect(texte).not.toMatch(/@|owner-1|Stripe indisponible|BIENVENUE/);
}

/* ─────────────────────────────── PATCH ─────────────────────────────── */

const ROW = { id: 'pc-1', box_id: 'box-1', is_active: false, stripe_coupon_id: 'co_1', stripe_promotion_code_id: 'promo_1' };
const patch = (is_active: boolean) =>
  PATCH({ json: jest.fn().mockResolvedValue({ is_active }) } as any, { params: Promise.resolve({ id: 'pc-1' }) });

describe('PATCH — réactivation', () => {
  it('nominal : la base puis Stripe, réponse ok', async () => {
    setup(ROW);
    const res: any = await patch(true);
    expect(res._status).toBe(200);
    expect(res._data).toEqual({ ok: true, is_active: true });
    expect(journal).toEqual(['base.update:{"is_active":true}', 'stripe.promotionCodes.update:true']);
    expect(mockPromoUpdate.mock.calls).toEqual([['promo_1', { active: true }, { stripeAccount: 'acct_1' }]]);
  });

  it('refus du plan par la base : aucun appel Stripe, message en clair, 409 PLAN_LIMITE', async () => {
    setup(ROW);
    promo.answers.update.push({ data: null, error: REFUS_PLAN });
    const res: any = await patch(true);
    expect(res._status).toBe(409);
    expect(res._data).toEqual({ error: MESSAGE_PLAN, code: 'PLAN_LIMITE' });
    expect(journal).toEqual(['base.update:{"is_active":true}']);
    expect(mockPromoUpdate).not.toHaveBeenCalled();
  });

  it('autre erreur de la base : aucun appel Stripe, 500 sans le texte de la base', async () => {
    setup(ROW);
    promo.answers.update.push({ data: null, error: { code: '08006', message: 'connexion perdue' } });
    const res: any = await patch(true);
    expect(res._status).toBe(500);
    expect(res._data.error).toBe('Le code n’a pas pu être modifié. Rien n’a changé.');
    expect(mockPromoUpdate).not.toHaveBeenCalled();
  });

  it('échec Stripe : la base reprend son état d’avant, 502, journal sans donnée personnelle', async () => {
    setup(ROW);
    mockPromoUpdate.mockRejectedValue(ECHEC_STRIPE);
    const res: any = await patch(true);
    expect(res._status).toBe(502);
    expect(res._data.ok).toBeUndefined();
    expect(res._data.error).toBe('Stripe n’a pas pu activer le code. Rien n’a changé, réessaie dans un instant.');
    expect(journal).toEqual([
      'base.update:{"is_active":true}', 'stripe.promotionCodes.update:true', 'base.update:{"is_active":false}',
    ]);
    expect(errSpy).toHaveBeenCalledWith('promo-codes PATCH : échec Stripe à la réactivation', expect.objectContaining({
      promo_id: 'pc-1', stripe_code: 'api_error', base_restauree: true,
    }));
    journalSansDonneePersonnelle();
  });

  it('échec Stripe puis retour refusé : 502 qui le dit, jamais ok', async () => {
    setup(ROW);
    mockPromoUpdate.mockRejectedValue(ECHEC_STRIPE);
    promo.answers.update.push({ data: null, error: null }, { data: null, error: REFUS_PLAN });
    const res: any = await patch(true);
    expect(res._status).toBe(502);
    expect(res._data.error).toMatch(/son état n’a pas pu être rétabli/);
    expect(errSpy).toHaveBeenCalledWith('promo-codes PATCH : échec Stripe à la réactivation', expect.objectContaining({ base_restauree: false }));
  });
});

describe('PATCH — désactivation', () => {
  const ACTIF = { ...ROW, is_active: true };

  it('nominal : Stripe puis la base, réponse ok', async () => {
    setup(ACTIF);
    const res: any = await patch(false);
    expect(res._status).toBe(200);
    expect(res._data).toEqual({ ok: true, is_active: false });
    expect(journal).toEqual(['stripe.promotionCodes.update:false', 'base.update:{"is_active":false}']);
    expect(mockPromoUpdate.mock.calls).toEqual([['promo_1', { active: false }, { stripeAccount: 'acct_1' }]]);
  });

  it('échec Stripe : aucune écriture en base, 502, journal sans donnée personnelle', async () => {
    setup(ACTIF);
    mockPromoUpdate.mockRejectedValue(ECHEC_STRIPE);
    const res: any = await patch(false);
    expect(res._status).toBe(502);
    expect(res._data).toEqual({ error: 'Stripe n’a pas pu désactiver le code. Rien n’a changé, réessaie dans un instant.' });
    expect(journal).toEqual(['stripe.promotionCodes.update:false']);
    expect(promo.writes).toEqual([]);
    expect(errSpy).toHaveBeenCalledWith('promo-codes PATCH : échec Stripe à la désactivation', {
      promo_id: 'pc-1', stripe_code: 'api_error', stripe_type: 'StripeAPIError',
    });
    journalSansDonneePersonnelle();
  });

  it('échec de la base après Stripe : erreur qui le dit, le code reste inactif chez Stripe', async () => {
    setup(ACTIF);
    promo.answers.update.push({ data: null, error: { code: '08006', message: 'connexion perdue owner-1' } });
    const res: any = await patch(false);
    expect(res._status).toBe(500);
    expect(res._data).toEqual({ error: 'Le code est désactivé chez Stripe, l’écran n’a pas pu être mis à jour : recharge.' });
    // Un seul appel Stripe, à inactif : jamais réactivé derrière.
    expect(journal).toEqual(['stripe.promotionCodes.update:false', 'base.update:{"is_active":false}']);
    expect(errSpy).toHaveBeenCalledWith('promo-codes PATCH : écriture refusée', {
      promo_id: 'pc-1', code: '08006', stripe_inactif: true,
    });
    journalSansDonneePersonnelle();
  });

  it('échec de la base sans promotion code Stripe : « rien n’a changé », sans parler de Stripe', async () => {
    setup({ ...ACTIF, stripe_promotion_code_id: null });
    promo.answers.update.push({ data: null, error: { code: '08006', message: 'x' } });
    const res: any = await patch(false);
    expect(res._status).toBe(500);
    expect(res._data.error).toBe('Le code n’a pas pu être modifié. Rien n’a changé.');
  });

  it('code sans promotion code Stripe : la base seule', async () => {
    setup({ ...ACTIF, stripe_promotion_code_id: null });
    const res: any = await patch(false);
    expect(res._data).toEqual({ ok: true, is_active: false });
    expect(mockPromoUpdate).not.toHaveBeenCalled();
  });
});

/* ──────────────────────────────── POST ─────────────────────────────── */

const INSERTED = { id: 'pc-9', box_id: 'box-1', code: 'BIENVENUE', is_active: true, stripe_coupon_id: null, stripe_promotion_code_id: null };
const post = () => POST({
  json: jest.fn().mockResolvedValue({ box_id: 'box-1', code: 'bienvenue', discount_type: 'percent', percent_off: 20 }),
} as any);

describe('POST — création', () => {
  it('nominal : la ligne d’abord, puis coupon et promotion code (clés tirées de la ligne), puis la liaison', async () => {
    setup(INSERTED);
    promo.answers.update.push({ data: { ...INSERTED, stripe_coupon_id: 'co_1', stripe_promotion_code_id: 'promo_1' }, error: null });
    const res: any = await post();
    expect(res._status).toBe(200);
    expect(res._data.code).toMatchObject({ id: 'pc-9', stripe_coupon_id: 'co_1', stripe_promotion_code_id: 'promo_1' });
    expect(journal).toEqual([
      'base.insert', 'stripe.coupons.create', 'stripe.promotionCodes.create',
      'base.update:{"stripe_coupon_id":"co_1","stripe_promotion_code_id":"promo_1"}',
    ]);
    expect(promo.writes[0].values).toMatchObject({ code: 'BIENVENUE', is_active: true });
    expect(promo.writes[0].values).not.toHaveProperty('stripe_coupon_id');
    expect(mockCouponCreate.mock.calls).toEqual([[
      { name: 'BIENVENUE', duration: 'once', percent_off: 20 },
      { stripeAccount: 'acct_1', idempotencyKey: 'promo-coupon-pc-9' },
    ]]);
    expect(mockPromoCreate.mock.calls).toEqual([[
      { coupon: 'co_1', code: 'BIENVENUE', active: true },
      { stripeAccount: 'acct_1', idempotencyKey: 'promo-code-pc-9' },
    ]]);
  });

  it('refus du plan par la base : aucun appel Stripe, message en clair', async () => {
    setup(INSERTED);
    promo.answers.insert.push({ data: null, error: REFUS_PLAN });
    const res: any = await post();
    expect(res._status).toBe(409);
    expect(res._data).toEqual({ error: MESSAGE_PLAN, code: 'PLAN_LIMITE' });
    expect(journal).toEqual(['base.insert']);
    expect(mockCouponCreate).not.toHaveBeenCalled();
  });

  it('doublon (index unique) : 409 en clair, aucun appel Stripe', async () => {
    setup(INSERTED);
    promo.answers.insert.push({ data: null, error: { code: '23505', message: 'duplicate key' } });
    const res: any = await post();
    expect(res._status).toBe(409);
    expect(res._data.error).toBe('Ce code existe déjà pour ta box.');
    expect(mockCouponCreate).not.toHaveBeenCalled();
  });

  it('échec du coupon : la ligne est retirée, 502, journal sans donnée personnelle', async () => {
    setup(INSERTED);
    mockCouponCreate.mockRejectedValue(ECHEC_STRIPE);
    const res: any = await post();
    expect(res._status).toBe(502);
    expect(res._data.error).toBe('Le code n’a pas pu être créé chez Stripe. Rien n’a été créé, réessaie dans un instant.');
    expect(journal).toEqual(['base.insert', 'stripe.coupons.create', 'base.delete']);
    journalSansDonneePersonnelle();
  });

  it('échec du promotion code : coupon supprimé, ligne retirée, 502', async () => {
    setup(INSERTED);
    mockPromoCreate.mockRejectedValue(ECHEC_STRIPE);
    const res: any = await post();
    expect(res._status).toBe(502);
    expect(journal).toEqual(['base.insert', 'stripe.coupons.create', 'stripe.promotionCodes.create', 'stripe.coupons.del', 'base.delete']);
    expect(mockCouponDel.mock.calls).toEqual([['co_1', {}, { stripeAccount: 'acct_1' }]]);
    expect(errSpy).toHaveBeenCalledWith('promo-codes POST : échec après l’écriture en base', expect.objectContaining({
      promo_id: 'pc-9', etape: 'promotion_code', coupon_retire: true, ligne_retiree: true,
    }));
  });

  it('liaison refusée en base : coupon supprimé, ligne retirée, 502', async () => {
    setup(INSERTED);
    promo.answers.update.push({ data: null, error: { code: '08006', message: 'x' } });
    const res: any = await post();
    expect(res._status).toBe(502);
    expect(journal.slice(-2)).toEqual(['stripe.coupons.del', 'base.delete']);
  });

  it('coupon impossible à supprimer : 502 qui le dit, jamais un code renvoyé', async () => {
    setup(INSERTED);
    mockPromoCreate.mockRejectedValue(ECHEC_STRIPE);
    mockCouponDel.mockRejectedValue(ECHEC_STRIPE);
    const res: any = await post();
    expect(res._status).toBe(502);
    expect(res._data.code).toBeUndefined();
    expect(res._data.error).toMatch(/l’état d’avant n’a pas pu être rétabli/);
  });
});

/* ─────────────────────────────── Écran ─────────────────────────────── */

describe('écran des codes promo — message affiché', () => {
  // Jest tourne en environnement node : la source est lue, comme pour les
  // autres boîtes d'information (confirmDialogAlerts).
  const src = require('fs').readFileSync(
    require('path').join(process.cwd(), 'components/plans/PromoCodesSection.tsx'), 'utf8',
  ).replace(/\r\n/g, '\n');
  const toggle = src.slice(src.indexOf('async function handleTogglePromo'), src.indexOf('function askDeletePromo'));

  it('un refus du PATCH (plan ou Stripe) ouvre la boîte d’information avec le message du serveur', () => {
    expect(toggle).toMatch(/if \(!res\.ok\) \{\s*const data = await res\.json\(\)\.catch\(\(\) => \(\{\}\)\);\s*inform\(\{ kind: 'error', title: ERROR_TITLE, body: data\.error \?\? `Erreur \$\{res\.status\}` \}\);/);
  });

  it('un refus de la création s’affiche dans le formulaire, tel que le serveur le rend', () => {
    expect(src).toMatch(/if \(!res\.ok\) \{\s*setPromoError\(data\.error \?\? 'Impossible de créer le code\.'\);/);
  });
});
