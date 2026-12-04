// Route POST /api/me/stop-my-subscriptions (nbstyle69/athlex-app#673, PR 3) : authentification
// (Bearer de l'app ou cookie du site), corps, codes de réponse, et branchement réel sur Supabase
// (clé serveur) et Stripe (compte connecté) — logique réelle, Stripe et Supabase simulés.

process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
process.env.RESEND_API_KEY = 're_dummy';

const mockRetrieve = jest.fn();
const mockUpdate = jest.fn();
const mockCancel = jest.fn();
const mockSchedRetrieve = jest.fn();
const mockSchedRelease = jest.fn();

jest.mock('stripe', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    subscriptions: { retrieve: mockRetrieve, update: mockUpdate, cancel: mockCancel },
    subscriptionSchedules: { retrieve: mockSchedRetrieve, release: mockSchedRelease },
  })),
}));

jest.mock('@/lib/supabase/server', () => ({
  getServerUser: jest.fn(),
  userFromAccessToken: jest.fn(),
  createServiceClient: jest.fn(),
}));

import { POST } from '../../app/api/me/stop-my-subscriptions/route';
import { createServiceClient, getServerUser, userFromAccessToken } from '@/lib/supabase/server';

const U = '11111111-1111-4111-8111-111111111111';
const AUTRE = '22222222-2222-4222-8222-222222222222';
const B1 = 'b1b1b1b1-0000-4000-8000-000000000001';
const B2 = 'b2b2b2b2-0000-4000-8000-000000000002';
const FIN = 1798790400;

type Op = { table: string; op: string; payload?: any; filtres: Array<[string, ...any[]]> };
let ops: Op[];
let db: {
  adhesions: any[];
  boxes: Record<string, any>;
  journal: any[];
  conflit?: boolean;
};

/** Faux client Supabase : enregistre chaque opération, répond selon la table. */
function fauxClient() {
  const from = (table: string) => {
    const o: Op = { table, op: 'select', filtres: [] };
    ops.push(o);
    const resultat = (): any => {
      const f = (k: string) => o.filtres.find((x) => x[1] === k)?.[2];
      if (table === 'box_members') {
        return { data: db.adhesions.filter((a) => a.member_id === f('member_id') && (!f('box_id') || a.box_id === f('box_id'))), error: null };
      }
      if (table === 'boxes') return { data: db.boxes[f('id')] ?? null, error: null };
      if (table === 'profiles') return { data: f('id') === U ? { email: 'camille@exemple.fr', username: 'cam', full_name: 'Camille Dupont' } : null, error: null };
      if (table === 'box_member_subscription_actions') {
        if (o.op === 'insert') {
          if (db.conflit) return { data: null, error: { code: '23505', message: 'duplicate key' } };
          const l = { id: `l${db.journal.length + 1}`, applied_at: null, email_claimed_at: null, notified_at: null, ...o.payload };
          db.journal.push(l);
          return { data: l, error: null };
        }
        if (o.op === 'update') {
          const l = db.journal.find((x) => x.id === f('id'));
          if (!l) return { data: [], error: null };
          const col = Object.keys(o.payload)[0];
          if (l[col]) return { data: [], error: null };
          if (col === 'email_claimed_at' && !l.applied_at) return { data: [], error: null };
          l[col] = o.payload[col];
          return { data: [{ id: l.id }], error: null };
        }
        return { data: db.journal.find((x) => x.stripe_subscription_id === f('stripe_subscription_id')) ?? null, error: null };
      }
      return { data: null, error: null };
    };
    const c: any = {};
    for (const m of ['select', 'eq', 'is', 'not', 'order']) {
      c[m] = jest.fn((...args: any[]) => { if (m !== 'select') o.filtres.push([m, ...args]); return c; });
    }
    c.insert = jest.fn((p: any) => { o.op = 'insert'; o.payload = p; return c; });
    c.update = jest.fn((p: any) => { o.op = 'update'; o.payload = p; return c; });
    c.delete = jest.fn(() => { o.op = 'delete'; return c; });
    c.upsert = jest.fn((p: any) => { o.op = 'upsert'; o.payload = p; return c; });
    c.single = jest.fn(async () => resultat());
    c.maybeSingle = jest.fn(async () => resultat());
    c.then = (r: any, j: any) => Promise.resolve(resultat()).then(r, j);
    return c;
  };
  return { from: jest.fn(from) };
}

function req(body: any, auth: string | null = 'Bearer bon'): any {
  return {
    headers: { get: (k: string) => (k.toLowerCase() === 'authorization' ? auth : null) },
    json: jest.fn().mockResolvedValue(body),
  };
}

const subStripe = (o: any = {}) => ({
  id: 'sub_1', status: 'active', cancel_at_period_end: false, cancel_at: null, trial_end: null,
  schedule: null, items: { data: [{ current_period_end: FIN }] }, ...o,
});

let fetchSpy: jest.SpyInstance;
let erreurs: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  ops = [];
  db = {
    adhesions: [{ id: 'bm-1', box_id: B1, member_id: U, stripe_subscription_id: 'sub_1', stripe_schedule_id: null }],
    boxes: {
      [B1]: { name: 'CrossFit Lyon', stripe_account_id: 'acct_1', contact_email: 'contact@lyon.fr' },
      [B2]: { name: 'Box Deux', stripe_account_id: 'acct_2', contact_email: null },
    },
    journal: [],
  };
  (createServiceClient as jest.Mock).mockReturnValue(fauxClient());
  (userFromAccessToken as jest.Mock).mockImplementation(async (t: string) => (t === 'bon' ? { id: U } : null));
  (getServerUser as jest.Mock).mockResolvedValue(null);
  let arrete = false;
  mockRetrieve.mockImplementation(async () => subStripe({ cancel_at_period_end: arrete }));
  mockUpdate.mockImplementation(async () => { arrete = true; return subStripe({ cancel_at_period_end: true }); });
  fetchSpy = jest.spyOn(global, 'fetch' as any).mockResolvedValue({ ok: true, text: async () => '' } as any);
  erreurs = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => { fetchSpy.mockRestore(); erreurs.mockRestore(); });

const ecritures = () => ops.filter((o) => o.op !== 'select');

describe('authentification et corps', () => {
  it('401 sans en-tête ni cookie', async () => {
    const res: any = await POST(req({ reason: 'leave_box', box_id: B1 }, null));
    expect(res._status).toBe(401);
    expect(mockRetrieve).not.toHaveBeenCalled();
  });

  it('401 avec un Bearer invalide, même si un cookie valide existe (l’en-tête fait seul foi)', async () => {
    (getServerUser as jest.Mock).mockResolvedValue({ id: U });
    const res: any = await POST(req({ reason: 'leave_box', box_id: B1 }, 'Bearer mauvais'));
    expect(res._status).toBe(401);
    expect(ecritures()).toEqual([]);
  });

  it('cookie du site (sans en-tête) accepté', async () => {
    (getServerUser as jest.Mock).mockResolvedValue({ id: U });
    const res: any = await POST(req({ reason: 'leave_box', box_id: B1 }, null));
    expect(res._status ?? 200).toBe(200);
  });

  it.each<[object, string]>([
    [{}, 'raison absente'],
    [{ reason: 'quit' }, 'raison inconnue'],
    [{ reason: 'leave_box' }, 'départ sans box'],
    [{ reason: 'leave_box', box_id: 'pas-un-uuid' }, 'box invalide'],
  ])('400 : %j (%s)', async (body) => {
    const res: any = await POST(req(body));
    expect(res._status).toBe(400);
    expect(mockRetrieve).not.toHaveBeenCalled();
  });

  it('404 : aucune adhésion de l’appelant dans cette box', async () => {
    const res: any = await POST(req({ reason: 'leave_box', box_id: B2 }));
    expect(res._status).toBe(404);
    expect(res._data).toEqual({ error: 'NOT_MEMBER' });
  });

  it('l’utilisateur vient du jeton, jamais du corps : un member_id dans le corps est ignoré', async () => {
    db.adhesions.push({ id: 'bm-x', box_id: B1, member_id: AUTRE, stripe_subscription_id: 'sub_x', stripe_schedule_id: null });
    const res: any = await POST(req({ reason: 'leave_box', box_id: B1, member_id: AUTRE, user_id: AUTRE }));
    expect(res._data.boxes).toHaveLength(1);
    const lecture = ops.find((o) => o.table === 'box_members')!;
    expect(lecture.filtres).toContainEqual(['eq', 'member_id', U]);
    expect(mockRetrieve).toHaveBeenCalledWith('sub_1', {}, { stripeAccount: 'acct_1' });
    expect(mockRetrieve).not.toHaveBeenCalledWith('sub_x', expect.anything(), expect.anything());
  });
});

describe('branchement réel', () => {
  it('200 : réservation (motif adherent, auteur = membre), arrêt Stripe exact, fait, e-mail réservé puis envoyé', async () => {
    const res: any = await POST(req({ reason: 'leave_box', box_id: B1 }));
    expect(res._status ?? 200).toBe(200);
    expect(res._data).toEqual({ ok: true, boxes: [{ box_id: B1, statut: 'arrete', fin: '2027-01-01T08:00:00.000Z', email: 'envoye' }] });

    const insertion = ops.find((o) => o.op === 'insert')!;
    expect(insertion.table).toBe('box_member_subscription_actions');
    expect(insertion.payload).toEqual({
      box_id: B1, box_member_id: 'bm-1', member_id: U, actor_id: U, action: 'stop', mode: 'period_end',
      refund_cents: 0, motif: 'adherent', stripe_subscription_id: 'sub_1', applied_at: null,
    });
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith(
      'sub_1',
      { cancel_at_period_end: true, metadata: { athlex_arret: 'adherent' } },
      { stripeAccount: 'acct_1', idempotencyKey: `adherent-stop:sub_1:${FIN}` },
    );
    expect(mockCancel).not.toHaveBeenCalled();
    // Écritures conditionnelles du suivi.
    const maj = ops.filter((o) => o.op === 'update');
    expect(maj.map((o) => Object.keys(o.payload)[0])).toEqual(['applied_at', 'email_claimed_at', 'notified_at']);
    expect(maj[0].filtres).toContainEqual(['is', 'applied_at', null]);
    expect(maj[1].filtres).toEqual(expect.arrayContaining([['is', 'email_claimed_at', null], ['not', 'applied_at', 'is', null]]));
    // Un seul e-mail, à l'adhérent, réponse à la box.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const envoi = JSON.parse((fetchSpy.mock.calls[0][1] as any).body);
    expect(envoi).toMatchObject({ to: 'camille@exemple.fr', reply_to: 'contact@lyon.fr' });
    expect(envoi.subject).toBe('Ton abonnement à CrossFit Lyon prendra fin le vendredi 1 janvier 2027');
  });

  it('n’écrit QUE le journal : ni box_members, ni box_manager_notifications, aucune suppression', async () => {
    db.adhesions.push({ id: 'bm-2', box_id: B2, member_id: U, stripe_subscription_id: 'sub_2', stripe_schedule_id: 'sub_sched_2' });
    mockRetrieve.mockImplementation(async (id: string) => subStripe({ id, schedule: id === 'sub_2' ? 'sub_sched_2' : null,
      cancel_at_period_end: mockUpdate.mock.calls.some((c) => c[0] === id) }));
    mockSchedRetrieve.mockResolvedValue({ status: 'active', metadata: { athlex_plan_change: '1', member_id: U } });
    mockSchedRelease.mockResolvedValue({});
    const res: any = await POST(req({ reason: 'delete_account' }));
    expect(res._status ?? 200).toBe(200);
    expect(new Set(ecritures().map((o) => o.table))).toEqual(new Set(['box_member_subscription_actions']));
    expect(ecritures().some((o) => o.op === 'delete')).toBe(false);
    // box_members n'est lu qu'une fois, pour les adhésions de l'appelant (pas de detachPlanChange).
    const lectures = ops.filter((o) => o.table === 'box_members');
    expect(lectures).toHaveLength(1);
    expect(lectures[0].filtres).toEqual([['eq', 'member_id', U]]);
    expect(mockSchedRelease).toHaveBeenCalledWith('sub_sched_2', {}, expect.objectContaining({ stripeAccount: 'acct_2' }));
    expect(mockSchedRelease.mock.invocationCallOrder[0]).toBeLessThan(mockUpdate.mock.invocationCallOrder[1]);
  });

  it('déjà en fin de période : 200 « deja_arrete », aucun appel d’arrêt, ligne née faite', async () => {
    mockRetrieve.mockResolvedValue(subStripe({ cancel_at_period_end: true }));
    const res: any = await POST(req({ reason: 'leave_box', box_id: B1 }));
    expect(res._data.boxes[0]).toMatchObject({ statut: 'deja_arrete', email: 'envoye' });
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(ops.find((o) => o.op === 'insert')!.payload.applied_at).toEqual(expect.any(String));
  });

  it('409 STOP_FAILED avec la box quand la lecture Stripe échoue ; rien au journal', async () => {
    mockRetrieve.mockRejectedValue(Object.assign(new Error("No such subscription: 'sub_1'"), { type: 'StripeInvalidRequestError' }));
    const res: any = await POST(req({ reason: 'leave_box', box_id: B1 }));
    expect(res._status).toBe(409);
    expect(res._data).toMatchObject({ code: 'STOP_FAILED', box_ids: [B1] });
    expect(db.journal).toEqual([]);
  });

  it('suppression du compte, une box en échec : 409 global, l’autre box arrêtée quand même', async () => {
    db.adhesions.push({ id: 'bm-2', box_id: B2, member_id: U, stripe_subscription_id: 'sub_2', stripe_schedule_id: null });
    mockRetrieve.mockImplementation(async (id: string) => {
      if (id === 'sub_1') throw new Error('Stripe en panne');
      return subStripe({ id, cancel_at_period_end: mockUpdate.mock.calls.length > 0 });
    });
    const res: any = await POST(req({ reason: 'delete_account' }));
    expect(res._status).toBe(409);
    expect(res._data.code).toBe('STOP_FAILED');
    expect(res._data.box_ids).toEqual([B1]);
    expect(res._data.boxes).toEqual([
      { box_id: B1, code: 'STOP_FAILED' },
      { box_id: B2, statut: 'arrete', fin: '2027-01-01T08:00:00.000Z', email: 'envoye' },
    ]);
  });

  it('conflit d’unicité (23505) : relit la ligne au lieu d’en écrire une seconde', async () => {
    db.conflit = true;
    db.journal.push({ id: 'l0', stripe_subscription_id: 'sub_1', applied_at: '2026-12-04T10:00:00Z', email_claimed_at: '2026-12-04T10:00:01Z', notified_at: '2026-12-04T10:00:02Z' });
    mockRetrieve.mockResolvedValue(subStripe({ cancel_at_period_end: true }));
    const res: any = await POST(req({ reason: 'leave_box', box_id: B1 }));
    expect(res._data.boxes[0]).toMatchObject({ statut: 'deja_arrete', email: 'deja_envoye' });
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('journaux : aucun identifiant Stripe, e-mail, nom de box ni identifiant de base', async () => {
    mockRetrieve.mockRejectedValue(Object.assign(new Error("No such subscription: 'sub_1AbCdEf234567' for camille@exemple.fr in CrossFit Lyon"),
      { type: 'StripeInvalidRequestError', code: 'resource_missing' }));
    await POST(req({ reason: 'leave_box', box_id: B1 }));
    const sortie = erreurs.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(sortie).toMatch(/adherent-stop:lecture/);
    expect(sortie).not.toMatch(/sub_1AbCdEf234567|camille@exemple\.fr|acct_1/);
    expect(sortie).not.toContain(B1);
    expect(sortie).not.toContain(U);
  });
});
