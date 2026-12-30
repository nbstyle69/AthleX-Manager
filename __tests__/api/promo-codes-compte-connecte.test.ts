// #541 — chaque appel Stripe des codes promo vise le compte connecté. Ici le
// VRAI SDK Stripe tourne, seul le réseau est simulé : un mock du SDK accepte
// `{ stripeAccount }` à n'importe quelle place, alors que le SDK 22 est
// positionnel et enverrait la requête à la plateforme (constat du 30/12/2026).

process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';

interface Requete { methode: string; chemin: string; compte: string | null }
const mockRequetes: Requete[] = [];
/** Coupons présents sur le compte connecté `acct_1`, et nulle part ailleurs. */
const mockCoupons = new Set<string>();
let mockPromoEnPanne = false;

jest.mock('stripe', () => {
  const Vrai = jest.requireActual('stripe');
  const reponse = (status: number, body: any) => ({
    status, ok: status < 300, headers: new Headers({ 'request-id': 'req_1' }), json: async () => body, text: async () => JSON.stringify(body),
  });
  const reseau = async (url: any, init: any) => {
    const h = new Headers(init.headers);
    const chemin = new URL(String(url)).pathname;
    const compte = h.get('Stripe-Account');
    mockRequetes.push({ methode: init.method, chemin, compte });
    if (init.method === 'DELETE') {
      const id = chemin.split('/').pop()!;
      if (compte === 'acct_1' && mockCoupons.delete(id)) return reponse(200, { id, deleted: true });
      return reponse(404, { error: { type: 'invalid_request_error', code: 'resource_missing', message: `No such coupon: '${id}'` } });
    }
    if (chemin === '/v1/coupons') { mockCoupons.add('co_9'); return reponse(200, { id: 'co_9' }); }
    if (mockPromoEnPanne) return reponse(400, { error: { type: 'invalid_request_error', code: 'parameter_invalid', message: 'x' } });
    return reponse(200, { id: 'promo_9' });
  };
  return {
    __esModule: true,
    default: function (cle: string, cfg: any) {
      const S = Vrai.default ?? Vrai;
      return new S(cle, { ...cfg, maxNetworkRetries: 0, telemetry: false, httpClient: S.createFetchHttpClient(reseau) });
    },
  };
});
jest.mock('@/lib/supabase/server', () => ({ getServerUser: jest.fn(), createServiceClient: jest.fn() }));
jest.mock('@/lib/isBoxOwnerAdmin', () => ({ isBoxOwnerAdmin: jest.fn() }));

import { PATCH, DELETE } from '../../app/api/promo-codes/[id]/route';
import { POST } from '../../app/api/promo-codes/route';
import { getServerUser, createServiceClient } from '@/lib/supabase/server';
import { isBoxOwnerAdmin } from '@/lib/isBoxOwnerAdmin';

const LIGNE = { id: 'pc-9', box_id: 'box-1', code: 'BIENVENUE', is_active: true, stripe_coupon_id: 'co_9', stripe_promotion_code_id: 'promo_9' };
const ecritures: string[] = [];

beforeEach(() => {
  mockRequetes.length = 0; mockCoupons.clear(); mockPromoEnPanne = false; ecritures.length = 0;
  (getServerUser as jest.Mock).mockResolvedValue({ id: 'owner-1' });
  (isBoxOwnerAdmin as jest.Mock).mockResolvedValue(true);
  (createServiceClient as jest.Mock).mockReturnValue({
    from: (t: string) => {
      const c: any = {};
      let doublon = false;
      ['select', 'eq'].forEach(m => (c[m] = () => c));
      c.ilike = () => { doublon = true; return c; };
      ['insert', 'update', 'delete'].forEach(m => (c[m] = () => { ecritures.push(m); return c; }));
      const data = t === 'boxes' ? { stripe_account_id: 'acct_1', stripe_onboarding_complete: true } : LIGNE;
      c.single = async () => ({ data, error: null });
      c.maybeSingle = async () => ({ data: doublon ? null : data, error: null });
      c.then = (r: any, j: any) => Promise.resolve({ data: null, error: null }).then(r, j);
      return c;
    },
  });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const params = { params: Promise.resolve({ id: 'pc-9' }) };
const creer = () => POST({ json: async () => ({ box_id: 'box-1', code: 'bienvenue', discount_type: 'percent', percent_off: 20 }) } as any);

it('suppression : le coupon disparaît du compte connecté, aucun appel à la plateforme', async () => {
  mockCoupons.add('co_9');
  const res: any = await DELETE({} as any, params);
  expect(res._data).toEqual({ ok: true });
  expect(mockRequetes).toEqual([{ methode: 'DELETE', chemin: '/v1/coupons/co_9', compte: 'acct_1' }]);
  expect(mockCoupons.has('co_9')).toBe(false);
  expect(ecritures).toEqual(['delete']);
});

it('suppression rejouée : le 404 du compte connecté vaut succès', async () => {
  const res: any = await DELETE({} as any, params);
  expect(res._data).toEqual({ ok: true });
  expect(mockRequetes).toEqual([{ methode: 'DELETE', chemin: '/v1/coupons/co_9', compte: 'acct_1' }]);
  expect(ecritures).toEqual(['delete']);
});

it('création : coupon et promotion code sur le compte connecté', async () => {
  const res: any = await creer();
  expect(res._status).toBe(200);
  expect(mockRequetes).toEqual([
    { methode: 'POST', chemin: '/v1/coupons', compte: 'acct_1' },
    { methode: 'POST', chemin: '/v1/promotion_codes', compte: 'acct_1' },
  ]);
});

it('création en échec : la compensation supprime le coupon du compte connecté', async () => {
  mockPromoEnPanne = true;
  const res: any = await creer();
  expect(res._status).toBe(502);
  expect(res._data.error).toMatch(/Rien n’a été créé/);
  expect(mockRequetes[2]).toEqual({ methode: 'DELETE', chemin: '/v1/coupons/co_9', compte: 'acct_1' });
  expect(mockCoupons.size).toBe(0);
});

it.each([true, false])('is_active = %s : le promotion code du compte connecté', async (is_active) => {
  const res: any = await PATCH({ json: async () => ({ is_active }) } as any, params);
  expect(res._data).toEqual({ ok: true, is_active });
  expect(mockRequetes).toEqual([{ methode: 'POST', chemin: '/v1/promotion_codes/promo_9', compte: 'acct_1' }]);
});
