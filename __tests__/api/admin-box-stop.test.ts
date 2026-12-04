// Route /admin « arrêter l'abonnement AthleX d'une box » (#501). Ce que ces
// tests tiennent : super_admin SEUL sur les trois appels, rien n'est lu ni
// écrit pour un rôle refusé, la saisie validée, et une panne sans détail.

const makeChain = (result: any) => {
  const c: any = {};
  for (const m of ['select', 'eq']) c[m] = jest.fn(() => c);
  c.single = jest.fn().mockResolvedValue(result);
  return c;
};

jest.mock('@/lib/supabase/server', () => ({ createServiceClient: jest.fn(), getServerUser: jest.fn(), createClient: jest.fn() }));
jest.mock('@/lib/stripeSubscription', () => ({ getPlatformStripe: jest.fn(() => ({ stripe: true })) }));
jest.mock('@/lib/membership/server', () => ({ logStripeError: jest.fn() }));
jest.mock('@/lib/boxStop', () => ({ arreterAbonnement: jest.fn(), annulerArret: jest.fn(), readBoxStop: jest.fn() }));

import { GET, POST } from '../../app/api/admin/boxes/[id]/stop/route';
import { getServerUser, createServiceClient } from '@/lib/supabase/server';
import { getPlatformStripe } from '@/lib/stripeSubscription';
import { logStripeError } from '@/lib/membership/server';
import { arreterAbonnement, annulerArret, readBoxStop } from '@/lib/boxStop';

const mockUser = getServerUser as jest.Mock;
const mockService = createServiceClient as jest.Mock;
const arreter = arreterAbonnement as jest.Mock;
const annuler = annulerArret as jest.Mock;
const lire = readBoxStop as jest.Mock;

const BOX = 'box-1';
const params = { params: Promise.resolve({ id: BOX }) };
const req = (body: any): any => ({ json: jest.fn().mockResolvedValue(body) });
let service: { from: jest.Mock };
let profil: any;

function role(r: string | null) {
  mockUser.mockResolvedValue(r === null ? null : { id: 'u-1' });
  profil = makeChain({ data: r ? { role: r } : null });
  service = { from: jest.fn(() => profil) };
  mockService.mockReturnValue(service);
}

const coeurs = () => [arreter, annuler, lire];

beforeEach(() => { jest.clearAllMocks(); for (const c of coeurs()) c.mockReset(); });

describe('super_admin seul', () => {
  describe.each([
    ['un visiteur anonyme', null],
    ['un simple admin', 'admin'],
    ['un gérant', 'box_owner'],
    ['un coach (profil member)', 'member'],
    ['un athlète', 'athlete'],
  ])('%s', (_qui, r) => {
    it.each([
      ['GET', () => GET(req(null), params)],
      ['POST arreter', () => POST(req({ action: 'arreter', mode: 'now', prevenir: true }), params)],
      ['POST annuler', () => POST(req({ action: 'annuler', prevenir: true }), params)],
    ])('%s → 403, rien n’est lu ni écrit, Stripe n’est pas ouvert', async (_a, appel) => {
      role(r);
      const res: any = await appel();
      expect(res._status).toBe(403);
      expect(res._data).toEqual({ error: 'Réservé aux super administrateurs.' });
      for (const c of coeurs()) expect(c).not.toHaveBeenCalled();
      expect(getPlatformStripe).not.toHaveBeenCalled();
    });
  });

  it('le rôle est relu en base à chaque appel, sur le compte connecté', async () => {
    role('super_admin');
    arreter.mockResolvedValue({ ok: true, mode: 'now', effective_at: 'x', email: 'envoye' });
    await POST(req({ action: 'arreter', mode: 'now', prevenir: true }), params);
    expect(service.from).toHaveBeenCalledWith('profiles');
    expect(profil.eq).toHaveBeenCalledWith('id', 'u-1');
  });
});

describe('super_admin', () => {
  beforeEach(() => role('super_admin'));

  it('GET : l’état du cœur ; box inconnue → 404', async () => {
    lire.mockResolvedValueOnce({ abonnement: 'stripe' }).mockResolvedValueOnce(null);
    const ok: any = await GET(req(null), params);
    expect(lire).toHaveBeenCalledWith({ supabase: service, stripe: { stripe: true } }, BOX);
    expect(ok._data).toEqual({ abonnement: 'stripe' });
    expect(((await GET(req(null), params)) as any)._status).toBe(404);
  });

  it.each([['period_end', true], ['now', false]] as const)('arreter %s, prevenir %s : mode, auteur et case vont au cœur', async (mode, prevenir) => {
    arreter.mockResolvedValue({ ok: true, mode, effective_at: '2027-01-01T00:00:00.000Z', email: prevenir ? 'envoye' : 'non_demande', adherents: { traites: 3, echecs: 1 } });
    const res: any = await POST(req({ action: 'arreter', mode, prevenir }), params);
    expect(arreter).toHaveBeenCalledWith({ supabase: service, stripe: { stripe: true } }, BOX, mode, 'u-1', prevenir);
    expect(res._status).toBe(200);
    expect(res._data).toEqual({ mode, effective_at: '2027-01-01T00:00:00.000Z', email: prevenir ? 'envoye' : 'non_demande', adherents: { traites: 3, echecs: 1 } });
  });

  it.each([true, false])('annuler, prevenir %s', async (prevenir) => {
    annuler.mockResolvedValue({ ok: true, mode: 'annulation', effective_at: null, email: 'non_demande' });
    await POST(req({ action: 'annuler', prevenir }), params);
    expect(annuler).toHaveBeenCalledWith({ supabase: service, stripe: { stripe: true } }, BOX, 'u-1', prevenir);
  });

  it.each([
    [{ action: 'arreter', mode: 'now' }],
    [{ action: 'arreter', mode: 'now', prevenir: 'oui' }],
    [{ action: 'arreter', mode: 'demain', prevenir: true }],
    [{ action: 'arreter', prevenir: true }],
    [{ action: 'supprimer', prevenir: true }],
    [{ prevenir: true }],
    [null],
  ])('saisie invalide %j → 400, rien n’est fait', async (body) => {
    const res: any = await POST(req(body), params);
    expect(res._status).toBe(400);
    expect(arreter).not.toHaveBeenCalled();
    expect(annuler).not.toHaveBeenCalled();
  });

  it('refus du cœur : son statut, son code et son message', async () => {
    arreter.mockResolvedValue({ ok: false, status: 409, code: 'BOX_OFFERTE', message: 'm' });
    const res: any = await POST(req({ action: 'arreter', mode: 'now', prevenir: true }), params);
    expect(res._status).toBe(409);
    expect(res._data).toEqual({ error: 'm', code: 'BOX_OFFERTE' });
  });

  it('panne : 500 sans détail, journalisée sans donnée personnelle', async () => {
    arreter.mockRejectedValue(new Error('secret interne'));
    const res: any = await POST(req({ action: 'arreter', mode: 'now', prevenir: true }), params);
    expect(res._status).toBe(500);
    expect(JSON.stringify(res._data)).not.toContain('secret');
    expect(logStripeError).toHaveBeenCalledWith('admin-box-stop', 'ecriture', expect.any(Error));
  });
});
