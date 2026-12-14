// Box créée depuis /admin pour un gérant sans compte : invitation par e-mail,
// plan et régime (essai / offerte). Routes POST /api/admin/boxes et
// POST /api/admin/boxes/[id]/invitation ; lib/ownerInvitation.ts.

jest.mock('@/lib/supabase/server', () => ({
  createServiceClient: jest.fn(),
  getServerUser: jest.fn(),
  createClient: jest.fn(),
}));

import { POST } from '../../app/api/admin/boxes/route';
import { POST as RENVOYER } from '../../app/api/admin/boxes/[id]/invitation/route';
import { NextResponse } from 'next/server';
import { getServerUser, createServiceClient } from '@/lib/supabase/server';
import { invitationEnAttente, lienInvitation, motifExact, pseudoDepuisEmail } from '@/lib/ownerInvitation';
import { OFFER_MESSAGES } from '@/lib/boxOffer';

const mockGetServerUser = getServerUser as jest.Mock;
const mockCreateServiceClient = createServiceClient as jest.Mock;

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
    q.delete = () => { op = 'delete'; return q; };
    q.select = () => q;
    q.limit = () => q;
    q.eq = (c: string, v: any) => { filters.push((r) => r[c] === v); return q; };
    // ILIKE de PostgreSQL : `_` et `%` sont des jokers, `\\` échappe le caractère suivant.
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
    const id = existing?.[0] ?? 'user-invite';
    if (!existing) {
      users[id] = { email, invited_at: '2026-12-14T15:00:00Z', email_confirmed_at: null };
      if (options?.data?.username) tables.profiles.push({ id, email, username: options.data.username, role: 'member' });
    }
    ops.push('auth.generateLink');
    return { data: { user: { id }, properties: { hashed_token: `hash-${id}` } }, error: null };
  });
  const auth = { admin: {
    generateLink,
    getUserById: jest.fn(async (id: string) => ({ data: { user: users[id] ? { id, ...users[id] } : null }, error: null })),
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
  it('e-mail sans compte : compte invité, box, essai, e-mail avec le lien /auth/confirm', async () => {
    const db = fakeDb();
    const { res, body } = await creer(db, { owner_email: ' Gerant@Exemple.fr ' });

    expect(res._status ?? 200).toBe(200);
    expect(db.auth.admin.generateLink).toHaveBeenCalledWith({
      type: 'invite', email: 'gerant@exemple.fr', options: { data: { username: expect.stringMatching(/^gerant_[a-z0-9]{1,4}$/) } },
    });
    expect(db.tables.boxes[0].owner_id).toBe('user-invite');
    expect(db.tables.box_members).toEqual([{ box_id: 'box-new', member_id: 'user-invite', status: 'active' }]);
    expect(db.tables.box_subscriptions[0]).toMatchObject({ plan_tier: 'trial', status: 'trialing', plan: 'box' });
    expect(body.invitation).toEqual({ envoyee: true });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.resend.com/emails');
    const mail = JSON.parse(init.body);
    expect(mail.to).toBe('gerant@exemple.fr');
    expect(mail.html).toContain(lienInvitation('hash-user-invite').replace(/&/g, '&amp;'));
    expect(lienInvitation('h')).toMatch(/\/auth\/confirm\?token_hash=h&type=invite&next=%2Fupdate-password$/);
  });

  it('e-mail d’un compte existant : ce compte, aucune invitation', async () => {
    const db = fakeDb({ profiles: [{ id: 'user-1', email: 'steeve@exemple.fr' }] });
    const { body } = await creer(db, { owner_email: 'STEEVE@exemple.fr' });

    expect(db.auth.admin.generateLink).not.toHaveBeenCalled();
    expect(db.tables.boxes[0].owner_id).toBe('user-1');
    expect(body.invitation).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('un `_` de l’e-mail n’est pas un joker : un autre compte ne répond pas', async () => {
    const db = fakeDb({ profiles: [{ id: 'user-x', email: 'aXb@exemple.fr' }] });
    await creer(db, { owner_email: 'a_b@exemple.fr' });
    expect(db.tables.boxes[0].owner_id).toBe('user-invite');
    expect(motifExact('a_b%c\\d')).toBe('a\\_b\\%c\\\\d');
  });

  it('échec de la ligne d’abonnement : box retirée, puis le compte invité supprimé', async () => {
    const db = fakeDb({ fail: { 'box_subscriptions.insert': { code: '23514' } } });
    const { res } = await creer(db, { owner_email: 'gerant@exemple.fr' });

    expect(res._status).toBe(500);
    expect(db.ops).toEqual([
      'auth.generateLink', 'boxes.insert', 'box_members.insert', 'box_subscriptions.insert',
      'box_members.delete', 'boxes.delete', 'auth.deleteUser',
    ]);
    expect(db.users).toEqual({});
    expect(db.tables.boxes).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('échec de la box elle-même : le compte invité est supprimé', async () => {
    const db = fakeDb({ fail: { 'boxes.insert': { code: '23505' } } });
    const { res } = await creer(db, { owner_email: 'gerant@exemple.fr' });
    expect(res._status).toBe(500);
    expect(db.ops).toEqual(['auth.generateLink', 'boxes.insert', 'auth.deleteUser']);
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

describe('POST /api/admin/boxes/[id]/invitation', () => {
  async function renvoyer(db: ReturnType<typeof fakeDb>, userId: string | null = 'admin-1') {
    mockGetServerUser.mockResolvedValue(userId ? { id: userId } : null);
    mockCreateServiceClient.mockReturnValue(db.client);
    const res = await RENVOYER({} as any, { params: Promise.resolve({ id: 'box-1' }) }) as any;
    return { res, body: (NextResponse.json as jest.Mock).mock.calls.at(-1)![0] };
  }
  const BOX = { id: 'box-1', name: 'Smart Box', owner_id: 'user-invite' };

  it('gérant jamais venu : nouveau lien, e-mail à l’adresse lue chez auth', async () => {
    const db = fakeDb({ boxes: [BOX], users: { 'user-invite': { email: 'gerant@exemple.fr', invited_at: 'x', email_confirmed_at: null } } });
    const { res, body } = await renvoyer(db);
    expect(res._status ?? 200).toBe(200);
    expect(body).toEqual({ envoyee: true });
    expect(db.auth.admin.generateLink).toHaveBeenCalledWith({ type: 'invite', email: 'gerant@exemple.fr' });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).to).toBe('gerant@exemple.fr');
  });

  it('gérant déjà venu : 409, rien envoyé', async () => {
    const db = fakeDb({ boxes: [BOX], users: { 'user-invite': { email: 'gerant@exemple.fr', invited_at: 'x', email_confirmed_at: 'y' } } });
    const { res } = await renvoyer(db);
    expect(res._status).toBe(409);
    expect(db.auth.admin.generateLink).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('non admin ou non connecté : 403', async () => {
    const db = fakeDb({ role: 'member', boxes: [BOX] });
    expect((await renvoyer(db)).res._status).toBe(403);
    expect((await renvoyer(fakeDb(), null)).res._status).toBe(403);
  });

  it('e-mail non parti : 502', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500 });
    const db = fakeDb({ boxes: [BOX], users: { 'user-invite': { email: 'gerant@exemple.fr', invited_at: 'x', email_confirmed_at: null } } });
    expect((await renvoyer(db)).res._status).toBe(502);
  });
});

describe('lib/ownerInvitation', () => {
  it('invitationEnAttente : invité et adresse pas confirmée', () => {
    expect(invitationEnAttente({ invited_at: 'x', email_confirmed_at: null })).toBe(true);
    expect(invitationEnAttente({ invited_at: 'x', email_confirmed_at: 'y' })).toBe(false);
    expect(invitationEnAttente({ invited_at: null, email_confirmed_at: null })).toBe(false);
    expect(invitationEnAttente(null)).toBe(false);
  });

  it('pseudoDepuisEmail : partie locale nettoyée, suffixe', () => {
    expect(pseudoDepuisEmail('Jean.Dupont+box@x.fr', () => 0.5)).toBe('jeandupontbox_i');
    expect(pseudoDepuisEmail('...@x.fr', () => 0.5)).toBe('gerant_i');
  });
});
