// Adhérents d'une box dont l'abonnement AthleX s'arrête (#501, règle de Nab du
// 04/12/2026). Ce que ces tests tiennent : seuls les abonnements en ligne
// vivants sont arrêtés (comptoir non touché), fin de période sauf impayé ;
// aucun e-mail ni notification aux adhérents ; clé d'idempotence dérivée de
// l'arrêt de la box et de l'abonnement ; un échec isolé, compté, repris par un
// second passage sans doublon ; à l'annulation, seuls les abonnements arrêtés
// par CET arrêt reprennent, jamais un arrêt de l'adhérent ou du gérant. La
// fausse base applique vraiment les filtres et l'index d'unicité du journal.

jest.mock('@/lib/stripe/stopSubscription', () => ({ ...jest.requireActual('@/lib/stripe/stopSubscription'), stopSubscription: jest.fn() }));
jest.mock('@/lib/members/stopMembership', () => ({ sendMemberEmail: jest.fn(), stopBoxMember: jest.fn() }));

import fs from 'fs';
import path from 'path';
import { adherentKey, adherentsAReprendre, arreterAdherents, reprendreAdherents } from '@/lib/boxStopMembers';
import { stopSubscription } from '@/lib/stripe/stopSubscription';
import { sendMemberEmail, stopBoxMember } from '@/lib/members/stopMembership';

const mockStop = stopSubscription as jest.Mock;
type Row = Record<string, any>;
const BOX = { id: 'box-1', stripe_account_id: 'acct_test' };
const X = 'arret-x';
const SA = 'sa-1';
let db: { box_members: Row[]; box_member_subscription_actions: Row[]; membership_cancellation_requests: Row[] };
let panne: Record<string, boolean>;
let horloge: number;
let erreurs: jest.SpyInstance;
let fetchSpy: jest.SpyInstance;
let stripe: any;

function from(table: keyof typeof db) {
  const f: ((r: Row) => boolean)[] = [];
  let patch: Row | null = null;
  const c: any = {
    select: () => c,
    update: (p: Row) => { patch = p; return c; },
    eq: (k: string, v: unknown) => { f.push((r) => r[k] === v); return c; },
    in: (k: string, v: unknown[]) => { f.push((r) => v.includes(r[k])); return c; },
    not: (k: string, op: string, v: unknown) => { if (op === 'is' && v === null) f.push((r) => r[k] !== null && r[k] !== undefined); return c; },
    maybeSingle: async () => ({ data: db[table].filter((r) => f.every((x) => x(r))).map((r) => ({ ...r }))[0] ?? null, error: null }),
    insert: async (r: Row) => {
      if (panne[`${table}.insert`]) return { error: { code: 'XX000', message: 'panne' } };
      const dup = db.box_member_subscription_actions.some((l) => l.stripe_subscription_id === r.stripe_subscription_id
        && l.action === r.action && (l.box_stop_id ?? null) === (r.box_stop_id ?? null));
      if (dup) return { error: { code: '23505', message: 'duplicate key value violates unique constraint "box_member_subscription_actions_stripe_unique"' } };
      db.box_member_subscription_actions.push({ ...r, created_at: new Date(horloge++).toISOString() });
      return { error: null };
    },
    then: (ok: any, ko: any) => {
      const lignes = db[table].filter((r) => f.every((x) => x(r)));
      if (patch) {
        if (panne[`${table}.update`]) return Promise.resolve({ error: { message: 'panne' } }).then(ok, ko);
        for (const l of lignes) Object.assign(l, patch);
      }
      return Promise.resolve({ data: lignes.map((r) => ({ ...r })), error: null }).then(ok, ko);
    },
  };
  return c;
}
const supabase: any = { from };

const adhesion = (id: string, plus: Row = {}) => ({
  id, box_id: 'box-1', member_id: `m-${id}`, status: 'active', stripe_subscription_id: `sub_${id}`,
  subscription_status: 'active', subscription_cancel_at_period_end: false, commitment_end_date: '2027-06-01', plan_id: 'p', ...plus,
});

beforeEach(() => {
  jest.clearAllMocks();
  panne = {}; horloge = Date.parse('2026-12-04T10:00:00Z');
  db = {
    box_members: [
      adhesion('a'), adhesion('b', { subscription_status: 'trialing' }), adhesion('imp', { subscription_status: 'past_due' }),
      // Au comptoir : statut actif, mais aucun abonnement Stripe (c'est ce qui le protège).
      adhesion('comptoir', { stripe_subscription_id: null, subscription_status: 'active' }),
      adhesion('fini', { subscription_status: 'cancelled' }),
      adhesion('deja', { subscription_cancel_at_period_end: true }),
      adhesion('autre-box', { box_id: 'box-2' }),
    ],
    box_member_subscription_actions: [],
    membership_cancellation_requests: [],
  };
  mockStop.mockReset().mockResolvedValue({});
  stripe = { subscriptions: { update: jest.fn().mockResolvedValue({}) } };
  erreurs = jest.spyOn(console, 'error').mockImplementation(() => {});
  fetchSpy = jest.spyOn(globalThis, 'fetch' as any).mockImplementation((() => { throw new Error('aucun appel réseau attendu'); }) as any);
});
afterEach(() => jest.restoreAllMocks());

const ligne = (id: string) => db.box_members.find((m) => m.id === id)!;
const journalDe = (id: string) => db.box_member_subscription_actions.filter((l) => l.box_member_id === id);

describe('arrêt des adhérents', () => {
  it('seuls les abonnements en ligne vivants de la box : fin de période, impayé tout de suite, clé de l’arrêt et de l’abonnement', async () => {
    const r = await arreterAdherents(supabase, BOX, X, SA);
    expect(r).toEqual({ traites: 3, echecs: 0 });
    expect(mockStop.mock.calls.map((c) => c[0])).toEqual([
      { stripeAccount: 'acct_test', subscriptionId: 'sub_a', mode: 'period_end', idempotencyKey: 'box-stop:arret-x:adherent:sub_a:period_end', source: 'box:arret-x' },
      { stripeAccount: 'acct_test', subscriptionId: 'sub_b', mode: 'period_end', idempotencyKey: 'box-stop:arret-x:adherent:sub_b:period_end', source: 'box:arret-x' },
      { stripeAccount: 'acct_test', subscriptionId: 'sub_imp', mode: 'now', idempotencyKey: 'box-stop:arret-x:adherent:sub_imp:now', source: 'box:arret-x' },
    ]);
    expect(adherentKey(X, 'sub_a', 'period_end')).toBe('box-stop:arret-x:adherent:sub_a:period_end');
    expect(ligne('a')).toMatchObject({ subscription_cancel_at_period_end: true, commitment_end_date: null, status: 'active', subscription_status: 'active' });
    expect(ligne('imp')).toMatchObject({ subscription_status: 'cancelled', plan_id: null, status: 'inactive' });
    expect(journalDe('a')).toEqual([expect.objectContaining({
      box_id: 'box-1', member_id: 'm-a', action: 'stop', mode: 'period_end', stripe_subscription_id: 'sub_a', refund_cents: 0, actor_id: SA, box_stop_id: X,
    })]);
    expect(journalDe('imp')[0]).toMatchObject({ mode: 'now', box_stop_id: X });
  });

  it('comptoir, abonnement terminé, arrêt déjà en voie, autre box : pas touchés', async () => {
    const avant = ['comptoir', 'fini', 'deja', 'autre-box'].map((id) => ({ ...ligne(id) }));
    await arreterAdherents(supabase, BOX, X, SA);
    expect(['comptoir', 'fini', 'deja', 'autre-box'].map((id) => ligne(id))).toEqual(avant);
    for (const id of ['comptoir', 'fini', 'deja', 'autre-box']) expect(journalDe(id)).toEqual([]);
  });

  it('aucun e-mail ni notification aux adhérents', async () => {
    await arreterAdherents(supabase, BOX, X, SA);
    expect(sendMemberEmail).not.toHaveBeenCalled();
    expect(stopBoxMember).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'lib', 'boxStopMembers.ts'), 'utf8');
    expect(src).not.toMatch(/^import .*(sendMemberEmail|stopBoxMember|Push|push)/m);
  });

  it('un échec n’arrête pas les autres : compté, journalisé sans donnée personnelle, repris par un second passage sans doublon', async () => {
    mockStop.mockImplementation(async (o: Row) => { if (o.subscriptionId === 'sub_b') throw Object.assign(new Error('carte de Léa'), { code: 'resource_missing' }); });
    expect(await arreterAdherents(supabase, BOX, X, SA)).toEqual({ traites: 2, echecs: 1 });
    expect(ligne('b').subscription_cancel_at_period_end).toBe(false);
    expect(journalDe('b')).toEqual([]);
    const log = erreurs.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(log).toContain('"code":"resource_missing"');
    expect(log).not.toMatch(/Léa|sub_b|m-b|"b"/);
    // Second passage : seul l'échec est repris, avec la même clé ; aucun doublon au journal.
    mockStop.mockReset().mockResolvedValue({});
    expect(await arreterAdherents(supabase, BOX, X, SA)).toEqual({ traites: 1, echecs: 0 });
    expect(mockStop.mock.calls.map((c) => c[0].idempotencyKey)).toEqual(['box-stop:arret-x:adherent:sub_b:period_end']);
    expect(db.box_member_subscription_actions).toHaveLength(3);
  });

  it('Stripe fait, base en panne : échec ; le passage suivant rappelle Stripe avec la même clé et journalise une fois', async () => {
    panne['box_members.update'] = true;
    expect(await arreterAdherents(supabase, BOX, X, SA)).toEqual({ traites: 0, echecs: 3 });
    panne = {};
    expect(await arreterAdherents(supabase, BOX, X, SA)).toEqual({ traites: 3, echecs: 0 });
    const cles = mockStop.mock.calls.map((c) => c[0].idempotencyKey);
    expect(cles.slice(0, 3)).toEqual(cles.slice(3));
    expect(db.box_member_subscription_actions).toHaveLength(3);
  });

  it('déjà journalisé (rejeu) : compté comme fait, pas d’erreur', async () => {
    db.box_member_subscription_actions.push({ box_member_id: 'a', stripe_subscription_id: 'sub_a', action: 'stop', box_stop_id: X, mode: 'period_end' });
    expect(await arreterAdherents(supabase, BOX, X, SA)).toEqual({ traites: 3, echecs: 0 });
    expect(journalDe('a')).toHaveLength(1);
  });

  it('journal en panne : échec compté (le second passage le reprendra)', async () => {
    panne['box_member_subscription_actions.insert'] = true;
    expect(await arreterAdherents(supabase, BOX, X, SA)).toEqual({ traites: 0, echecs: 3 });
  });

  it('compte connecté absent : tous en échec, Stripe n’est pas appelé', async () => {
    expect(await arreterAdherents(supabase, { id: 'box-1', stripe_account_id: null }, X, SA)).toEqual({ traites: 0, echecs: 3 });
    expect(mockStop).not.toHaveBeenCalled();
  });
});

describe('reprise à l’annulation', () => {
  const STOP_AT = '2026-12-04T10:00:00.000Z';
  const T0 = Date.parse(STOP_AT) / 1000;
  const stop = (id: string, plus: Row = {}) => ({
    box_id: 'box-1', box_member_id: id, member_id: `m-${id}`, stripe_subscription_id: `sub_${id}`, action: 'stop', mode: 'period_end',
    box_stop_id: X, created_at: STOP_AT, ...plus,
  });
  let subs: Record<string, Row>;
  let events: Row[];
  /** L'événement de NOTRE arrêt (clé de l'arrêt), tel que Stripe le garde. */
  const notreArret = (sub: string, t = T0 + 1) => ({
    type: 'customer.subscription.updated', created: t, data: { object: { id: sub }, previous_attributes: { cancel_at_period_end: false, metadata: {} } },
    request: { id: `req_${sub}`, idempotency_key: adherentKey(X, sub, 'period_end') },
  });
  const enFin = (sub: string) => ({ id: sub, status: 'trialing', cancel_at_period_end: true, metadata: { athlex_arret: 'box:arret-x' } });

  beforeEach(() => {
    for (const id of ['g', 'y', 'n', 'apres']) db.box_members.push(adhesion(id));
    db.box_member_subscription_actions = [
      stop('a'), stop('b'),
      stop('g', { box_stop_id: null }),                          // arrêt du gérant
      stop('y', { box_stop_id: 'arret-y' }),                     // autre arrêt de la box
      stop('n', { mode: 'now' }),                                // impayé arrêté tout de suite
      stop('apres'), stop('apres', { box_stop_id: null, created_at: '2026-12-05T10:00:00.000Z' }), // le gérant l'a arrêté ensuite
    ];
    for (const id of ['a', 'b']) ligne(id).subscription_cancel_at_period_end = true;
    subs = { sub_a: enFin('sub_a'), sub_b: enFin('sub_b') };
    events = [notreArret('sub_a'), notreArret('sub_b')];
    stripe = {
      subscriptions: {
        retrieve: jest.fn(async (id: string) => ({ ...subs[id] })),
        update: jest.fn(async (id: string, p: Row) => {
          Object.assign(subs[id], p, { metadata: { ...subs[id].metadata, ...(p.metadata ?? {}) } });
          if (p.metadata?.athlex_arret === '') delete subs[id].metadata.athlex_arret;
          return { ...subs[id] };
        }),
      },
      events: {
        list: jest.fn((params: Row) => ({
          autoPagingToArray: async () => events.filter((e) => e.created >= params.created.gte && params.types.includes(e.type)),
        })),
      },
    };
  });
  const reprendre = () => reprendreAdherents({ supabase, stripe }, BOX, X, SA);

  it('seuls les abonnements arrêtés par CET arrêt, en fin de période, et pas arrêtés ensuite par le gérant', async () => {
    expect((await adherentsAReprendre(supabase, 'box-1', X)).map((a) => a.box_member_id)).toEqual(['a', 'b']);
  });

  it('preuve faite : Stripe sur le compte connecté (clé de l’arrêt et de l’abonnement), marque retirée, adhésion rouverte, reprise journalisée ; aucun e-mail', async () => {
    expect(await reprendre()).toEqual({ traites: 2, echecs: 0, non_repris: 0 });
    expect(stripe.subscriptions.update.mock.calls).toEqual([
      ['sub_a', { cancel_at_period_end: false, metadata: { athlex_arret: '' } }, { stripeAccount: 'acct_test', idempotencyKey: 'box-stop:arret-x:adherent:sub_a:reprise' }],
      ['sub_b', { cancel_at_period_end: false, metadata: { athlex_arret: '' } }, { stripeAccount: 'acct_test', idempotencyKey: 'box-stop:arret-x:adherent:sub_b:reprise' }],
    ]);
    expect(stripe.events.list).toHaveBeenCalledWith(
      { types: ['customer.subscription.updated', 'customer.subscription.deleted'], created: { gte: T0 - 600 }, limit: 100 }, { stripeAccount: 'acct_test' });
    expect(ligne('a').subscription_cancel_at_period_end).toBe(false);
    expect(ligne('a').commitment_end_date).toBe('2027-06-01'); // non touché par la reprise
    expect(journalDe('a').map((l) => l.action)).toEqual(['stop', 'reprise']);
    expect(journalDe('a')[1]).toMatchObject({ box_stop_id: X, mode: 'period_end', actor_id: SA });
    expect(sendMemberEmail).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  // ── L'adhérent a résilié ensuite : jamais repris ──
  it('résilié par l’adhérent sur un abonnement déjà en fin de période (marque écrasée, aucun événement chez Stripe) : non repris', async () => {
    subs.sub_a.metadata = { athlex_arret: 'adherent' };
    expect(await reprendre()).toEqual({ traites: 1, echecs: 0, non_repris: 1 });
    expect(stripe.subscriptions.update.mock.calls.map((c: any[]) => c[0])).toEqual(['sub_b']);
    expect(journalDe('a').map((l) => l.action)).toEqual(['stop']);
    expect(ligne('a').subscription_cancel_at_period_end).toBe(true);
  });

  it.each([
    ['une requête qui n’est pas la nôtre (tableau de bord, autre route)', { request: { id: 'req_autre', idempotency_key: null }, data: { object: { id: 'sub_a' }, previous_attributes: { metadata: {} } } }],
    ['un changement d’annulation sans requête', { request: { id: null, idempotency_key: null }, data: { object: { id: 'sub_a' }, previous_attributes: { cancel_at: null } } }],
    ['une suppression', { type: 'customer.subscription.deleted', request: { id: null, idempotency_key: null }, data: { object: { id: 'sub_a' } } }],
  ])('après notre arrêt, %s : non repris', async (_nom, e) => {
    events.push({ type: 'customer.subscription.updated', created: T0 + 50, ...e });
    expect((await reprendre()).non_repris).toBe(1);
    expect(stripe.subscriptions.update.mock.calls.map((c: any[]) => c[0])).toEqual(['sub_b']);
  });

  it('un changement automatique sans rapport (fin d’essai) ne bloque pas la reprise', async () => {
    events.push({ type: 'customer.subscription.updated', created: T0 + 50, request: { id: null, idempotency_key: null }, data: { object: { id: 'sub_a' }, previous_attributes: { status: 'trialing' } } });
    expect(await reprendre()).toEqual({ traites: 2, echecs: 0, non_repris: 0 });
  });

  it('un événement d’un autre abonnement ne compte pas', async () => {
    events.push({ type: 'customer.subscription.updated', created: T0 + 50, request: { id: 'req_x', idempotency_key: null }, data: { object: { id: 'sub_zzz' }, previous_attributes: { cancel_at_period_end: true } } });
    expect(await reprendre()).toEqual({ traites: 2, echecs: 0, non_repris: 0 });
  });

  // ── Le doute vaut non-reprise ──
  it('notre événement d’arrêt n’est plus lisible (plus de 30 jours) : non repris', async () => {
    events = [notreArret('sub_b')];
    expect(await reprendre()).toEqual({ traites: 1, echecs: 0, non_repris: 1 });
  });

  it.each([
    ['abonnement terminé', { status: 'canceled' }],
    ['abonnement en impayé', { status: 'past_due' }],
    ['plus en fin de période chez Stripe', { cancel_at_period_end: false }],
    ['sans notre marque', { metadata: {} }],
    ['marque d’un autre arrêt de la box', { metadata: { athlex_arret: 'box:arret-y' } }],
  ])('%s : non repris', async (_nom, etat) => {
    Object.assign(subs.sub_a, etat);
    expect((await reprendre()).non_repris).toBe(1);
    expect(stripe.subscriptions.update.mock.calls.map((c: any[]) => c[0])).toEqual(['sub_b']);
  });

  it.each([
    ['l’adhérent a quitté la box (adhésion supprimée)', () => { db.box_members = db.box_members.filter((m) => m.id !== 'a'); }],
    ['l’adhésion n’est plus active', () => { ligne('a').status = 'inactive'; }],
    ['l’adhésion porte un autre abonnement', () => { ligne('a').stripe_subscription_id = 'sub_autre'; }],
    ['la base ne la voit plus en fin de période', () => { ligne('a').subscription_cancel_at_period_end = false; }],
    ['l’adhérent a demandé une résiliation après notre arrêt', () => { db.membership_cancellation_requests.push({ box_id: 'box-1', member_id: 'm-a', created_at: '2026-12-04T12:00:00.000Z', status: 'pending' }); }],
  ])('%s : non repris', async (_nom, poser) => {
    poser();
    expect((await reprendre()).non_repris).toBe(1);
    expect(stripe.subscriptions.update.mock.calls.map((c: any[]) => c[0])).toEqual(['sub_b']);
  });

  it('une demande de résiliation antérieure à notre arrêt ne bloque pas (déjà tranchée)', async () => {
    db.membership_cancellation_requests.push({ box_id: 'box-1', member_id: 'm-a', created_at: '2026-11-01T12:00:00.000Z', status: 'rejected' });
    expect(await reprendre()).toEqual({ traites: 2, echecs: 0, non_repris: 0 });
  });

  it('déjà repris chez Stripe par nous (base en panne au passage précédent) : la base est complétée, Stripe n’est pas rappelé', async () => {
    panne['box_members.update'] = true;
    expect(await reprendre()).toEqual({ traites: 0, echecs: 2, non_repris: 0 });
    panne = {};
    // Ce que Stripe garde de notre reprise ; le webhook a recopié le drapeau en base.
    events.push(...['sub_a', 'sub_b'].map((sub) => ({ type: 'customer.subscription.updated', created: T0 + 60,
      request: { id: `req_r_${sub}`, idempotency_key: adherentKey(X, sub, 'reprise') }, data: { object: { id: sub }, previous_attributes: { cancel_at_period_end: true } } })));
    for (const id of ['a', 'b']) ligne(id).subscription_cancel_at_period_end = false;
    stripe.subscriptions.update.mockClear();
    expect(await reprendre()).toEqual({ traites: 2, echecs: 0, non_repris: 0 });
    expect(stripe.subscriptions.update).not.toHaveBeenCalled();
    expect(journalDe('a').filter((l) => l.action === 'reprise')).toHaveLength(1);
  });

  it('notre reprise vue chez Stripe, mais notre marque encore là : doute, non repris', async () => {
    events.push({ type: 'customer.subscription.updated', created: T0 + 60,
      request: { id: 'req_r', idempotency_key: adherentKey(X, 'sub_a', 'reprise') }, data: { object: { id: 'sub_a' }, previous_attributes: { cancel_at_period_end: true } } });
    subs.sub_a.cancel_at_period_end = false; // la marque box:arret-x reste
    expect((await reprendre()).non_repris).toBe(1);
    expect(journalDe('a').filter((l) => l.action === 'reprise')).toHaveLength(0);
  });

  it('seconde annulation : plus rien à reprendre, Stripe n’est pas rappelé', async () => {
    await reprendre();
    stripe.subscriptions.update.mockClear();
    expect(await reprendre()).toEqual({ traites: 0, echecs: 0, non_repris: 0 });
    expect(stripe.subscriptions.update).not.toHaveBeenCalled();
  });

  it('un échec n’arrête pas les autres ; un second passage le reprend sans doublon', async () => {
    const vrai = stripe.subscriptions.update.getMockImplementation();
    stripe.subscriptions.update.mockImplementation(async (id: string, p: Row) => { if (id === 'sub_a') throw Object.assign(new Error('x'), { code: 'resource_missing' }); return vrai(id, p); });
    expect(await reprendre()).toEqual({ traites: 1, echecs: 1, non_repris: 0 });
    stripe.subscriptions.update.mockImplementation(vrai);
    expect(await reprendre()).toEqual({ traites: 1, echecs: 0, non_repris: 0 });
    expect(journalDe('a').filter((l) => l.action === 'reprise')).toHaveLength(1);
    expect(journalDe('b').filter((l) => l.action === 'reprise')).toHaveLength(1);
  });

  it('non repris : journal serveur sans donnée personnelle', async () => {
    subs.sub_a.metadata = { athlex_arret: 'adherent' };
    await reprendre();
    const log = erreurs.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(log).toContain('adherent_non_repris');
    expect(log).not.toMatch(/sub_a|m-a|"a"/);
  });

  it('les arrêts du gérant, d’un autre arrêt de la box et les arrêts immédiats ne sont jamais repris', async () => {
    await reprendre();
    const repris = stripe.subscriptions.update.mock.calls.map((c: any[]) => c[0]);
    for (const s of ['sub_g', 'sub_y', 'sub_n', 'sub_apres']) expect(repris).not.toContain(s);
  });
});
