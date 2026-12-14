// Route /admin « offrir une box » (#482). Ce que ces tests tiennent :
// super_admin SEUL, les deux actions, et que rien n'est lu ni écrit pour un
// rôle refusé.

const makeChain = (result: any) => {
  const c: any = {};
  for (const m of ['select', 'eq']) c[m] = jest.fn(() => c);
  c.single = jest.fn().mockResolvedValue(result);
  return c;
};

jest.mock('@/lib/supabase/server', () => ({ createServiceClient: jest.fn(), getServerUser: jest.fn(), createClient: jest.fn() }));
jest.mock('@/lib/stripeSubscription', () => ({ getPlatformStripe: jest.fn(() => ({ stripe: true })) }));
jest.mock('@/lib/membership/server', () => ({ logStripeError: jest.fn() }));
jest.mock('@/lib/boxOffer', () => ({ changeBoxOffer: jest.fn() }));

import { POST } from '../../app/api/admin/boxes/[id]/offer/route';
import { getServerUser, createServiceClient } from '@/lib/supabase/server';
import { getPlatformStripe } from '@/lib/stripeSubscription';
import { logStripeError } from '@/lib/membership/server';
import { changeBoxOffer } from '@/lib/boxOffer';

const mockUser = getServerUser as jest.Mock;
const mockService = createServiceClient as jest.Mock;
const coeur = changeBoxOffer as jest.Mock;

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

beforeEach(() => { jest.clearAllMocks(); coeur.mockReset(); });

describe('super_admin seul', () => {
  describe.each([
    ['un visiteur anonyme', null],
    ['un simple admin', 'admin'],
    ['un gérant', 'box_owner'],
    ['un coach (profil member)', 'member'],
    ['un athlète', 'athlete'],
  ])('%s', (_qui, r) => {
    it.each(['offrir', 'ne_plus_offrir'])('POST %s → 403, rien n’est lu ni écrit, Stripe n’est pas ouvert', async (action) => {
      role(r);
      const res: any = await POST(req({ action }), params);
      expect(res._status).toBe(403);
      expect(res._data).toEqual({ error: 'Réservé aux super administrateurs.' });
      expect(coeur).not.toHaveBeenCalled();
      expect(getPlatformStripe).not.toHaveBeenCalled();
    });
  });

  it('le rôle est relu en base à chaque appel, sur le compte connecté', async () => {
    role('super_admin');
    coeur.mockResolvedValue({ ok: true, offerte: true, plan: 'box', trial_ends_at: null, remise_retiree: false });
    await POST(req({ action: 'offrir' }), params);
    expect(service.from).toHaveBeenCalledWith('profiles');
    expect(profil.eq).toHaveBeenCalledWith('id', 'u-1');
  });
});

describe('super_admin', () => {
  beforeEach(() => role('super_admin'));

  it.each(['offrir', 'ne_plus_offrir'])('%s : l’action et l’auteur vont au cœur, sa réponse est rendue', async (action) => {
    const ok = { ok: true, offerte: action === 'offrir', plan: 'coach', trial_ends_at: action === 'offrir' ? null : '2026-12-17T10:00:00.000Z', remise_retiree: false };
    coeur.mockResolvedValue(ok);
    const res: any = await POST(req({ action }), params);
    expect(coeur).toHaveBeenCalledWith({ supabase: service, stripe: { stripe: true } }, BOX, action, 'u-1');
    expect(res._status).toBe(200);
    expect(res._data).toEqual({ offerte: ok.offerte, plan: 'coach', trial_ends_at: ok.trial_ends_at, remise_retiree: false });
  });

  it.each([undefined, 'reoffrir', '', null, { body: null }])('action inconnue %j → 400, rien n’est fait', async (action) => {
    const res: any = await POST(req(action && typeof action === 'object' ? null : { action }), params);
    expect(res._status).toBe(400);
    expect(coeur).not.toHaveBeenCalled();
  });

  it('refus du cœur : son statut, son code et son message', async () => {
    coeur.mockResolvedValue({ ok: false, status: 409, code: 'ABONNEMENT_EN_COURS', message: 'm' });
    const res: any = await POST(req({ action: 'offrir' }), params);
    expect(res._status).toBe(409);
    expect(res._data).toEqual({ error: 'm', code: 'ABONNEMENT_EN_COURS' });
  });

  // #513 : le vrai cœur, sur une base où la box existe ou non, et n'a pas de ligne d'abonnement.
  describe.each(['offrir', 'ne_plus_offrir'])('box sans ligne d’abonnement (%s)', (action) => {
    let stripe: any;
    function baseSansLigne(boxExiste: boolean) {
      coeur.mockImplementation(jest.requireActual('@/lib/boxOffer').changeBoxOffer);
      stripe = { subscriptions: { retrieve: jest.fn() }, checkout: { sessions: { list: jest.fn(), expire: jest.fn(), retrieve: jest.fn() } } };
      (getPlatformStripe as jest.Mock).mockReturnValue(stripe);
      const lecture = (data: any) => {
        const c: any = {};
        for (const m of ['select', 'eq', 'order', 'limit', 'is', 'update']) c[m] = jest.fn(() => c);
        c.maybeSingle = jest.fn().mockResolvedValue({ data, error: null });
        c.then = (ok: any, ko: any) => Promise.resolve({ data: data ? [data] : [], error: null }).then(ok, ko);
        return c;
      };
      service.from.mockImplementation((table: string) => {
        if (table === 'profiles') return profil;
        if (table === 'boxes') return lecture(boxExiste ? { id: BOX, owner_id: 'o-1', archived_at: null, archive_scheduled_at: null } : null);
        if (table === 'box_subscriptions') return lecture(null);
        throw new Error(`table inattendue : ${table}`);
      });
    }
    const stripeJamaisAppele = () => {
      expect(stripe.subscriptions.retrieve).not.toHaveBeenCalled();
      expect(stripe.checkout.sessions.list).not.toHaveBeenCalled();
      expect(stripe.checkout.sessions.expire).not.toHaveBeenCalled();
    };

    it('box absente de boxes → 404 BOX_INTROUVABLE', async () => {
      baseSansLigne(false);
      const res: any = await POST(req({ action }), params);
      expect(res._status).toBe(404);
      expect(res._data).toEqual({ error: 'Box introuvable.', code: 'BOX_INTROUVABLE' });
      stripeJamaisAppele();
    });

    it('box présente, sans ligne → 409 ABONNEMENT_ABSENT, Stripe jamais appelé', async () => {
      baseSansLigne(true);
      const res: any = await POST(req({ action }), params);
      expect(res._status).toBe(409);
      expect(res._data).toEqual({
        error: 'Cette box n’a pas de ligne d’abonnement AthleX. Contacte le support technique.',
        code: 'ABONNEMENT_ABSENT',
      });
      stripeJamaisAppele();
    });
  });

  it('panne : 500 sans détail, journalisée sans donnée personnelle', async () => {
    coeur.mockRejectedValue(new Error('secret interne'));
    const res: any = await POST(req({ action: 'offrir' }), params);
    expect(res._status).toBe(500);
    expect(JSON.stringify(res._data)).not.toContain('secret');
    expect(logStripeError).toHaveBeenCalledWith('admin-box-offer', 'ecriture', expect.any(Error));
  });
});
