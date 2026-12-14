// Paiement de l'abonnement AthleX d'une box (#482, lot 5 PR 2).
// Le corps ne porte que la box et la période : le plan facturé est celui de la
// box, lu en base côté serveur, jamais reçu du navigateur.

process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';

const mockPricesList = jest.fn();
const mockSessionsCreate = jest.fn();
const mockCustomersCreate = jest.fn();
const mockStripeCtor = jest.fn();
jest.mock('stripe', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation((...args: any[]) => {
    mockStripeCtor(...args);
    return {
      prices: { list: mockPricesList },
      checkout: { sessions: { create: mockSessionsCreate } },
      customers: { create: mockCustomersCreate },
    };
  }),
}));
jest.mock('@/lib/requireBoxOwner', () => ({ requireBoxOwner: jest.fn() }));
jest.mock('@/lib/boxEntryGuard', () => ({ refuseClosedBox: jest.fn().mockResolvedValue(null) }));
jest.mock('@/lib/site-url', () => ({ SITE_URL: 'https://manager.test' }));

import { POST } from '../../app/api/create-checkout/route';
import { requireBoxOwner } from '@/lib/requireBoxOwner';

/** Chaîne PostgREST minimale par table. */
function chain(row: any) {
  const c: any = {};
  for (const m of ['select', 'insert', 'update', 'eq']) c[m] = jest.fn(() => c);
  c.single = jest.fn().mockResolvedValue({ data: row, error: null });
  c.maybeSingle = jest.fn().mockResolvedValue({ data: row, error: null });
  c.then = (resolve: Function) => Promise.resolve({ data: null, error: null }).then(resolve as any);
  return c;
}

let tables: Record<string, any>;
/** Réponse de `get_remise_box` (remise de la box, #482 lot 5 PR 6). */
let remise: { data: any; error: any };
let journal: jest.SpyInstance;

/** `abonnement` : la ligne box_subscriptions de la box (null = aucune ligne). */
function setup(abonnement: any) {
  tables = {
    boxes: chain({ id: 'box-1', owner_id: 'owner-1', name: 'Box Test' }),
    profiles: chain({ email: 'gerant@test.invalid' }),
    box_subscriptions: chain(abonnement),
  };
  (requireBoxOwner as jest.Mock).mockResolvedValue({
    ok: true, userId: 'owner-1', service: { from: jest.fn((t: string) => tables[t]), rpc: jest.fn(async () => remise) },
  });
}

const req = (body: any): any => ({ json: jest.fn().mockResolvedValue(body) });
const ligne = (plan?: string) => ({ stripe_customer_id: 'cus_1', is_early_adopter: false, status: 'canceled', trial_ends_at: null, ...(plan ? { plan } : {}) });

beforeEach(() => {
  jest.clearAllMocks();
  remise = { data: { active: null, historique: [] }, error: null };
  journal = jest.spyOn(console, 'error').mockImplementation(() => {});
  mockPricesList.mockImplementation(async ({ lookup_keys }: any) => ({ data: [{ id: `price_${lookup_keys[0]}` }] }));
  mockSessionsCreate.mockResolvedValue({ url: 'https://stripe.test/session' });
  mockCustomersCreate.mockResolvedValue({ id: 'cus_neuf' });
});
afterEach(() => journal.mockRestore());

const prixFacture = () => mockSessionsCreate.mock.calls[0][0].line_items;

describe('POST /api/create-checkout — box offerte (#482)', () => {
  it('box offerte : refus 409 avec le texte validé, ni client ni session Stripe', async () => {
    setup({ ...ligne('coach'), stripe_customer_id: null, status: 'active', billing_source: 'manual' });
    const res: any = await POST(req({ box_id: 'box-1', billing: 'monthly' }));
    expect(res._status).toBe(409);
    expect(res._data).toEqual({ error: 'L’abonnement de ta box est géré par AthleX. Écris-nous pour le modifier.', code: 'BOX_OFFERTE' });
    expect(mockCustomersCreate).not.toHaveBeenCalled();
    expect(mockSessionsCreate).not.toHaveBeenCalled();
    expect(tables.box_subscriptions.update).not.toHaveBeenCalled();
    expect(tables.box_subscriptions.insert).not.toHaveBeenCalled();
  });

  it('la source de facturation est lue sur la ligne de la box', async () => {
    setup({ ...ligne('coach'), billing_source: 'stripe' });
    const res: any = await POST(req({ box_id: 'box-1', billing: 'monthly' }));
    expect(res._data).toEqual({ url: 'https://stripe.test/session' });
    expect(tables.box_subscriptions.select.mock.calls[0][0]).toContain('billing_source');
  });
});

describe('POST /api/create-checkout — remise de la box (#482 lot 5 PR 6)', () => {
  it('remise active avec son bon : appliquée à la souscription', async () => {
    setup(ligne('box'));
    remise = { data: { active: { stripe_coupon_id: 'bon_1' } }, error: null };
    await POST(req({ box_id: 'box-1', billing: 'monthly' }));
    expect(mockSessionsCreate.mock.calls[0][0].discounts).toEqual([{ coupon: 'bon_1' }]);
  });

  it.each([
    ['sans remise', { active: null }],
    ['remise seulement réservée (sans bon)', { active: { stripe_coupon_id: null } }],
  ])('%s : aucune remise envoyée à Stripe', async (_n, data) => {
    setup(ligne('box'));
    remise = { data, error: null };
    await POST(req({ box_id: 'box-1', billing: 'monthly' }));
    expect(mockSessionsCreate).toHaveBeenCalledTimes(1);
    expect('discounts' in mockSessionsCreate.mock.calls[0][0]).toBe(false);
  });

  it('lecture de la remise en panne : pas de souscription au plein tarif, erreur', async () => {
    setup(ligne('box'));
    remise = { data: null, error: { message: 'panne' } };
    const res: any = await POST(req({ box_id: 'box-1', billing: 'monthly' }));
    expect(res._status).toBe(500);
    expect(mockSessionsCreate).not.toHaveBeenCalled();
  });
});

describe('POST /api/create-checkout — le plan vient de la base', () => {
  it.each([
    ['coach', 'monthly', 'coach_monthly'],
    ['coach', 'annual', 'coach_annual'],
    ['coach_plus', 'monthly', 'coach_plus_monthly'],
    ['coach_plus', 'annual', 'coach_plus_annual'],
    ['box', 'monthly', 'box_monthly'],
    ['box', 'annual', 'box_annual'],
  ])('box en plan %s, période %s : prix de la clé %s', async (plan, billing, cle) => {
    setup(ligne(plan));
    const res: any = await POST(req({ box_id: 'box-1', billing }));
    expect(res._status ?? 200).toBe(200);
    expect(mockPricesList).toHaveBeenCalledWith({ lookup_keys: [cle], active: true, limit: 1 });
    expect(prixFacture()).toEqual([{ price: `price_${cle}`, quantity: 1 }]);
    expect(mockSessionsCreate.mock.calls[0][0].mode).toBe('subscription');
  });

  it('le plan n’est JAMAIS lu dans le corps : box en Coach+, corps qui réclame coach', async () => {
    setup(ligne('coach_plus'));
    await POST(req({ box_id: 'box-1', billing: 'monthly', plan: 'coach', price: 'price_pirate', price_id: 'price_pirate', lookup_key: 'coach_monthly' }));
    expect(mockPricesList).toHaveBeenCalledTimes(1);
    expect(mockPricesList).toHaveBeenCalledWith({ lookup_keys: ['coach_plus_monthly'], active: true, limit: 1 });
    expect(prixFacture()).toEqual([{ price: 'price_coach_plus_monthly', quantity: 1 }]);
  });

  it('box en Coach, corps qui réclame box : le prix reste celui de Coach', async () => {
    setup(ligne('coach'));
    await POST(req({ box_id: 'box-1', billing: 'annual', plan: 'box' }));
    expect(prixFacture()).toEqual([{ price: 'price_coach_annual', quantity: 1 }]);
  });

  it('box sans ligne d’abonnement : plan box, comme dans la base', async () => {
    setup(null);
    await POST(req({ box_id: 'box-1', billing: 'monthly', plan: 'coach' }));
    expect(prixFacture()).toEqual([{ price: 'price_box_monthly', quantity: 1 }]);
  });

  it('ligne sans colonne plan ou au plan inconnu : box', async () => {
    setup(ligne());
    await POST(req({ box_id: 'box-1' }));
    expect(prixFacture()).toEqual([{ price: 'price_box_monthly', quantity: 1 }]);
  });

  it('période absente : mensuel', async () => {
    setup(ligne('coach'));
    await POST(req({ box_id: 'box-1' }));
    expect(prixFacture()).toEqual([{ price: 'price_coach_monthly', quantity: 1 }]);
  });

  it('période inconnue : 400, aucun appel Stripe', async () => {
    setup(ligne('coach'));
    const res: any = await POST(req({ box_id: 'box-1', billing: 'yearly' }));
    expect(res._status).toBe(400);
    expect(mockPricesList).not.toHaveBeenCalled();
    expect(mockSessionsCreate).not.toHaveBeenCalled();
    expect(requireBoxOwner).not.toHaveBeenCalled();
  });

  it('clé de recherche sans prix chez Stripe : 503 au message clair, journalisé, aucune session, aucun repli', async () => {
    setup(ligne('coach_plus'));
    mockPricesList.mockResolvedValue({ data: [] });
    const res: any = await POST(req({ box_id: 'box-1', billing: 'annual' }));
    expect(res._status).toBe(503);
    expect(res._data.error).toMatch(/momentanément indisponible/);
    expect(res._data.error).not.toMatch(/coach_plus_annual|lookup|Stripe/);
    expect(mockPricesList).toHaveBeenCalledTimes(1);
    expect(mockSessionsCreate).not.toHaveBeenCalled();
    expect(journal.mock.calls.some((c) => String(c[1]).includes('"lookup_key":"coach_plus_annual"'))).toBe(true);
  });

  it('essai en cours : les jours restants sont repris, quel que soit le plan', async () => {
    setup({ ...ligne('coach'), status: 'trialing', trial_ends_at: new Date(Date.now() + 5 * 86_400_000 - 60_000).toISOString() });
    await POST(req({ box_id: 'box-1' }));
    expect(mockSessionsCreate.mock.calls[0][0].subscription_data).toEqual({ trial_period_days: 5 });
  });

  it('la version de l’API Stripe de cette route ne change pas (chantier à part)', async () => {
    setup(ligne('box'));
    await POST(req({ box_id: 'box-1' }));
    expect(mockStripeCtor).toHaveBeenCalledWith('sk_test_dummy', { apiVersion: '2023-10-16' });
  });

  it('la garde du gérant reste la première porte : refus → aucun appel Stripe', async () => {
    setup(ligne('box'));
    (requireBoxOwner as jest.Mock).mockResolvedValue({ ok: false, response: { _status: 403 } });
    const res: any = await POST(req({ box_id: 'box-1', billing: 'monthly' }));
    expect(res._status).toBe(403);
    expect(mockPricesList).not.toHaveBeenCalled();
    expect(mockSessionsCreate).not.toHaveBeenCalled();
  });
});
