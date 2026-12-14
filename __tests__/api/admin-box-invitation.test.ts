// Box créée depuis /admin pour un gérant sans compte (#518) : invitation par
// e-mail avec un lien AthleX valable 24 h, rôle gérant, plan et régime (essai /
// offerte). Routes POST /api/admin/boxes, POST /api/admin/boxes/[id]/invitation,
// GET /auth/invitation-gerant ; lib/ownerInvitation.ts.

jest.mock('@/lib/supabase/server', () => ({
  createServiceClient: jest.fn(),
  getServerUser: jest.fn(),
  createClient: jest.fn(),
}));
// Le shim `react` de jest.config ne porte pas createElement : la page rend des éléments.
jest.mock('react', () => jest.requireActual('../../node_modules/react/index.js'));
// La page rend son écran dans la mise en page publique : remplacés par des marqueurs.
jest.mock('next/navigation', () => ({
  redirect: jest.fn((url: string) => { throw Object.assign(new Error('NEXT_REDIRECT'), { url }); }),
}));
jest.mock('@/app/(auth)/layout', () => ({ __esModule: true, default: function AuthLayout() { return null; } }));
jest.mock('../../app/auth/invitation-gerant/InvitationGerantScreen', () => ({ __esModule: true, default: function InvitationGerantScreen() { return null; } }));

import { createHash } from 'crypto';
import { POST } from '../../app/api/admin/boxes/route';
import { POST as RENVOYER } from '../../app/api/admin/boxes/[id]/invitation/route';
import InvitationGerantPage from '../../app/auth/invitation-gerant/page';
import { POST as VALIDER } from '../../app/api/auth/invitation-gerant/route';
import { NextResponse } from 'next/server';
import { getServerUser, createServiceClient } from '@/lib/supabase/server';
import {
  INVITE_TTL_MS, invitationEnAttente, jetonValide, lienInvitation, motifExact, nouveauJeton, pseudoDepuisEmail,
} from '@/lib/ownerInvitation';
import { OFFER_MESSAGES } from '@/lib/boxOffer';

const mockGetServerUser = getServerUser as jest.Mock;
const mockCreateServiceClient = createServiceClient as jest.Mock;

const INVITE_ID = '11111111-1111-4111-8111-111111111111';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

type Fail = Partial<Record<string, { code: string }>>;

/** Base en mémoire : tables, requêtes, et l'API admin d'auth. */
function fakeDb(opts: { role?: string; profiles?: any[]; boxes?: any[]; users?: Record<string, any>; fail?: Fail; linkError?: string } = {}) {
  const tables: Record<string, any[]> = {
    profiles: [{ id: 'admin-1', role: opts.role ?? 'super_admin' }, ...(opts.profiles ?? [])],
    boxes: [...(opts.boxes ?? [])],
    box_members: [],
    box_subscriptions: [],
  };
  const users: Record<string, any> = { ...(opts.users ?? {}) };
  const ops: string[] = [];
  const fail = opts.fail ?? {};
  const from = (table: string) => {
    const q: any = {};
    let op = 'select';
    let row: any = null;
    const filters: ((r: any) => boolean)[] = [];
    q.insert = (r: any) => { op = 'insert'; row = r; return q; };
    q.update = (r: any) => { op = 'update'; row = r; return q; };
    q.delete = () => { op = 'delete'; return q; };
    q.select = () => q;
    q.limit = () => q;
    q.eq = (c: string, v: any) => { filters.push((r) => r[c] === v); return q; };
    // ILIKE de PostgreSQL : `_` et `%` sont des jokers, `\` échappe le caractère suivant.
    q.ilike = (c: string, motif: string) => {
      const re = new RegExp('^' + motif.replace(/\\(.)|([_%])|([^\\_%])/g, (_m, esc, joker, lit) =>
        esc !== undefined ? esc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          : joker ? (joker === '_' ? '.' : '.*')
          : lit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) + '$', 'i');
      filters.push((r) => re.test(String(r[c] ?? '')));
      return q;
    };
    const run = () => {
      const key = `${table}.${op}`;
      if (op !== 'select') ops.push(key);
      if (fail[key]) return { data: null, error: fail[key] };
      if (op === 'insert') {
        const saved = table === 'boxes' ? { id: 'box-new', ...row } : row;
        tables[table].push(saved);
        return { data: saved, error: null };
      }
      const hit = tables[table].filter((r) => filters.every((f) => f(r)));
      if (op === 'update') { hit.forEach((r) => Object.assign(r, row)); return { data: hit, error: null }; }
      if (op === 'delete') { tables[table] = tables[table].filter((r) => !hit.includes(r)); return { data: null, error: null }; }
      return { data: hit, error: null };
    };
    q.single = async () => { const r = run(); return op === 'select' ? { data: r.data?.[0] ?? null, error: null } : r; };
    q.maybeSingle = q.single;
    q.then = (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
    return q;
  };
  const generateLink = jest.fn(async ({ email, options }: any) => {
    if (opts.linkError) return { data: null, error: { message: opts.linkError } };
    const existing = Object.entries(users).find(([, u]) => u.email === email);
    if (existing?.[1].email_confirmed_at) return { data: null, error: { message: 'A user with this email address has already been registered' } };
    const id = existing?.[0] ?? INVITE_ID;
    if (!existing) {
      users[id] = { email, invited_at: '2026-12-14T15:00:00Z', email_confirmed_at: null, app_metadata: { provider: 'email' } };
      if (options?.data?.username) tables.profiles.push({ id, email, username: options.data.username, role: 'member' });
    }
    ops.push('auth.generateLink');
    return { data: { user: { id, ...users[id] }, properties: { hashed_token: `gotrue-${id}` } }, error: null };
  });
  const auth = { admin: {
    generateLink,
    getUserById: jest.fn(async (id: string) => ({ data: { user: users[id] ? { id, ...users[id] } : null }, error: null })),
    updateUserById: jest.fn(async (id: string, attrs: any) => {
      ops.push('auth.updateUserById');
      if (fail['auth.updateUserById']) return { data: null, error: fail['auth.updateUserById'] };
      users[id] = { ...users[id], ...attrs };
      return { data: { user: users[id] }, error: null };
    }),
    deleteUser: jest.fn(async (id: string) => { ops.push('auth.deleteUser'); delete users[id]; tables.profiles = tables.profiles.filter((p) => p.id !== id); return { error: null }; }),
  } };
  return { tables, users, ops, auth, client: { from, auth } };
}

function makeReq(body: any): any {
  return { json: jest.fn().mockResolvedValue(body) };
}

async function creer(db: ReturnType<typeof fakeDb>, body: any) {
  mockGetServerUser.mockResolvedValue({ id: 'admin-1' });
  mockCreateServiceClient.mockReturnValue(db.client);
  const res = await POST(makeReq({ name: 'Smart Box', invite_code: 'SMA123', ...body }) as any) as any;
  return { res, body: (NextResponse.json as jest.Mock).mock.calls.at(-1)![0] };
}

/** Le lien de l'e-mail envoyé n° i (fetch Resend), et son jeton. */
function lienEnvoye(i = 0): { url: URL; jeton: string } {
  const html: string = JSON.parse(fetchMock.mock.calls[i][1].body).html;
  const href = html.match(/href="([^"]+)"/)![1].replace(/&amp;/g, '&');
  const url = new URL(href);
  return { url, jeton: url.searchParams.get('t')! };
}

/** GET de la page : l'écran rendu (ses props), ou la redirection de refus. */
async function afficher(db: ReturnType<typeof fakeDb>, query: string): Promise<{ ecran?: any; redirige?: string }> {
  mockCreateServiceClient.mockReturnValue(db.client);
  const sp = Object.fromEntries(new URLSearchParams(query));
  try {
    const el: any = await InvitationGerantPage({ searchParams: Promise.resolve(sp) });
    return { ecran: el.props.children.props };
  } catch (e: any) {
    if (e.message !== 'NEXT_REDIRECT') throw e;
    return { redirige: e.url };
  }
}

/** POST du bouton, avec u et t en champs de formulaire : la redirection et son statut. */
async function valider(db: ReturnType<typeof fakeDb>, query: string) {
  mockCreateServiceClient.mockReturnValue(db.client);
  const form = new FormData();
  for (const [k, v] of new URLSearchParams(query)) form.append(k, v);
  const res: any = await VALIDER({ url: 'https://athlexapp.eu/api/auth/invitation-gerant', formData: async () => form } as any);
  const appel = (NextResponse.redirect as jest.Mock).mock.calls.at(-1)!;
  return { url: new URL(res._redirect.toString()), statut: appel[1] };
}

let fetchMock: jest.Mock;
let errorSpy: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  process.env.RESEND_API_KEY = 're_test';
  fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200 });
  (global as any).fetch = fetchMock;
  errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => errorSpy.mockRestore());

describe('POST /api/admin/boxes : propriétaire par e-mail', () => {
  it('e-mail sans compte : compte invité gérant, jeton 24 h (empreinte seule), box, essai, e-mail', async () => {
    const db = fakeDb();
    const avant = Date.now();
    const { res, body } = await creer(db, { owner_email: ' Gerant@Exemple.fr ' });

    expect(res._status ?? 200).toBe(200);
    expect(db.auth.admin.generateLink).toHaveBeenCalledWith({
      type: 'invite', email: 'gerant@exemple.fr', options: { data: { username: expect.stringMatching(/^gerant_[a-z0-9]{1,4}$/) } },
    });
    expect(db.tables.profiles.find((p) => p.id === INVITE_ID).role).toBe('box_owner');
    expect(db.tables.boxes[0].owner_id).toBe(INVITE_ID);
    expect(db.tables.box_members).toEqual([{ box_id: 'box-new', member_id: INVITE_ID, status: 'active' }]);
    expect(db.tables.box_subscriptions[0]).toMatchObject({ plan_tier: 'trial', status: 'trialing', plan: 'box' });
    expect(body.invitation).toEqual({ envoyee: true });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.resend.com/emails');
    const mail = JSON.parse(init.body);
    expect(mail.to).toBe('gerant@exemple.fr');
    expect(mail.html).toContain('Ce lien est personnel et valable 24 heures. S\'il a expiré, demande-nous-en un nouveau.');

    // Le lien est le nôtre ; le compte ne garde que l'empreinte et l'expiration.
    const { url: lien, jeton } = lienEnvoye();
    expect(`${lien.origin}${lien.pathname}`).toBe('https://athlexapp.eu/auth/invitation-gerant');
    expect(lien.searchParams.get('u')).toBe(INVITE_ID);
    expect(jeton).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const meta = db.users[INVITE_ID].app_metadata;
    expect(meta).toEqual({ provider: 'email', owner_invite: { hash: sha(jeton), expires_at: expect.any(String) } });
    expect(JSON.stringify(db.users[INVITE_ID])).not.toContain(jeton);
    const expire = Date.parse(meta.owner_invite.expires_at);
    expect(expire).toBeGreaterThanOrEqual(avant + INVITE_TTL_MS);
    expect(expire).toBeLessThanOrEqual(Date.now() + INVITE_TTL_MS);
    expect(INVITE_TTL_MS).toBe(24 * 60 * 60 * 1000);
  });

  it('e-mail d’un compte existant : ce compte, rôle inchangé, aucune invitation', async () => {
    const db = fakeDb({ profiles: [{ id: 'user-1', email: 'steeve@exemple.fr', role: 'member' }] });
    const { body } = await creer(db, { owner_email: 'STEEVE@exemple.fr' });

    expect(db.auth.admin.generateLink).not.toHaveBeenCalled();
    expect(db.auth.admin.updateUserById).not.toHaveBeenCalled();
    expect(db.tables.boxes[0].owner_id).toBe('user-1');
    expect(db.tables.profiles.find((p) => p.id === 'user-1').role).toBe('member');
    expect(db.ops).not.toContain('profiles.update');
    expect(body.invitation).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('un `_` de l’e-mail n’est pas un joker : un autre compte ne répond pas', async () => {
    const db = fakeDb({ profiles: [{ id: 'user-x', email: 'aXb@exemple.fr' }] });
    await creer(db, { owner_email: 'a_b@exemple.fr' });
    expect(db.tables.boxes[0].owner_id).toBe(INVITE_ID);
    expect(motifExact('a_b%c\\d')).toBe('a\\_b\\%c\\\\d');
  });

  it('échec de la ligne d’abonnement : box retirée, puis le compte invité supprimé', async () => {
    const db = fakeDb({ fail: { 'box_subscriptions.insert': { code: '23514' } } });
    const { res } = await creer(db, { owner_email: 'gerant@exemple.fr' });

    expect(res._status).toBe(500);
    expect(db.ops).toEqual([
      'auth.generateLink', 'profiles.update', 'auth.updateUserById', 'boxes.insert', 'box_members.insert',
      'box_subscriptions.insert', 'box_members.delete', 'boxes.delete', 'auth.deleteUser',
    ]);
    expect(db.users).toEqual({});
    expect(db.tables.boxes).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('échec de la box elle-même : le compte invité est supprimé', async () => {
    const db = fakeDb({ fail: { 'boxes.insert': { code: '23505' } } });
    const { res } = await creer(db, { owner_email: 'gerant@exemple.fr' });
    expect(res._status).toBe(500);
    expect(db.ops.at(-1)).toBe('auth.deleteUser');
  });

  it('échec du rôle ou du jeton : compte supprimé, aucune box', async () => {
    for (const etape of ['profiles.update', 'auth.updateUserById']) {
      const db = fakeDb({ fail: { [etape]: { code: 'x' } } });
      const { res } = await creer(db, { owner_email: 'gerant@exemple.fr' });
      expect(res._status).toBe(500);
      expect(db.ops.at(-1)).toBe('auth.deleteUser');
      expect(db.ops).not.toContain('boxes.insert');
      expect(db.users).toEqual({});
    }
  });

  it('compte d’un username existant : jamais supprimé par la compensation', async () => {
    const db = fakeDb({ profiles: [{ id: 'user-1' }], fail: { 'box_subscriptions.insert': { code: '23514' } } });
    await creer(db, { owner_id: 'user-1' });
    expect(db.ops).not.toContain('auth.deleteUser');
  });

  it('création du compte refusée par auth : 500, rien écrit', async () => {
    const db = fakeDb({ linkError: 'boom' });
    const { res } = await creer(db, { owner_email: 'gerant@exemple.fr' });
    expect(res._status).toBe(500);
    expect(db.ops).toEqual([]);
  });

  it('e-mail invalide : 400, rien écrit', async () => {
    const db = fakeDb();
    const { res } = await creer(db, { owner_email: 'pas-un-email@' });
    expect(res._status).toBe(400);
    expect(db.ops).toEqual([]);
  });

  it('e-mail non parti : la box reste, la réponse le dit', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500 });
    const db = fakeDb();
    const { res, body } = await creer(db, { owner_email: 'gerant@exemple.fr' });
    expect(res._status ?? 200).toBe(200);
    expect(db.tables.boxes).toHaveLength(1);
    expect(body.invitation).toEqual({ envoyee: false });
  });
});

describe('lien d’invitation : page à bouton (GET) puis POST', () => {
  const REFUS = '/update-password?error=invitation';
  const chemin = (u: URL) => `${u.pathname}${u.search}`;

  async function invite(now?: Date) {
    const db = fakeDb();
    await creer(db, { owner_email: 'gerant@exemple.fr' });
    if (now) db.users[INVITE_ID].app_metadata.owner_invite.expires_at = now.toISOString();
    db.auth.admin.generateLink.mockClear();
    db.auth.admin.updateUserById.mockClear();
    db.ops.length = 0;
    return { db, ...lienEnvoye() };
  }

  it('GET, jeton valide : la page rend le bouton avec u et t, generateLink jamais appelé, rien d’écrit', async () => {
    const { db, url, jeton } = await invite();
    const avant = JSON.stringify(db.users);
    const { ecran, redirige } = await afficher(db, url.search);
    expect(redirige).toBeUndefined();
    expect(ecran).toEqual({ userId: INVITE_ID, jeton });
    expect(db.auth.admin.generateLink).not.toHaveBeenCalled();
    expect(db.auth.admin.updateUserById).not.toHaveBeenCalled();
    expect(db.ops).toEqual([]);
    expect(JSON.stringify(db.users)).toBe(avant);
  });

  it('GET répété (scanner de liens) : toujours la page, le POST marche ensuite', async () => {
    const { db, url } = await invite();
    await afficher(db, url.search);
    await afficher(db, url.search);
    expect((await afficher(db, url.search)).ecran).toBeDefined();
    expect(db.auth.admin.generateLink).not.toHaveBeenCalled();
    expect(chemin((await valider(db, url.search)).url)).toMatch(/^\/auth\/confirm\?/);
  });

  it('POST, jeton valide : 303 vers /auth/confirm, type invite, next /update-password', async () => {
    const { db, url } = await invite();
    const { url: dest, statut } = await valider(db, url.search);
    expect(statut).toBe(303);
    expect(db.auth.admin.generateLink).toHaveBeenCalledWith({ type: 'invite', email: 'gerant@exemple.fr' });
    expect(chemin(dest)).toBe(`/auth/confirm?token_hash=gotrue-${INVITE_ID}&type=invite&next=%2Fupdate-password`);
  });

  const REFUSES: [string, () => Promise<{ db: ReturnType<typeof fakeDb>; q: string }>][] = [
    ['expiré', async () => { const r = await invite(new Date(Date.now() - 1000)); return { db: r.db, q: r.url.search }; }],
    ['jeton faux', async () => { const r = await invite(); return { db: r.db, q: `?u=${INVITE_ID}&t=${'A'.repeat(43)}` }; }],
    ['compte absent', async () => { const r = await invite(); return { db: r.db, q: `?u=22222222-2222-4222-8222-222222222222&t=${r.jeton}` }; }],
    ['compte déjà activé', async () => { const r = await invite(); r.db.users[INVITE_ID].email_confirmed_at = 'y'; return { db: r.db, q: r.url.search }; }],
    ['paramètres absents', async () => ({ db: fakeDb(), q: '' })],
  ];

  it.each(REFUSES)('GET, %s : redirection vers le refus, aucune donnée du compte', async (_cas, prep) => {
    const { db, q } = await prep();
    expect(await afficher(db, q)).toEqual({ redirige: REFUS });
    expect(db.auth.admin.generateLink).not.toHaveBeenCalled();
  });

  it.each(REFUSES)('POST, %s : 303 vers le refus sans appel à generateLink', async (_cas, prep) => {
    const { db, q } = await prep();
    const { url, statut } = await valider(db, q);
    expect(statut).toBe(303);
    expect(chemin(url)).toBe(REFUS);
    expect(db.auth.admin.generateLink).not.toHaveBeenCalled();
  });

  it('POST, lien GoTrue refusé : même refus', async () => {
    const { db, url } = await invite();
    db.auth.admin.generateLink.mockResolvedValueOnce({ data: null, error: { message: 'boom' } });
    expect(chemin((await valider(db, url.search)).url)).toBe(REFUS);
  });
});

describe('POST /api/admin/boxes/[id]/invitation', () => {
  async function renvoyer(db: ReturnType<typeof fakeDb>, userId: string | null = 'admin-1') {
    mockGetServerUser.mockResolvedValue(userId ? { id: userId } : null);
    mockCreateServiceClient.mockReturnValue(db.client);
    const res = await RENVOYER({} as any, { params: Promise.resolve({ id: 'box-new' }) }) as any;
    return { res, body: (NextResponse.json as jest.Mock).mock.calls.at(-1)![0] };
  }

  it('gérant jamais venu : nouveau jeton, l’ancien lien est refusé, le nouveau marche', async () => {
    const db = fakeDb();
    await creer(db, { owner_email: 'gerant@exemple.fr' });
    const ancien = lienEnvoye(0);

    const { res, body } = await renvoyer(db);
    expect(res._status ?? 200).toBe(200);
    expect(body).toEqual({ envoyee: true });
    const nouveau = lienEnvoye(1);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).to).toBe('gerant@exemple.fr');
    expect(nouveau.jeton).not.toBe(ancien.jeton);
    expect(db.users[INVITE_ID].app_metadata).toEqual({ provider: 'email', owner_invite: { hash: sha(nouveau.jeton), expires_at: expect.any(String) } });

    expect((await valider(db, ancien.url.search)).url.pathname).toBe('/update-password');
    expect((await afficher(db, ancien.url.search)).redirige).toBe('/update-password?error=invitation');
    expect((await valider(db, nouveau.url.search)).url.pathname).toBe('/auth/confirm');
  });

  it('gérant déjà venu : 409, rien envoyé, aucun jeton posé', async () => {
    const db = fakeDb({ boxes: [{ id: 'box-new', name: 'Smart Box', owner_id: 'u' }], users: { u: { email: 'g@x.fr', invited_at: 'x', email_confirmed_at: 'y' } } });
    const { res } = await renvoyer(db);
    expect(res._status).toBe(409);
    expect(db.auth.admin.updateUserById).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('non admin ou non connecté : 403', async () => {
    expect((await renvoyer(fakeDb({ role: 'member' }))).res._status).toBe(403);
    expect((await renvoyer(fakeDb(), null)).res._status).toBe(403);
  });

  it('e-mail non parti : 502', async () => {
    const db = fakeDb();
    await creer(db, { owner_email: 'gerant@exemple.fr' });
    fetchMock.mockResolvedValue({ ok: false, status: 500 });
    expect((await renvoyer(db)).res._status).toBe(502);
  });
});

describe('POST /api/admin/boxes : plan et régime', () => {
  it('offerte, plan coach : la ligne d’une box offerte', async () => {
    const db = fakeDb();
    await creer(db, { owner_email: 'gerant@exemple.fr', plan: 'coach', regime: 'offerte' });
    expect(db.tables.box_subscriptions).toEqual([{
      box_id: 'box-new', plan_tier: 'complete', status: 'active', billing_source: 'manual',
      trial_ends_at: null, is_early_adopter: false, plan: 'coach',
    }]);
  });

  it('essai, plan coach_plus', async () => {
    const db = fakeDb({ profiles: [{ id: 'user-1' }] });
    await creer(db, { owner_id: 'user-1', plan: 'coach_plus' });
    expect(db.tables.box_subscriptions[0]).toMatchObject({ plan_tier: 'trial', status: 'trialing', plan: 'coach_plus' });
    expect(db.tables.box_subscriptions[0].billing_source).toBeUndefined();
  });

  it('offerte par un simple admin : 403, rien écrit, aucun compte créé', async () => {
    const db = fakeDb({ role: 'admin' });
    const { res } = await creer(db, { owner_email: 'gerant@exemple.fr', regime: 'offerte' });
    expect(res._status).toBe(403);
    expect(db.ops).toEqual([]);
  });

  it('offerte pour un gérant qui a déjà une box : 409 BOX_SUPPLEMENTAIRE, rien écrit', async () => {
    const db = fakeDb({ profiles: [{ id: 'user-1' }], boxes: [{ id: 'box-1', owner_id: 'user-1' }] });
    const { res, body } = await creer(db, { owner_id: 'user-1', regime: 'offerte' });
    expect(res._status).toBe(409);
    expect(body).toEqual({ error: OFFER_MESSAGES.BOX_SUPPLEMENTAIRE, code: 'BOX_SUPPLEMENTAIRE' });
    expect(db.ops).toEqual([]);
  });

  it('plan ou régime inconnus : 400, rien écrit', async () => {
    for (const extra of [{ plan: 'gold' }, { regime: 'gratuit' }]) {
      const db = fakeDb();
      const { res } = await creer(db, { owner_email: 'gerant@exemple.fr', ...extra });
      expect(res._status).toBe(400);
      expect(db.ops).toEqual([]);
    }
  });
});

describe('lib/ownerInvitation', () => {
  const NOW = new Date('2026-12-14T12:00:00Z');
  const compte = (jeton: string, extra: Record<string, unknown> = {}) => ({
    invited_at: 'x', email_confirmed_at: null,
    app_metadata: { owner_invite: nouveauJetonPour(jeton) }, ...extra,
  });
  const nouveauJetonPour = (jeton: string) => ({ hash: sha(jeton), expires_at: new Date(NOW.getTime() + INVITE_TTL_MS).toISOString() });

  it('nouveauJeton : 32 octets en base64url, empreinte SHA-256, expiration à 24 h', () => {
    const { jeton, invite } = nouveauJeton(NOW);
    expect(Buffer.from(jeton, 'base64url')).toHaveLength(32);
    expect(invite).toEqual({ hash: sha(jeton), expires_at: '2026-12-15T12:00:00.000Z' });
  });

  it('jetonValide : juste avant l’expiration oui, à l’expiration non', () => {
    const c = compte('j');
    expect(jetonValide(c, 'j', new Date(NOW.getTime() + INVITE_TTL_MS - 1))).toBe(true);
    expect(jetonValide(c, 'j', new Date(NOW.getTime() + INVITE_TTL_MS))).toBe(false);
    expect(jetonValide(c, 'k', NOW)).toBe(false);
    expect(jetonValide(compte('j', { email_confirmed_at: 'y' }), 'j', NOW)).toBe(false);
    expect(jetonValide({ invited_at: 'x', email_confirmed_at: null }, 'j', NOW)).toBe(false);
    expect(jetonValide(compte('j', { app_metadata: { owner_invite: { hash: 'abc', expires_at: 'x' } } }), 'j', NOW)).toBe(false);
  });

  it('invitationEnAttente : invité et adresse pas confirmée', () => {
    expect(invitationEnAttente({ invited_at: 'x', email_confirmed_at: null })).toBe(true);
    expect(invitationEnAttente({ invited_at: 'x', email_confirmed_at: 'y' })).toBe(false);
    expect(invitationEnAttente({ invited_at: null, email_confirmed_at: null })).toBe(false);
    expect(invitationEnAttente(null)).toBe(false);
  });

  it('lienInvitation et pseudoDepuisEmail', () => {
    expect(lienInvitation('u-1', 'a_b-c')).toBe('https://athlexapp.eu/auth/invitation-gerant?u=u-1&t=a_b-c');
    expect(pseudoDepuisEmail('Jean.Dupont+box@x.fr', () => 0.5)).toBe('jeandupontbox_i');
    expect(pseudoDepuisEmail('...@x.fr', () => 0.5)).toBe('gerant_i');
  });
});
