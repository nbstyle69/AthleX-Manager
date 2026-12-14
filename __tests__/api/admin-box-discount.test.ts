// Routes /admin de la PR 6 (#482, lot 5) : remise d'une box et plan d'une box offerte.
// Ce que ces tests tiennent : super_admin SEUL, les actions, les champs fautifs,
// et que rien n'est lu ni écrit pour un rôle refusé.

const makeChain = (result: any) => {
  const c: any = {};
  for (const m of ['select', 'eq']) c[m] = jest.fn(() => c);
  c.single = jest.fn().mockResolvedValue(result);
  return c;
};

jest.mock('@/lib/supabase/server', () => ({ createServiceClient: jest.fn(), getServerUser: jest.fn(), createClient: jest.fn() }));
jest.mock('@/lib/stripeSubscription', () => ({ getPlatformStripe: jest.fn(() => ({ stripe: true })) }));
jest.mock('@/lib/membership/server', () => ({ logStripeError: jest.fn() }));
jest.mock('@/lib/boxDiscountServer', () => ({
  readBoxDiscount: jest.fn(), poserRemise: jest.fn(), reessayerRemise: jest.fn(), retirerRemise: jest.fn(),
}));
jest.mock('@/lib/boxOfferedPlan', () => ({ changeOfferedPlan: jest.fn() }));

import { GET, POST } from '../../app/api/admin/boxes/[id]/discount/route';
import { POST as POST_PLAN } from '../../app/api/admin/boxes/[id]/plan/route';
import { getServerUser, createServiceClient } from '@/lib/supabase/server';
import { getPlatformStripe } from '@/lib/stripeSubscription';
import { logStripeError } from '@/lib/membership/server';
import { readBoxDiscount, poserRemise, reessayerRemise, retirerRemise } from '@/lib/boxDiscountServer';
import { changeOfferedPlan } from '@/lib/boxOfferedPlan';

const mockUser = getServerUser as jest.Mock;
const mockService = createServiceClient as jest.Mock;
const coeur = { readBoxDiscount, poserRemise, reessayerRemise, retirerRemise, changeOfferedPlan } as unknown as Record<string, jest.Mock>;

const BOX = 'box-1';
const params = { params: Promise.resolve({ id: BOX }) };
const req = (body: any): any => ({ json: jest.fn().mockResolvedValue(body) });
const ETAT = { plan: 'box', remise: null, historique: [] };
const SERVICE = { service: true };

function role(r: string | null) {
  mockUser.mockResolvedValue(r === null ? null : { id: 'u-1' });
  mockService.mockReset();
  mockService.mockReturnValueOnce({ from: jest.fn(() => makeChain({ data: r ? { role: r } : null })) });
  mockService.mockReturnValue(SERVICE);
}

beforeEach(() => {
  jest.clearAllMocks();
  for (const f of Object.values(coeur)) f.mockReset();
});

const APPELS: [string, () => Promise<any>][] = [
  ['GET remise', () => GET(req(null), params)],
  ['POST poser', () => POST(req({ action: 'poser', percent_off: 50, duration: 'forever' }), params)],
  ['POST modifier', () => POST(req({ action: 'modifier', percent_off: 50, duration: 'forever' }), params)],
  ['POST reessayer', () => POST(req({ action: 'reessayer' }), params)],
  ['POST retirer', () => POST(req({ action: 'retirer' }), params)],
  ['POST plan offert', () => POST_PLAN(req({ plan: 'coach' }), params)],
];

describe('super_admin seul', () => {
  describe.each([
    ['un visiteur anonyme', null],
    ['un simple admin', 'admin'],
    ['un gérant', 'box_owner'],
    ['un coach (profil member)', 'member'],
    ['un athlète', 'athlete'],
  ])('%s', (_qui, r) => {
    it.each(APPELS)('%s → 403, rien n’est lu ni écrit, Stripe n’est pas ouvert', async (_nom, appel) => {
      role(r);
      const res: any = await appel();
      expect(res._status).toBe(403);
      expect(res._data).toEqual({ error: 'Réservé aux super administrateurs.' });
      for (const f of Object.values(coeur)) expect(f).not.toHaveBeenCalled();
      expect(getPlatformStripe).not.toHaveBeenCalled();
    });
  });

  it('le rôle est relu en base à chaque appel, sur le compte connecté', async () => {
    role('super_admin');
    coeur.readBoxDiscount.mockResolvedValue(ETAT);
    await GET(req(null), params);
    const chaine = mockService.mock.results[0].value.from.mock.results[0].value;
    expect(mockService.mock.results[0].value.from).toHaveBeenCalledWith('profiles');
    expect(chaine.eq).toHaveBeenCalledWith('id', 'u-1');
  });
});

describe('remise : lecture', () => {
  it('rend l’état de la box', async () => {
    role('super_admin');
    coeur.readBoxDiscount.mockResolvedValue(ETAT);
    const res: any = await GET(req(null), params);
    expect(res._data).toEqual(ETAT);
    expect(coeur.readBoxDiscount).toHaveBeenCalledWith({ supabase: SERVICE, stripe: { stripe: true } }, BOX);
  });

  it('box inconnue → 404', async () => {
    role('super_admin');
    coeur.readBoxDiscount.mockResolvedValue(null);
    expect(((await GET(req(null), params)) as any)._status).toBe(404);
  });

  it('panne → 500, journalisée, sans détail rendu', async () => {
    role('super_admin');
    coeur.readBoxDiscount.mockRejectedValue(new Error('secret interne'));
    const res: any = await GET(req(null), params);
    expect(res._status).toBe(500);
    expect(JSON.stringify(res._data)).not.toContain('secret interne');
    expect(logStripeError).toHaveBeenCalledWith('admin-box-discount', 'lecture', expect.any(Error));
  });
});

describe('remise : écriture', () => {
  it.each([['poser', false], ['modifier', true]])('%s : saisie contrôlée, auteur = le compte connecté, remplacer = %s', async (action, remplacer) => {
    role('super_admin');
    coeur.poserRemise.mockResolvedValue({ ok: true, state: ETAT });
    const res: any = await POST(req({ action, percent_off: '50', duration: 'repeating', duration_months: '6', auteur: 'un-autre' }), params);
    expect(res._data).toEqual(ETAT);
    expect(coeur.poserRemise).toHaveBeenCalledWith(
      { supabase: SERVICE, stripe: { stripe: true } }, BOX, { percent_off: 50, duration: 'repeating', duration_months: 6 }, 'u-1', remplacer);
  });

  it.each([
    [{ percent_off: 0, duration: 'once' }, 'percent_off', 'Saisis un pourcentage entier, entre 1 et 100.'],
    [{ percent_off: 101, duration: 'once' }, 'percent_off', 'Saisis un pourcentage entier, entre 1 et 100.'],
    [{ percent_off: 50, duration: 'jamais' }, 'duration', 'Choisis une durée.'],
    [{ percent_off: 50, duration: 'repeating' }, 'duration_months', 'Saisis un nombre de mois entier, entre 1 et 36.'],
  ])('%j → 400 sur le champ %s, rien n’est posé', async (saisie, field, error) => {
    for (const action of ['poser', 'modifier']) {
      role('super_admin');
      const res: any = await POST(req({ action, ...saisie }), params);
      expect(res._status).toBe(400);
      expect(res._data).toEqual({ error, code: 'REMISE_INVALIDE', field });
    }
    expect(coeur.poserRemise).not.toHaveBeenCalled();
  });

  it('reessayer et retirer appellent le cœur ; retirer porte l’auteur', async () => {
    role('super_admin');
    coeur.reessayerRemise.mockResolvedValue({ ok: true, state: ETAT });
    expect(((await POST(req({ action: 'reessayer' }), params)) as any)._data).toEqual(ETAT);
    expect(coeur.reessayerRemise).toHaveBeenCalledWith({ supabase: SERVICE, stripe: { stripe: true } }, BOX);
    role('super_admin');
    coeur.retirerRemise.mockResolvedValue({ ok: true, state: ETAT });
    await POST(req({ action: 'retirer' }), params);
    expect(coeur.retirerRemise).toHaveBeenCalledWith({ supabase: SERVICE, stripe: { stripe: true } }, BOX, 'u-1');
  });

  it('un refus du cœur garde son statut, son code et son champ', async () => {
    role('super_admin');
    coeur.poserRemise.mockResolvedValue({ ok: false, status: 502, code: 'REMISE_RESERVEE', message: 'Remise réservée, pas encore appliquée chez Stripe.' });
    const res: any = await POST(req({ action: 'poser', percent_off: 50, duration: 'once' }), params);
    expect(res._status).toBe(502);
    expect(res._data).toEqual({ error: 'Remise réservée, pas encore appliquée chez Stripe.', code: 'REMISE_RESERVEE' });
  });

  it.each([[{ action: 'supprimer' }], [{}], [null]])('action inconnue %j → 400, rien n’est appelé', async (body) => {
    role('super_admin');
    const res: any = await POST(req(body), params);
    expect(res._status).toBe(400);
    for (const f of Object.values(coeur)) expect(f).not.toHaveBeenCalled();
  });

  it('panne → 500, journalisée, sans détail rendu', async () => {
    role('super_admin');
    coeur.retirerRemise.mockRejectedValue(new Error('secret interne'));
    const res: any = await POST(req({ action: 'retirer' }), params);
    expect(res._status).toBe(500);
    expect(JSON.stringify(res._data)).not.toContain('secret interne');
    expect(logStripeError).toHaveBeenCalledWith('admin-box-discount', 'ecriture', expect.any(Error));
  });
});

describe('plan d’une box offerte', () => {
  it('écrit le plan demandé, avec le compte connecté pour auteur', async () => {
    role('super_admin');
    coeur.changeOfferedPlan.mockResolvedValue({ ok: true, plan: 'coach_plus', ancien: 'coach' });
    const res: any = await POST_PLAN(req({ plan: 'coach_plus', auteur: 'un-autre' }), params);
    expect(res._data).toEqual({ plan: 'coach_plus' });
    expect(coeur.changeOfferedPlan).toHaveBeenCalledWith(SERVICE, BOX, 'coach_plus', 'u-1');
  });

  it.each([[{ plan: 'premium' }], [{ plan: null }], [{}], [null]])('plan inconnu %j → 400, rien n’est écrit', async (body) => {
    role('super_admin');
    const res: any = await POST_PLAN(req(body), params);
    expect(res._status).toBe(400);
    expect(coeur.changeOfferedPlan).not.toHaveBeenCalled();
  });

  it('descente refusée : statut, code et blocages rendus à l’écran', async () => {
    role('super_admin');
    const refus = { code: 'PLAN_DESCENTE', plan_cible: 'coach', blocages: [{ code: 'formules', compte: 1 }] };
    coeur.changeOfferedPlan.mockResolvedValue({ ok: false, status: 409, code: 'PLAN_DESCENTE', message: 'refus', refus });
    const res: any = await POST_PLAN(req({ plan: 'coach' }), params);
    expect(res._status).toBe(409);
    expect(res._data).toEqual({ error: 'refus', code: 'PLAN_DESCENTE', refus });
  });

  it('panne → 500, sans détail rendu ni journalisé', async () => {
    role('super_admin');
    const journal = jest.spyOn(console, 'error').mockImplementation(() => {});
    coeur.changeOfferedPlan.mockRejectedValue(Object.assign(new Error('secret interne'), { code: '23514' }));
    const res: any = await POST_PLAN(req({ plan: 'coach' }), params);
    expect(res._status).toBe(500);
    expect(JSON.stringify(res._data) + JSON.stringify(journal.mock.calls)).not.toContain('secret interne');
    expect(journal).toHaveBeenCalledWith('admin-box-plan error', JSON.stringify({ code: '23514' }));
    journal.mockRestore();
  });
});
