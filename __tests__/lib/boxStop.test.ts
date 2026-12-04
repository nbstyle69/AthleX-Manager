// Arrêter l'abonnement AthleX d'une box (nbstyle69/AthleX-Manager#501). Ce que
// ces tests tiennent : chaque refus, l'ordre réserver → Stripe → confirmer, la
// clé d'idempotence dérivée de l'arrêt, la réservation de l'e-mail avant Resend
// (refusée : rien ne part ; case décochée : ni réservation ni envoi), et le
// journal sans donnée personnelle. La fausse base reproduit les fonctions du
// journal (20270173) ; Stripe est simulé et chaque appel est noté dans l'ordre.

jest.mock('@/lib/supabase/server', () => ({ createServiceClient: jest.fn(), getServerUser: jest.fn() }));
jest.mock('@/lib/boxDiscountServer', () => ({ retirerRemise: jest.fn() }));
// Les adhérents (#501) ont leurs propres tests (boxStopMembers.test.ts) : ici, quand et avec quoi ils sont appelés.
jest.mock('@/lib/boxStopMembers', () => ({
  ...jest.requireActual('@/lib/boxStopMembers'),
  arreterAdherents: jest.fn(), reprendreAdherents: jest.fn(), adherentsAArreter: jest.fn(), adherentsAReprendre: jest.fn(), comptesParArret: jest.fn(),
}));
jest.mock('@/lib/members/stopMembership', () => ({
  ...jest.requireActual('@/lib/members/stopMembership'),
  sendMemberEmail: jest.fn(),
}));

import {
  arreterAbonnement, annulerArret, readBoxStop, stopKey, STOP_MESSAGES,
  stopPeriodEndEmail, stopNowEmail, stopCanceledEmail, apresArret, ADHERENTS_ARRETES, ADHERENTS_REPRIS, adherentsNonRepris, PAGE_DE_TA_BOX,
} from '@/lib/boxStop';
import { arreterAdherents, reprendreAdherents, adherentsAArreter, adherentsAReprendre, comptesParArret } from '@/lib/boxStopMembers';
import { retirerRemise } from '@/lib/boxDiscountServer';
import { sendMemberEmail } from '@/lib/members/stopMembership';
import { fullDate } from '@/lib/confirmDialog';

const mockRetirer = retirerRemise as jest.Mock;
const mockEnvoi = sendMemberEmail as jest.Mock;

type Row = Record<string, any>;
const BOX = 'box-1';
const SA = 'sa-1';
const FIN = 1_798_761_600; // 2027-01-01T00:00:00Z
let db: { boxes: Row[]; box_subscriptions: Row[]; profiles: Row[]; stops: Row[] };
let ordre: string[];
let n: number;
let reservation: 'normale' | 'toujours_false';
let stripe: any;
let sub: Row;
let schedule: Row | null;
let erreurs: jest.SpyInstance;

function from(table: keyof typeof db) {
  const f: ((r: Row) => boolean)[] = [];
  const run = () => ({ data: db[table].filter((r) => f.every((x) => x(r))).map((r) => ({ ...r })), error: null });
  const c: any = {
    select: () => c,
    eq: (k: string, v: unknown) => { f.push((r) => r[k] === v); return c; },
    in: (k: string, v: unknown[]) => { f.push((r) => v.includes(r[k])); return c; },
    maybeSingle: async () => ({ data: run().data[0] ?? null, error: null }),
    then: (ok: any, ko: any) => Promise.resolve(run()).then(ok, ko),
  };
  return c;
}

const superAdmin = (id: string) => db.profiles.some((p) => p.id === id && p.role === 'super_admin');
async function rpc(fn: string, a: Row) {
  ordre.push(`rpc ${fn}`);
  const S = db.stops;
  switch (fn) {
    case 'poser_arret_abonnement_box': {
      if (!superAdmin(a.p_auteur)) return { data: null, error: { message: 'ARRET_AUTEUR_REFUSE' } };
      const l = S.find((r) => r.stripe_subscription_id === a.p_stripe_subscription_id && r.mode === a.p_mode && !r.canceled_at);
      if (l) { if (!l.applied_at) Object.assign(l, { effective_at: a.p_effective_at, created_by: a.p_auteur }); return { data: { ...l }, error: null }; }
      const r = { id: `arret-${++n}`, box_id: a.p_box_id, rang: S.length + 1, stripe_subscription_id: a.p_stripe_subscription_id, mode: a.p_mode, effective_at: a.p_effective_at, created_by: a.p_auteur, created_at: '2026-12-03T10:00:00Z', applied_at: null, notified_at: null, canceled_by: null, canceled_at: null, canceled_notified_at: null };
      S.push(r); return { data: { ...r }, error: null };
    }
    case 'confirmer_arret_abonnement_box': {
      const l = S.find((r) => r.id === a.p_arret_id)!; if (!l.applied_at) l.applied_at = '2026-12-03T10:00:01Z'; return { data: { ...l }, error: null };
    }
    case 'annuler_arret_abonnement_box': {
      if (!superAdmin(a.p_auteur)) return { data: null, error: { message: 'ARRET_AUTEUR_REFUSE' } };
      const l = S.find((r) => r.box_id === a.p_box_id && r.stripe_subscription_id === a.p_stripe_subscription_id && r.mode === 'period_end' && r.applied_at && !r.canceled_at);
      if (!l) return { data: null, error: null };
      Object.assign(l, { canceled_at: '2026-12-04T10:00:00Z', canceled_by: a.p_auteur }); return { data: { ...l }, error: null };
    }
    case 'reserver_notification_arret_box': {
      const l = S.find((r) => r.id === a.p_arret_id)!;
      if (reservation === 'toujours_false') return { data: false, error: null };
      if (a.p_objet === 'arret' && l.applied_at && !l.notified_at) { l.notified_at = 'x'; return { data: true, error: null }; }
      if (a.p_objet === 'annulation' && l.canceled_at && !l.canceled_notified_at) { l.canceled_notified_at = 'x'; return { data: true, error: null }; }
      return { data: false, error: null };
    }
    case 'get_arret_abonnement_box': {
      const l = S.filter((r) => r.box_id === a.p_box_id).sort((x, y) => y.rang - x.rang);
      return { data: { programme: l.find((r) => r.mode === 'period_end' && r.applied_at && !r.canceled_at) ?? null, historique: l }, error: null };
    }
    case 'get_remise_box': return { data: { active: { percent_off: 30 } }, error: null };
    default: throw new Error(fn);
  }
}

const deps = () => ({ supabase: { from, rpc } as any, stripe });
const arreter = (mode: 'period_end' | 'now', prevenir = true, auteur = SA) => arreterAbonnement(deps(), BOX, mode, auteur, prevenir);
const annuler = (prevenir = true) => annulerArret(deps(), BOX, SA, prevenir);
const refus = (code: keyof typeof STOP_MESSAGES) => expect.objectContaining({ ok: false, code });

beforeEach(() => {
  jest.clearAllMocks();
  ordre = []; n = 0; reservation = 'normale';
  db = {
    boxes: [{ id: BOX, name: 'Box Test', slug: 'box-test', owner_id: 'owner-1', archived_at: null, archive_scheduled_at: null }],
    box_subscriptions: [{ box_id: BOX, plan: 'coach_plus', billing_source: 'stripe', stripe_subscription_id: 'sub_1' }],
    profiles: [
      { id: 'owner-1', email: 'gerant@test.invalid', full_name: 'Léa Martin', username: 'lea', role: 'box_owner' },
      { id: SA, email: 'sa@test.invalid', full_name: null, username: 'nab', role: 'super_admin' },
      { id: 'admin-1', email: 'a@test.invalid', username: 'adm', role: 'admin' },
    ],
    stops: [],
  };
  sub = { id: 'sub_1', status: 'active', cancel_at_period_end: false, cancel_at: null, current_period_end: FIN, schedule: null };
  schedule = null;
  stripe = {
    subscriptions: {
      retrieve: jest.fn(async () => { ordre.push('stripe retrieve'); return { ...sub }; }),
      update: jest.fn(async (id: string, p: Row, o: Row) => { ordre.push(`stripe update ${JSON.stringify(p)} ${o.idempotencyKey}`); Object.assign(sub, p); return { ...sub }; }),
      cancel: jest.fn(async (id: string, p: Row, o: Row) => { ordre.push(`stripe cancel ${JSON.stringify(p)} ${o.idempotencyKey}`); sub.status = 'canceled'; return { ...sub }; }),
    },
    subscriptionSchedules: {
      retrieve: jest.fn(async () => ({ ...schedule })),
      release: jest.fn(async (id: string, _p: Row, o: Row) => { ordre.push(`stripe release ${id} ${o.idempotencyKey}`); schedule!.status = 'released'; return {}; }),
    },
  };
  mockRetirer.mockReset().mockResolvedValue({ ok: false, code: 'REMISE_ABSENTE' });
  mockEnvoi.mockReset().mockImplementation(async () => { ordre.push('resend'); return true; });
  (arreterAdherents as jest.Mock).mockReset().mockResolvedValue({ traites: 0, echecs: 0 });
  (reprendreAdherents as jest.Mock).mockReset().mockResolvedValue({ traites: 0, echecs: 0 });
  (adherentsAArreter as jest.Mock).mockReset().mockResolvedValue([]);
  (adherentsAReprendre as jest.Mock).mockReset().mockResolvedValue([]);
  (comptesParArret as jest.Mock).mockReset().mockResolvedValue({});
  erreurs = jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const gestes = () => ordre.filter((o) => !o.startsWith('stripe retrieve') && !o.startsWith('rpc get_'));

describe('arrêter, fin de période', () => {
  it('ordre imposé : réserver → Stripe (clé de l’arrêt) → confirmer → réserver l’e-mail → Resend', async () => {
    const r = await arreter('period_end');
    expect(r).toEqual({ ok: true, mode: 'period_end', effective_at: new Date(FIN * 1000).toISOString(), email: 'envoye', adherents: { traites: 0, echecs: 0 } });
    expect(gestes()).toEqual([
      'rpc poser_arret_abonnement_box',
      `stripe update {"cancel_at_period_end":true} ${stopKey('arret-1', 'period_end')}`,
      'rpc confirmer_arret_abonnement_box',
      'rpc reserver_notification_arret_box',
      'resend',
    ]);
    expect(stopKey('arret-1', 'period_end')).toBe('box-stop:arret-1:period_end');
    expect(db.stops[0]).toMatchObject({ mode: 'period_end', created_by: SA, applied_at: expect.any(String), notified_at: 'x' });
    expect(mockRetirer).not.toHaveBeenCalled();
  });

  it('e-mail : au gérant, réponse vers AthleX, prénom, date de fin', async () => {
    await arreter('period_end');
    const e = mockEnvoi.mock.calls[0][0];
    expect(e).toMatchObject({ to: 'gerant@test.invalid', replyTo: 'contact@athlexapp.eu', tag: 'box-stop', footer: 'Message envoyé par AthleX.' });
    expect(e.subject).toBe(`L’abonnement AthleX de Box Test s’arrêtera le ${fullDate(new Date(FIN * 1000).toISOString())}`);
    expect(e.bodyText.startsWith('Bonjour Léa, l’abonnement AthleX de Box Test prendra fin le')).toBe(true);
  });

  it('case décochée : ni réservation ni envoi, l’arrêt est fait', async () => {
    const r = await arreter('period_end', false);
    expect(r).toMatchObject({ ok: true, email: 'non_demande' });
    expect(ordre).not.toContain('rpc reserver_notification_arret_box');
    expect(mockEnvoi).not.toHaveBeenCalled();
    expect(db.stops[0].notified_at).toBeNull();
  });

  it('réservation refusée (déjà envoyé) : rien ne part', async () => {
    reservation = 'toujours_false';
    const r = await arreter('period_end');
    expect(r).toMatchObject({ ok: true, email: 'non_parti' });
    expect(mockEnvoi).not.toHaveBeenCalled();
  });

  it('Resend refuse : l’arrêt reste fait, « non_parti », la réservation reste (pas de second envoi)', async () => {
    mockEnvoi.mockResolvedValue(false);
    expect(await arreter('period_end')).toMatchObject({ ok: true, email: 'non_parti' });
    expect(db.stops[0].notified_at).toBe('x');
  });

  it('notre descente programmée : relâchée AVANT l’arrêt, clé liée à l’arrêt', async () => {
    sub.schedule = 'sub_sched_1';
    schedule = { id: 'sub_sched_1', status: 'active', metadata: { athlex_box_plan_change: '1', box_id: BOX, plan_cible: 'coach' } };
    expect((await arreter('period_end')).ok).toBe(true);
    expect(gestes().slice(1, 3)).toEqual([
      'stripe release sub_sched_1 box-plan:relache:sub_sched_1:arret-arret-1',
      `stripe update {"cancel_at_period_end":true} box-stop:arret-1:period_end`,
    ]);
  });

  it('Stripe en panne : erreur levée, l’arrêt n’est pas confirmé, rien ne part, journal sans donnée personnelle', async () => {
    stripe.subscriptions.update.mockRejectedValue(Object.assign(new Error('carte de Léa refusée'), { code: 'resource_missing' }));
    await expect(arreter('period_end')).rejects.toThrow();
    expect(db.stops[0].applied_at).toBeNull();
    expect(ordre).not.toContain('rpc confirmer_arret_abonnement_box');
    expect(mockEnvoi).not.toHaveBeenCalled();
    const ligne = String(erreurs.mock.calls[0]?.[1] ?? '');
    expect(ligne).toContain('"code":"resource_missing"');
    expect(ligne).not.toMatch(/Léa|gerant@|test\.invalid/);
  });

  it('rejouer après une panne Stripe : la même réservation, la même clé', async () => {
    stripe.subscriptions.update.mockRejectedValueOnce(new Error('réseau'));
    await expect(arreter('period_end')).rejects.toThrow();
    expect((await arreter('period_end')).ok).toBe(true);
    const cles = stripe.subscriptions.update.mock.calls.map((c: any[]) => c[2].idempotencyKey);
    expect(cles).toEqual(['box-stop:arret-1:period_end', 'box-stop:arret-1:period_end']);
    expect(db.stops).toHaveLength(1);
  });

  it('le gérant a rouvert l’abonnement après NOTRE arrêt : l’ancienne ligne est close, une nouvelle est posée', async () => {
    await arreter('period_end', false);
    sub.cancel_at_period_end = false;
    expect((await arreter('period_end', false)).ok).toBe(true);
    expect(db.stops).toHaveLength(2);
    expect(db.stops[0].canceled_by).toBe(SA);
    expect(ordre.filter((o) => o.startsWith('stripe update')).map((o) => o.split(' ').pop())).toEqual(['box-stop:arret-1:period_end', 'box-stop:arret-2:period_end']);
  });
});

describe('arrêter, immédiat', () => {
  it('annulation sans prorata ni facture finale, clé de l’arrêt, puis remise close avec l’auteur', async () => {
    const r = await arreter('now');
    expect(r).toMatchObject({ ok: true, mode: 'now', email: 'envoye' });
    expect(gestes().slice(0, 3)).toEqual([
      'rpc poser_arret_abonnement_box',
      'stripe cancel {"prorate":false,"invoice_now":false} box-stop:arret-1:now',
      'rpc confirmer_arret_abonnement_box',
    ]);
    expect(mockRetirer).toHaveBeenCalledWith(expect.anything(), BOX, SA);
    expect(mockEnvoi.mock.calls[0][0].subject).toBe('L’abonnement AthleX de Box Test est arrêté');
  });

  it.each(['past_due', 'unpaid'])('impayé (%s) : accepté', async (status) => {
    sub.status = status;
    expect((await arreter('now', false)).ok).toBe(true);
  });

  it('après une résiliation programmée (par le gérant ou par nous) : accepté', async () => {
    sub.cancel_at_period_end = true;
    expect((await arreter('now', false)).ok).toBe(true);
  });
});

describe('refus : rien n’est réservé, Stripe n’est pas appelé', () => {
  const rienFait = () => {
    expect(db.stops).toEqual([]);
    expect(stripe.subscriptions.update).not.toHaveBeenCalled();
    expect(stripe.subscriptions.cancel).not.toHaveBeenCalled();
    expect(mockEnvoi).not.toHaveBeenCalled();
  };

  it('box inconnue → 404', async () => {
    db.boxes = [];
    expect(await arreter('now')).toEqual({ ok: false, status: 404, code: 'BOX_INTROUVABLE', message: 'Box introuvable.' });
    rienFait();
  });
  it('box offerte (billing_source manual)', async () => {
    db.box_subscriptions[0].billing_source = 'manual';
    expect(await arreter('now')).toEqual(refus('BOX_OFFERTE'));
    expect(stripe.subscriptions.retrieve).not.toHaveBeenCalled();
    rienFait();
  });
  it('sans abonnement Stripe', async () => {
    db.box_subscriptions[0].stripe_subscription_id = null;
    expect(await arreter('period_end')).toEqual(refus('SANS_ABONNEMENT'));
    rienFait();
  });
  it.each(['canceled', 'incomplete_expired'])('abonnement mort chez Stripe (%s) : pas d’abonnement vivant', async (status) => {
    sub.status = status;
    expect(await arreter('now')).toEqual(refus('SANS_ABONNEMENT'));
    rienFait();
  });
  it('box archivée', async () => {
    db.boxes[0].archived_at = '2026-11-01';
    expect(await arreter('now')).toEqual(refus('BOX_ARCHIVEE'));
    rienFait();
  });
  it('archivage programmé', async () => {
    db.boxes[0].archive_scheduled_at = '2026-11-01';
    expect(await arreter('period_end')).toEqual(refus('BOX_ARCHIVAGE_PROGRAMME'));
    rienFait();
  });
  it.each(['past_due', 'unpaid'])('impayé (%s) : fin de période refusée', async (status) => {
    sub.status = status;
    expect(await arreter('period_end')).toEqual(refus('IMPAYE_IMMEDIAT'));
    rienFait();
  });
  it('arrêt déjà en voie : fin de période refusée, avec la date', async () => {
    sub.cancel_at_period_end = true;
    const r = await arreter('period_end');
    expect(r).toEqual(refus('DEJA_PROGRAMME'));
    expect(!r.ok && r.message).toBe(`L’arrêt de cet abonnement est déjà programmé le ${fullDate(new Date(FIN * 1000).toISOString())}.`);
    rienFait();
  });
  it('échéancier qui n’est pas le nôtre : fin de période refusée, rien n’est relâché', async () => {
    sub.schedule = 'sub_sched_x';
    schedule = { id: 'sub_sched_x', status: 'active', metadata: {} };
    expect(await arreter('period_end')).toEqual(refus('ECHEANCIER_ETRANGER'));
    expect(stripe.subscriptionSchedules.release).not.toHaveBeenCalled();
    rienFait();
  });
  it('échéancier marqué pour une autre box : étranger', async () => {
    sub.schedule = 'sub_sched_x';
    schedule = { id: 'sub_sched_x', status: 'active', metadata: { athlex_box_plan_change: '1', box_id: 'box-2' } };
    expect(await arreter('period_end')).toEqual(refus('ECHEANCIER_ETRANGER'));
    rienFait();
  });
});

describe('annuler l’arrêt programmé', () => {
  beforeEach(async () => { await arreter('period_end', false); ordre = []; stripe.subscriptions.update.mockClear(); });

  it('ordre : Stripe (clé de l’arrêt) → journal → réserver l’e-mail → Resend', async () => {
    const r = await annuler();
    expect(r).toEqual({ ok: true, mode: 'annulation', effective_at: null, email: 'envoye', adherents: { traites: 0, echecs: 0 } });
    expect(gestes()).toEqual([
      'stripe update {"cancel_at_period_end":false} box-stop:arret-1:annulation',
      'rpc annuler_arret_abonnement_box',
      'rpc reserver_notification_arret_box',
      'resend',
    ]);
    expect(db.stops[0]).toMatchObject({ canceled_by: SA, canceled_notified_at: 'x' });
    expect(mockEnvoi.mock.calls[0][0].subject).toBe('L’abonnement AthleX de Box Test continue');
  });

  it('case décochée : ni réservation ni envoi', async () => {
    expect(await annuler(false)).toMatchObject({ ok: true, email: 'non_demande' });
    expect(ordre).not.toContain('rpc reserver_notification_arret_box');
    expect(mockEnvoi).not.toHaveBeenCalled();
  });

  it('déjà rouvert chez Stripe : pas d’appel Stripe, le journal est clos', async () => {
    sub.cancel_at_period_end = false;
    expect((await annuler(false)).ok).toBe(true);
    expect(stripe.subscriptions.update).not.toHaveBeenCalled();
    expect(db.stops[0].canceled_at).not.toBeNull();
  });

  it('seconde annulation : refusée, aucun e-mail de plus', async () => {
    await annuler();
    expect(await annuler()).toEqual(refus('AUCUN_ARRET'));
    expect(mockEnvoi).toHaveBeenCalledTimes(1);
  });

  it('résiliation programmée par le gérant (pas au journal) : rien à annuler', async () => {
    db.stops = [];
    sub.cancel_at_period_end = true;
    expect(await annuler()).toEqual(refus('AUCUN_ARRET'));
    expect(stripe.subscriptions.update).not.toHaveBeenCalled();
  });

  it('arrêt programmé sur un ancien abonnement : rien à annuler sur l’actuel', async () => {
    db.box_subscriptions[0].stripe_subscription_id = 'sub_2';
    sub.id = 'sub_2';
    expect(await annuler()).toEqual(refus('AUCUN_ARRET'));
    expect(stripe.subscriptions.update).not.toHaveBeenCalled();
  });

  it('un arrêt immédiat ne s’annule pas : l’abonnement est mort', async () => {
    await arreter('now', false);
    expect(await annuler()).toEqual(refus('DEJA_ARRETE'));
  });

  it('box offerte : refusée', async () => {
    db.box_subscriptions[0].billing_source = 'manual';
    expect(await annuler()).toEqual(refus('BOX_OFFERTE'));
  });
});

describe('lecture', () => {
  it('arrêt programmé par AthleX : la date de fin et le pseudo de l’auteur ; historique', async () => {
    await arreter('period_end');
    sub.cancel_at_period_end = true;
    const s = (await readBoxStop(deps(), BOX))!;
    expect(s).toMatchObject({ abonnement: 'stripe', plan: 'coach_plus', impaye: false, remise_percent: 30, archive: null });
    expect(s.programme).toEqual({ par: 'athlex', at: new Date(FIN * 1000).toISOString(), auteur: 'nab' });
    expect(s.historique).toEqual([expect.objectContaining({ mode: 'period_end', auteur: 'nab', applique: true, gerant_prevenu: true, canceled_at: null })]);
  });

  it('résiliation du gérant : « gerant », sans auteur', async () => {
    sub.cancel_at_period_end = true;
    expect((await readBoxStop(deps(), BOX))!.programme).toEqual({ par: 'gerant', at: new Date(FIN * 1000).toISOString(), auteur: null });
  });

  it('box offerte : pas de lecture Stripe', async () => {
    db.box_subscriptions[0].billing_source = 'manual';
    expect((await readBoxStop(deps(), BOX))!.abonnement).toBe('offert');
    expect(stripe.subscriptions.retrieve).not.toHaveBeenCalled();
  });

  it('box inconnue : null', async () => {
    db.boxes = [];
    expect(await readBoxStop(deps(), BOX)).toBeNull();
  });
});

describe('textes des e-mails (constat #501)', () => {
  const D = '2027-01-01T00:00:00.000Z';
  it('fin de période, immédiat, annulation : tutoiement, sans « CrossFit », le sort des membres et des données', () => {
    const tous = [stopPeriodEndEmail({ boxName: 'B', firstName: 'Léa', date: D }), stopNowEmail({ boxName: 'B', firstName: 'Léa' }), stopCanceledEmail({ boxName: 'B', firstName: 'Léa', date: D, prochain: D })];
    for (const e of tous) {
      expect(e.bodyText.startsWith('Bonjour Léa,')).toBe(true);
      expect(`${e.subject} ${e.bodyText}`).not.toMatch(/crossfit|vous /i);
    }
    expect(apresArret('fin_de_periode')).toMatch(/^Après cette date/);
    // « paiement » pour l'abonnement de la box, jamais « prélèvement ».
    for (const e of tous) expect(e.bodyText).not.toMatch(/prélèvement/);
    expect(tous[0].bodyText).toContain('Aucun paiement ne sera fait ensuite.');
    expect(tous[1].bodyText).toContain('Aucun paiement ne sera plus fait.');
    expect(tous[2].bodyText).toContain(`prochain paiement le ${fullDate(D)}`);
    // Les adhérents : les deux cas, le comptoir, AthleX ne prévient pas ; la reprise à l'annulation.
    for (const e of tous.slice(0, 2)) expect(e.bodyText).toContain(ADHERENTS_ARRETES);
    expect(ADHERENTS_ARRETES).toMatch(/à la fin de sa période en cours, sans remboursement, et tout de suite pour ceux qui sont en impayé/);
    expect(ADHERENTS_ARRETES).toContain('au comptoir ne sont pas concernés');
    expect(ADHERENTS_ARRETES).toContain('AthleX ne prévient pas tes adhérents');
    expect(tous[2].bodyText).toContain(ADHERENTS_REPRIS);
    expect(tous[2].bodyText).not.toContain('repris automatiquement');
    expect(tous[2]).not.toHaveProperty('lien');
    // Les deux formes, au mot près (N réel, vrai pluriel, aucun nom).
    expect(adherentsNonRepris(1)).toBe('1 abonnement d’adhérent n’a pas pu être repris automatiquement. Cet adhérent garde son accès jusqu’à la fin de sa période en cours ; ensuite, il pourra se réabonner depuis la page de ta box.');
    expect(adherentsNonRepris(3)).toBe('3 abonnements d’adhérents n’ont pas pu être repris automatiquement. Ces adhérents gardent leur accès jusqu’à la fin de leur période en cours ; ensuite, ils pourront se réabonner depuis la page de ta box.');
    expect(adherentsNonRepris(2)).toMatch(/^2 abonnements d’adhérents n’ont/);
    const avecLien = stopCanceledEmail({ boxName: 'B', firstName: 'Léa', date: D, prochain: D, nonRepris: 2, pageBox: 'https://athlexapp.eu/box/b' });
    expect(avecLien.bodyText).toContain(`${ADHERENTS_REPRIS} ${adherentsNonRepris(2)}`);
    expect(avecLien.lien).toEqual({ texte: PAGE_DE_TA_BOX, url: 'https://athlexapp.eu/box/b' });
    // Sans page de box : texte seul.
    const sansLien = stopCanceledEmail({ boxName: 'B', firstName: 'Léa', date: D, prochain: D, nonRepris: 1, pageBox: null });
    expect(sansLien.bodyText).toContain(adherentsNonRepris(1));
    expect(sansLien).not.toHaveProperty('lien');
    expect(ADHERENTS_REPRIS).toContain('Leur engagement et les changements de formule qui étaient programmés ne sont pas rétablis.');
    for (const e of tous) expect(e.bodyText).toContain('Une question ? Réponds à cet e-mail.');
  });
});

describe('adhérents (#501) : quand et avec quoi', () => {
  const RES = { traites: 2, echecs: 1 };
  beforeEach(() => {
    (arreterAdherents as jest.Mock).mockReset().mockImplementation(async () => { ordre.push('adherents'); return RES; });
    (reprendreAdherents as jest.Mock).mockReset().mockImplementation(async () => { ordre.push('reprise adherents'); return RES; });
    (adherentsAArreter as jest.Mock).mockReset().mockResolvedValue([]);
    (adherentsAReprendre as jest.Mock).mockReset().mockResolvedValue([]);
  });

  it.each(['period_end', 'now'] as const)('arrêt %s : adhérents arrêtés APRÈS la confirmation, avec l’arrêt de la box et l’auteur', async (mode) => {
    const r = await arreter(mode, false);
    expect(r).toMatchObject({ ok: true, adherents: RES });
    expect(gestes().indexOf('rpc confirmer_arret_abonnement_box')).toBeLessThan(gestes().indexOf('adherents'));
    expect(arreterAdherents).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: BOX }), 'arret-1', SA);
  });

  it('Stripe refuse l’arrêt de la box : aucun adhérent n’est touché', async () => {
    stripe.subscriptions.update.mockRejectedValue(new Error('x'));
    await expect(arreter('period_end')).rejects.toThrow();
    expect(arreterAdherents).not.toHaveBeenCalled();
  });

  it('refus (box offerte) : aucun adhérent n’est touché', async () => {
    db.box_subscriptions[0].billing_source = 'manual';
    await arreter('now');
    expect(arreterAdherents).not.toHaveBeenCalled();
  });

  it('second clic, même mode, arrêt en fin de période déjà fait : seuls les adhérents sont repris, sans Stripe ni e-mail', async () => {
    await arreter('period_end', true);
    sub.cancel_at_period_end = true;
    ordre = []; stripe.subscriptions.update.mockClear(); mockEnvoi.mockClear();
    const r = await arreter('period_end', true);
    expect(r).toMatchObject({ ok: true, mode: 'period_end', email: 'non_demande', adherents: RES });
    expect(stripe.subscriptions.update).not.toHaveBeenCalled();
    expect(mockEnvoi).not.toHaveBeenCalled();
    expect(arreterAdherents).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ id: BOX }), 'arret-1', SA);
    expect(db.stops).toHaveLength(1);
  });

  it('second clic après un arrêt immédiat (abonnement mort) : les adhérents sont repris', async () => {
    await arreter('now', false);
    (arreterAdherents as jest.Mock).mockClear(); stripe.subscriptions.cancel.mockClear();
    const r = await arreter('now', false);
    expect(r).toMatchObject({ ok: true, mode: 'now', adherents: RES });
    expect(stripe.subscriptions.cancel).not.toHaveBeenCalled();
    expect(arreterAdherents).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'arret-1', SA);
  });

  it('second clic, autre mode que le dernier arrêt : pas de reprise d’adhérents par ce chemin', async () => {
    await arreter('period_end', false);
    sub.cancel_at_period_end = true;
    (arreterAdherents as jest.Mock).mockClear();
    await arreter('now', false);
    // C'est un vrai arrêt immédiat (nouvelle ligne), ses adhérents suivent.
    expect(db.stops).toHaveLength(2);
    expect(arreterAdherents).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'arret-2', SA);
  });

  it('un arrêt annulé n’est jamais « le dernier arrêt » : le second clic vise l’arrêt encore en vigueur', async () => {
    // Arrêt immédiat ancien (X1, abonnement mort), puis un arrêt en fin de période annulé (X2), plus d'abonnement vivant.
    db.stops = [
      { id: 'x1', box_id: BOX, rang: 1, stripe_subscription_id: 'sub_0', mode: 'now', effective_at: 'a', created_by: SA, created_at: 'a', applied_at: 'a', notified_at: null, canceled_by: null, canceled_at: null, canceled_notified_at: null },
      { id: 'x2', box_id: BOX, rang: 2, stripe_subscription_id: 'sub_1', mode: 'period_end', effective_at: 'b', created_by: SA, created_at: 'b', applied_at: 'b', notified_at: null, canceled_by: SA, canceled_at: 'c', canceled_notified_at: null },
    ];
    sub.status = 'canceled';
    const r = await arreter('now', false);
    expect(r).toMatchObject({ ok: true, mode: 'now' });
    expect(arreterAdherents).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'x1', SA);
  });

  it('annulation : les adhérents de CET arrêt sont repris, après le journal de la box', async () => {
    await arreter('period_end', false);
    ordre = [];
    const r = await annuler(false);
    expect(r).toMatchObject({ ok: true, mode: 'annulation', adherents: RES });
    expect(gestes().indexOf('rpc annuler_arret_abonnement_box')).toBeLessThan(gestes().indexOf('reprise adherents'));
    expect(reprendreAdherents).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: BOX }), 'arret-1', SA);
  });

  it.each([
    [{ traites: 2, echecs: 0, non_repris: 1 }, 1],
    [{ traites: 2, echecs: 1, non_repris: 0 }, 1],
    [{ traites: 0, echecs: 2, non_repris: 3 }, 5],
    [{ traites: 2, echecs: 0, non_repris: 0 }, 0],
  ])('annulation, adhérents %j : N = non repris + en échec = %s, lien vers la page de la box', async (res, n) => {
    await arreter('period_end', false);
    (reprendreAdherents as jest.Mock).mockResolvedValue(res);
    mockEnvoi.mockClear();
    const r = await annuler(true);
    expect(r).toMatchObject({ ok: true, adherents: res });
    const e = mockEnvoi.mock.calls[0][0];
    if (n === 0) {
      expect(e.bodyText).not.toContain('repris automatiquement');
      expect(e.lien).toBeUndefined();
    } else {
      expect(e.bodyText).toContain(adherentsNonRepris(n));
      expect(e.lien).toEqual({ texte: 'la page de ta box', url: 'https://athlexapp.eu/box/box-test' });
    }
  });

  it('annulation, box sans slug : la phrase reste, sans lien', async () => {
    db.boxes[0].slug = null;
    await arreter('period_end', false);
    (reprendreAdherents as jest.Mock).mockResolvedValue({ traites: 0, echecs: 0, non_repris: 1 });
    mockEnvoi.mockClear();
    await annuler(true);
    expect(mockEnvoi.mock.calls[0][0].bodyText).toContain(adherentsNonRepris(1));
    expect(mockEnvoi.mock.calls[0][0].lien).toBeUndefined();
  });

  it('lecture : l’historique porte les nombres d’adhérents de chaque arrêt', async () => {
    await arreter('period_end', false);
    (comptesParArret as jest.Mock).mockResolvedValue({ 'arret-1': { arretes: 3, repris: 1 } });
    expect((await readBoxStop(deps(), BOX))!.historique[0].adherents).toEqual({ arretes: 3, repris: 1 });
  });

  it('annulation refusée : aucun adhérent repris', async () => {
    expect((await annuler()).ok).toBe(false);
    expect(reprendreAdherents).not.toHaveBeenCalled();
  });

  it('lecture : nombres à arrêter (dont impayés), restants du dernier arrêt, à reprendre', async () => {
    (adherentsAArreter as jest.Mock).mockResolvedValue([{ subscription_status: 'active' }, { subscription_status: 'past_due' }, { subscription_status: 'trialing' }]);
    (adherentsAReprendre as jest.Mock).mockResolvedValue([{}, {}]);
    expect((await readBoxStop(deps(), BOX))!.adherents).toEqual({ a_arreter: 3, impayes: 1, restants: null, a_reprendre: 0 });
    await arreter('period_end', false);
    sub.cancel_at_period_end = true;
    expect((await readBoxStop(deps(), BOX))!.adherents).toEqual({ a_arreter: 3, impayes: 1, restants: { mode: 'period_end', nombre: 3 }, a_reprendre: 2 });
  });
});
