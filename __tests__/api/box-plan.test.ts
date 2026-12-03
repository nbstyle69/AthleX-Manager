// GET /api/box-plan — plan de la box pour sa page de paiement (#482, lot 5 PR 2).

jest.mock('@/lib/requireBoxOwner', () => ({ requireBoxOwner: jest.fn() }));
jest.mock('@/lib/boxEntryGuard', () => ({ refuseClosedBox: jest.fn() }));
jest.mock('@/lib/stripeSubscription', () => ({ getPlatformStripe: jest.fn(() => ({ stripe: true })) }));
jest.mock('@/lib/boxPlanChange', () => ({
  ...jest.requireActual('@/lib/boxPlanChange'),
  changeBoxPlan: jest.fn(), readBoxPlanContext: jest.fn(), cancelScheduledDescent: jest.fn(),
}));

import { GET, POST } from '../../app/api/box-plan/route';
import { POST as CANCEL } from '../../app/api/box-plan/cancel/route';
import { requireBoxOwner } from '@/lib/requireBoxOwner';
import { refuseClosedBox } from '@/lib/boxEntryGuard';
import { PLAN_CHANGE_MESSAGES, cancelScheduledDescent, changeBoxPlan, readBoxPlanContext } from '@/lib/boxPlanChange';
import { PlanPriceMissingError } from '@/lib/stripe/planPrices';

function service(row: any, error: any = null) {
  const c: any = {};
  for (const m of ['select', 'eq']) c[m] = jest.fn(() => c);
  c.maybeSingle = jest.fn().mockResolvedValue({ data: row, error });
  return { from: jest.fn(() => c), chain: c };
}
const req = (boxId: string | null, detail: string | null = null): any => ({ nextUrl: { searchParams: { get: (k: string) => (k === 'box_id' ? boxId : k === 'detail' ? detail : null) } } });
const post = (body: any): any => ({ json: async () => body });
const autoriser = (svc: any) => (requireBoxOwner as jest.Mock).mockResolvedValue({ ok: true, userId: 'owner-1', service: svc });

let journal: jest.SpyInstance;
beforeEach(() => { jest.clearAllMocks(); journal = jest.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => journal.mockRestore());

describe('GET /api/box-plan', () => {
  it.each(['coach', 'coach_plus', 'box'])('rend le plan %s lu en base, pour la box demandée', async (plan) => {
    const svc = service({ plan });
    autoriser(svc);
    const res: any = await GET(req('box-1'));
    expect(res._data).toEqual({ plan });
    expect(requireBoxOwner).toHaveBeenCalledWith('box-1');
    expect(svc.from).toHaveBeenCalledWith('box_subscriptions');
    expect(svc.chain.eq).toHaveBeenCalledWith('box_id', 'box-1');
  });

  it('box sans ligne, ou plan inconnu : box', async () => {
    autoriser(service(null));
    expect(((await GET(req('box-1'))) as any)._data).toEqual({ plan: 'box' });
    autoriser(service({ plan: 'complete' }));
    expect(((await GET(req('box-1'))) as any)._data).toEqual({ plan: 'box' });
  });

  it.each([401, 403])('refus de la garde (%i) : rien n’est lu', async (status) => {
    const svc = service({ plan: 'coach' });
    (requireBoxOwner as jest.Mock).mockResolvedValue({ ok: false, response: { _status: status } });
    const res: any = await GET(req('box-1'));
    expect(res._status).toBe(status);
    expect(svc.from).not.toHaveBeenCalled();
  });

  it('erreur de lecture : 500 au message neutre, détail au journal seulement', async () => {
    autoriser(service(null, { message: 'relation "x" does not exist' }));
    const res: any = await GET(req('box-1'));
    expect(res._status).toBe(500);
    expect(res._data.error).toBe('Lecture du plan impossible');
  });
});

describe('GET /api/box-plan?detail=1 — état pour « Changer de plan »', () => {
  const ETAT = { plan: 'box', period: 'monthly', situation: 'stripe_actif', refus: null, programmee: { plan: 'coach', at: '2027-01-01T00:00:00.000Z' } };

  it('rend l’état lu en base puis chez Stripe, pour la box demandée', async () => {
    const svc = service(null);
    autoriser(svc);
    (readBoxPlanContext as jest.Mock).mockResolvedValue({ state: ETAT });
    const res: any = await GET(req('box-1', '1'));
    expect(res._data).toEqual({ ...ETAT, refus_message: null });
    expect(readBoxPlanContext).toHaveBeenCalledWith({ supabase: svc, stripe: { stripe: true } }, 'box-1');
  });

  it.each(['IMPAYE', 'RESILIATION_PROGRAMMEE', 'ABONNEMENT_OFFERT', 'ECHEANCIER_ETRANGER'] as const)('refus %s : son message clair accompagne l’état', async (refus) => {
    autoriser(service(null));
    (readBoxPlanContext as jest.Mock).mockResolvedValue({ state: { ...ETAT, refus, programmee: null } });
    const res: any = await GET(req('box-1', '1'));
    expect(res._data.refus_message).toBe(PLAN_CHANGE_MESSAGES[refus]);
    expect(res._data.refus_message.length).toBeGreaterThan(20);
  });

  it('sans detail=1 : Stripe n’est pas lu', async () => {
    autoriser(service({ plan: 'coach' }));
    await GET(req('box-1'));
    expect(readBoxPlanContext).not.toHaveBeenCalled();
  });

  it('refus de la garde : rien n’est lu', async () => {
    (requireBoxOwner as jest.Mock).mockResolvedValue({ ok: false, response: { _status: 403 } });
    expect(((await GET(req('box-1', '1'))) as any)._status).toBe(403);
    expect(readBoxPlanContext).not.toHaveBeenCalled();
  });
});

describe('POST /api/box-plan — changer de plan', () => {
  beforeEach(() => { (refuseClosedBox as jest.Mock).mockResolvedValue(null); });

  it('gérant, plan connu, box ouverte : le changement est fait côté serveur, avec le plan visé seul', async () => {
    const svc = service(null);
    autoriser(svc);
    (changeBoxPlan as jest.Mock).mockResolvedValue({ ok: true, mode: 'immediat', plan: 'coach_plus' });
    const res: any = await POST(post({ box_id: 'box-1', plan: 'coach_plus', price: 'price_x', period: 'annual' }));
    expect(res._data).toEqual({ ok: true, mode: 'immediat', plan: 'coach_plus' });
    expect(requireBoxOwner).toHaveBeenCalledWith('box-1');
    expect(refuseClosedBox).toHaveBeenCalledWith(svc, 'box-1', 'abonnement_box');
    expect(changeBoxPlan).toHaveBeenCalledWith({ supabase: svc, stripe: { stripe: true } }, 'box-1', 'coach_plus');
  });

  it.each([401, 403])('coach, co-gérant ou anonyme (garde %i) : rien n’est fait', async (status) => {
    (requireBoxOwner as jest.Mock).mockResolvedValue({ ok: false, response: { _status: status } });
    expect(((await POST(post({ box_id: 'box-1', plan: 'coach' }))) as any)._status).toBe(status);
    expect(refuseClosedBox).not.toHaveBeenCalled();
    expect(changeBoxPlan).not.toHaveBeenCalled();
  });

  it.each([undefined, 'complete', 'multi', 'BOX', 42])('plan inconnu (%p) : 400, rien n’est fait', async (plan) => {
    autoriser(service(null));
    const res: any = await POST(post({ box_id: 'box-1', plan }));
    expect(res._status).toBe(400);
    expect(res._data.error).toBe('Plan inconnu');
    expect(changeBoxPlan).not.toHaveBeenCalled();
  });

  it('box archivée ou en archivage programmé : le refus de la garde est rendu, rien n’est fait', async () => {
    autoriser(service(null));
    (refuseClosedBox as jest.Mock).mockResolvedValue({ _status: 409, _data: { error: 'Cette box est archivée.' } });
    const res: any = await POST(post({ box_id: 'box-1', plan: 'coach' }));
    expect(res._status).toBe(409);
    expect(changeBoxPlan).not.toHaveBeenCalled();
  });

  it('descente refusée : 409 avec le code et la liste des blocages', async () => {
    autoriser(service(null));
    const refus = { code: 'PLAN_DESCENTE', plan_cible: 'coach', blocages: [{ code: 'athletes', compte: 42, limite: 30 }] };
    (changeBoxPlan as jest.Mock).mockResolvedValue({ ok: false, status: 409, code: 'PLAN_DESCENTE', message: 'clair', refus });
    const res: any = await POST(post({ box_id: 'box-1', plan: 'coach' }));
    expect(res._status).toBe(409);
    expect(res._data).toEqual({ error: 'clair', code: 'PLAN_DESCENTE', refus });
  });

  it('refus d’état (impayé) : statut et message du résultat, sans champ refus', async () => {
    autoriser(service(null));
    (changeBoxPlan as jest.Mock).mockResolvedValue({ ok: false, status: 409, code: 'IMPAYE', message: PLAN_CHANGE_MESSAGES.IMPAYE });
    const res: any = await POST(post({ box_id: 'box-1', plan: 'box' }));
    expect(res._status).toBe(409);
    expect(res._data).toEqual({ error: PLAN_CHANGE_MESSAGES.IMPAYE, code: 'IMPAYE' });
  });

  it('prix introuvable chez Stripe : 503 au message clair', async () => {
    autoriser(service(null));
    (changeBoxPlan as jest.Mock).mockRejectedValue(new PlanPriceMissingError('coach_monthly'));
    const res: any = await POST(post({ box_id: 'box-1', plan: 'coach' }));
    expect(res._status).toBe(503);
    expect(res._data.error).toMatch(/momentanément indisponible/);
  });

  it('erreur inattendue : 500 au message neutre, sans détail technique', async () => {
    autoriser(service(null));
    (changeBoxPlan as jest.Mock).mockRejectedValue(new Error('No such subscription: sub_123'));
    const res: any = await POST(post({ box_id: 'box-1', plan: 'coach' }));
    expect(res._status).toBe(500);
    expect(res._data.error).toBe('Le changement de plan a échoué. Rien n’a changé : réessaie dans un instant.');
  });
});

describe('POST /api/box-plan/cancel — annuler la descente programmée', () => {
  it('gérant : la descente est annulée', async () => {
    const svc = service(null);
    autoriser(svc);
    (cancelScheduledDescent as jest.Mock).mockResolvedValue({ ok: true, annulee: true });
    const res: any = await CANCEL(post({ box_id: 'box-1' }));
    expect(res._data).toEqual({ ok: true, annulee: true });
    expect(requireBoxOwner).toHaveBeenCalledWith('box-1');
    expect(cancelScheduledDescent).toHaveBeenCalledWith({ supabase: svc, stripe: { stripe: true } }, 'box-1');
  });

  it.each([401, 403])('garde %i : rien n’est fait', async (status) => {
    (requireBoxOwner as jest.Mock).mockResolvedValue({ ok: false, response: { _status: status } });
    expect(((await CANCEL(post({ box_id: 'box-1' }))) as any)._status).toBe(status);
    expect(cancelScheduledDescent).not.toHaveBeenCalled();
  });

  it('refus (échéancier étranger) : statut et message du résultat', async () => {
    autoriser(service(null));
    (cancelScheduledDescent as jest.Mock).mockResolvedValue({ ok: false, status: 409, code: 'ECHEANCIER_ETRANGER', message: 'clair' });
    const res: any = await CANCEL(post({ box_id: 'box-1' }));
    expect(res._status).toBe(409);
    expect(res._data).toEqual({ error: 'clair', code: 'ECHEANCIER_ETRANGER' });
  });

  it('erreur inattendue : 500 au message neutre', async () => {
    autoriser(service(null));
    (cancelScheduledDescent as jest.Mock).mockRejectedValue(new Error('boom'));
    const res: any = await CANCEL(post({ box_id: 'box-1' }));
    expect(res._status).toBe(500);
    expect(res._data.error).toBe('L’annulation a échoué : réessaie dans un instant.');
  });
});
