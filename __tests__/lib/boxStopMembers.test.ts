// Adhérents d'une box dont l'abonnement AthleX s'arrête (#501, règle de Nab du
// 04/12/2026). Ce que ces tests tiennent : seuls les abonnements en ligne
// vivants sont arrêtés (comptoir non touché), fin de période sauf impayé ;
// aucun e-mail ni notification aux adhérents ; clé d'idempotence dérivée de
// l'arrêt de la box et de l'abonnement ; un échec isolé, compté, repris par un
// second passage sans doublon ; à l'annulation, seuls les abonnements arrêtés
// par CET arrêt reprennent, jamais un arrêt de l'adhérent ou du gérant. La
// fausse base applique vraiment les filtres et l'index d'unicité du journal.

jest.mock('@/lib/stripe/stopSubscription', () => ({ stopSubscription: jest.fn() }));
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
let db: { box_members: Row[]; box_member_subscription_actions: Row[] };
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
      { stripeAccount: 'acct_test', subscriptionId: 'sub_a', mode: 'period_end', idempotencyKey: 'box-stop:arret-x:adherent:sub_a:period_end' },
      { stripeAccount: 'acct_test', subscriptionId: 'sub_b', mode: 'period_end', idempotencyKey: 'box-stop:arret-x:adherent:sub_b:period_end' },
      { stripeAccount: 'acct_test', subscriptionId: 'sub_imp', mode: 'now', idempotencyKey: 'box-stop:arret-x:adherent:sub_imp:now' },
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
  const stop = (id: string, plus: Row = {}) => ({
    box_id: 'box-1', box_member_id: id, member_id: `m-${id}`, stripe_subscription_id: `sub_${id}`, action: 'stop', mode: 'period_end',
    box_stop_id: X, created_at: '2026-12-04T10:00:00.000Z', ...plus,
  });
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
  });

  it('seuls les abonnements arrêtés par CET arrêt, en fin de période, et pas arrêtés ensuite par le gérant', async () => {
    expect((await adherentsAReprendre(supabase, 'box-1', X)).map((a) => a.box_member_id)).toEqual(['a', 'b']);
  });

  it('Stripe sur le compte connecté (clé de l’arrêt et de l’abonnement), adhésion rouverte, reprise journalisée ; aucun e-mail', async () => {
    expect(await reprendreAdherents({ supabase, stripe }, BOX, X, SA)).toEqual({ traites: 2, echecs: 0 });
    expect(stripe.subscriptions.update.mock.calls).toEqual([
      ['sub_a', { cancel_at_period_end: false }, { stripeAccount: 'acct_test', idempotencyKey: 'box-stop:arret-x:adherent:sub_a:reprise' }],
      ['sub_b', { cancel_at_period_end: false }, { stripeAccount: 'acct_test', idempotencyKey: 'box-stop:arret-x:adherent:sub_b:reprise' }],
    ]);
    expect(ligne('a').subscription_cancel_at_period_end).toBe(false);
    expect(ligne('a').commitment_end_date).toBe('2027-06-01'); // non touché par la reprise
    expect(journalDe('a').map((l) => l.action)).toEqual(['stop', 'reprise']);
    expect(journalDe('a')[1]).toMatchObject({ box_stop_id: X, mode: 'period_end', actor_id: SA });
    expect(sendMemberEmail).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('seconde annulation : plus rien à reprendre, Stripe n’est pas rappelé', async () => {
    await reprendreAdherents({ supabase, stripe }, BOX, X, SA);
    stripe.subscriptions.update.mockClear();
    expect(await reprendreAdherents({ supabase, stripe }, BOX, X, SA)).toEqual({ traites: 0, echecs: 0 });
    expect(stripe.subscriptions.update).not.toHaveBeenCalled();
  });

  it('un échec n’arrête pas les autres ; un second passage le reprend sans doublon', async () => {
    stripe.subscriptions.update.mockImplementation(async (id: string) => { if (id === 'sub_a') throw Object.assign(new Error('x'), { code: 'resource_missing' }); });
    expect(await reprendreAdherents({ supabase, stripe }, BOX, X, SA)).toEqual({ traites: 1, echecs: 1 });
    stripe.subscriptions.update.mockReset().mockResolvedValue({});
    expect(await reprendreAdherents({ supabase, stripe }, BOX, X, SA)).toEqual({ traites: 1, echecs: 0 });
    expect(journalDe('a').filter((l) => l.action === 'reprise')).toHaveLength(1);
    expect(journalDe('b').filter((l) => l.action === 'reprise')).toHaveLength(1);
  });

  it('les arrêts du gérant, d’un autre arrêt de la box et les arrêts immédiats ne sont jamais repris', async () => {
    await reprendreAdherents({ supabase, stripe }, BOX, X, SA);
    const repris = stripe.subscriptions.update.mock.calls.map((c: any[]) => c[0]);
    for (const s of ['sub_g', 'sub_y', 'sub_n', 'sub_apres']) expect(repris).not.toContain(s);
  });
});
