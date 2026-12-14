// Tests for app/api/admin/boxes/route.ts

/**
 * Creates a chainable + awaitable Supabase mock.
 * - Chaining: .insert().select().single() works (insert returns the chain)
 * - Direct await: await .insert({}) resolves to { data: thenValue, error: null }
 */
const makeChain = (overrides: Record<string, any> = {}, thenValue: any = null) => {
  const c: any = {};
  c.select      = jest.fn(() => c);
  c.insert      = jest.fn(() => c);
  c.update      = jest.fn(() => c);
  c.delete      = jest.fn(() => c);
  c.upsert      = jest.fn(() => c);
  c.eq          = jest.fn(() => c);
  c.neq         = jest.fn(() => c);
  c.in          = jest.fn(() => c);
  c.order       = jest.fn(() => c);
  // Make chain awaitable (thenable) — resolves directly when no further chaining
  c.then        = (resolve: Function) => Promise.resolve({ data: thenValue, error: null }).then(resolve as any);
  c.catch       = (reject: Function) => Promise.resolve({ data: thenValue, error: null }).catch(reject as any);
  c.single      = jest.fn().mockResolvedValue({ data: null, error: null });
  c.maybeSingle = jest.fn().mockResolvedValue({ data: null });
  Object.assign(c, overrides);
  return c;
};

const mockSupabaseChain = makeChain();

jest.mock('@/lib/supabase/server', () => ({
  createServiceClient: jest.fn(() => ({ from: jest.fn(() => makeChain()) })),
  getServerUser: jest.fn(),
  createClient: jest.fn(),
}));

import { POST } from '../../app/api/admin/boxes/route';
import { NextResponse } from 'next/server';
import { getServerUser, createServiceClient } from '@/lib/supabase/server';

const mockGetServerUser = getServerUser as jest.Mock;
const mockCreateServiceClient = createServiceClient as jest.Mock;

function makeReq(body: any): any {
  return { json: jest.fn().mockResolvedValue(body) };
}

describe('POST /api/admin/boxes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns 403 when user is not authenticated', async () => {
    mockGetServerUser.mockResolvedValueOnce(null);
    const res = await POST(makeReq({}) as any) as any;
    expect(res._status).toBe(403);
  });

  it('returns 403 when user is not admin/super_admin', async () => {
    mockGetServerUser.mockResolvedValueOnce({ id: 'user-1' });
    mockCreateServiceClient.mockReturnValueOnce({
      from: jest.fn(() => makeChain({
        single: jest.fn().mockResolvedValue({ data: { role: 'member' } }),
      })),
    });
    const res = await POST(makeReq({}) as any) as any;
    expect(res._status).toBe(403);
  });

  it('returns 400 when name is missing', async () => {
    mockGetServerUser.mockResolvedValueOnce({ id: 'admin-1' });
    mockCreateServiceClient.mockReturnValueOnce({
      from: jest.fn(() => makeChain({
        single: jest.fn().mockResolvedValue({ data: { role: 'super_admin' } }),
      })),
    });
    const res = await POST(makeReq({ owner_id: 'user-1', invite_code: 'ABC123' }) as any) as any;
    expect(res._status).toBe(400);
  });

  it('returns 400 when owner_id is missing', async () => {
    mockGetServerUser.mockResolvedValueOnce({ id: 'admin-1' });
    mockCreateServiceClient.mockReturnValueOnce({
      from: jest.fn(() => makeChain({
        single: jest.fn().mockResolvedValue({ data: { role: 'super_admin' } }),
      })),
    });
    const res = await POST(makeReq({ name: 'My Box', invite_code: 'ABC123' }) as any) as any;
    expect(res._status).toBe(400);
  });

  it('returns 400 when invite_code is missing', async () => {
    mockGetServerUser.mockResolvedValueOnce({ id: 'admin-1' });
    mockCreateServiceClient.mockReturnValueOnce({
      from: jest.fn(() => makeChain({
        single: jest.fn().mockResolvedValue({ data: { role: 'super_admin' } }),
      })),
    });
    const res = await POST(makeReq({ name: 'My Box', owner_id: 'user-1' }) as any) as any;
    expect(res._status).toBe(400);
  });

  it('returns 200 with box data on success', async () => {
    const boxData = { id: 'box-1', name: 'CrossFit Nord', owner_id: 'user-1' };
    mockGetServerUser.mockResolvedValueOnce({ id: 'admin-1' });
    // 1st call: checkAdmin() — profile role check
    mockCreateServiceClient.mockReturnValueOnce({
      from: jest.fn(() => makeChain({
        single: jest.fn().mockResolvedValue({ data: { role: 'super_admin' } }),
      })),
    });
    // 2nd call: POST body — boxes.insert().select().single() + box_members.insert()
    mockCreateServiceClient.mockReturnValueOnce({
      from: jest.fn(() => makeChain({
        single: jest.fn().mockResolvedValue({ data: boxData, error: null }),
      }, null /* thenValue for direct await */)),
    });

    const res = await POST(makeReq({
      name: 'CrossFit Nord',
      owner_id: 'user-1',
      invite_code: 'NORD01',
      description: 'Box in the north',
      city: 'Lille',
    }) as any);

    expect(NextResponse.json).toHaveBeenCalled();
    expect((res as any)._status).not.toBe(400);
    expect((res as any)._status).not.toBe(403);
  });

  it('returns 500 when Supabase insert fails', async () => {
    mockGetServerUser.mockResolvedValueOnce({ id: 'admin-1' });
    mockCreateServiceClient.mockReturnValueOnce({
      from: jest.fn(() => makeChain({
        single: jest.fn().mockResolvedValue({ data: { role: 'admin' } }),
      })),
    });
    // Make single() return an error to trigger the 500 path
    mockCreateServiceClient.mockReturnValueOnce({
      from: jest.fn(() => makeChain({
        single: jest.fn().mockResolvedValue({ data: null, error: { message: 'DB error' } }),
      })),
    });

    const res = await POST(makeReq({
      name: 'Box', owner_id: 'u1', invite_code: 'CODE1',
    }) as any) as any;
    expect(res._status).toBe(500);
  });
});

// #513 — la box créée depuis /admin reçoit sa ligne d'essai, et rien ne reste
// si l'une des écritures échoue. Fausse base en mémoire : chaque table garde
// ses lignes, et `ops` trace l'ordre des écritures.
describe('POST /api/admin/boxes — ligne d\'essai (#513)', () => {
  type Fail = Partial<Record<'box_members.insert' | 'box_subscriptions.insert' | 'box_members.delete' | 'boxes.delete', { code: string }>>;

  function fakeDb(fail: Fail = {}) {
    const tables: Record<string, any[]> = { boxes: [], box_members: [], box_subscriptions: [] };
    const ops: string[] = [];
    const from = (table: string) => {
      const q: any = {};
      let op = '';
      let row: any = null;
      const filters: [string, any][] = [];
      q.insert = (r: any) => { op = 'insert'; row = r; return q; };
      q.delete = () => { op = 'delete'; return q; };
      q.select = () => q;
      q.eq = (col: string, val: any) => { filters.push([col, val]); return q; };
      const run = () => {
        const key = `${table}.${op}` as keyof Fail;
        ops.push(key);
        if (fail[key]) return { data: null, error: fail[key] };
        if (op === 'insert') {
          const saved = table === 'boxes' ? { id: 'box-513', ...row } : row;
          tables[table].push(saved);
          return { data: saved, error: null };
        }
        tables[table] = tables[table].filter(r => !filters.every(([c, v]) => r[c] === v));
        return { data: null, error: null };
      };
      q.single = async () => run();
      q.then = (resolve: any, reject: any) => Promise.resolve(run()).then(resolve, reject);
      return q;
    };
    return { tables, ops, client: { from } };
  }

  async function post(db: ReturnType<typeof fakeDb>) {
    mockGetServerUser.mockResolvedValueOnce({ id: 'admin-1' });
    mockCreateServiceClient.mockReturnValueOnce({
      from: jest.fn(() => makeChain({ single: jest.fn().mockResolvedValue({ data: { role: 'super_admin' } }) })),
    });
    mockCreateServiceClient.mockReturnValueOnce(db.client);
    const res = await POST(makeReq({ name: 'Box jetable', owner_id: 'user-1', invite_code: 'JET513' }) as any) as any;
    const body = (NextResponse.json as jest.Mock).mock.calls.at(-1)![0];
    return { res, body };
  }

  let errorSpy: jest.SpyInstance;
  beforeEach(() => {
    jest.clearAllMocks();
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => errorSpy.mockRestore());

  it("écrit la ligne d'essai de create-box : trial, trialing, TRIAL_DAYS, plan par défaut", async () => {
    const { TRIAL_DAYS, DEFAULT_PLAN } = jest.requireActual('@/lib/plans');
    const db = fakeDb();
    const before = Date.now();
    const { res } = await post(db);
    const after = Date.now();

    expect(res._status ?? 200).toBe(200);
    expect(db.tables.box_subscriptions).toHaveLength(1);
    const sub = db.tables.box_subscriptions[0];
    expect(sub).toEqual({
      box_id: 'box-513',
      plan_tier: 'trial',
      status: 'trialing',
      trial_ends_at: expect.any(String),
      is_early_adopter: false,
      plan: DEFAULT_PLAN,
    });
    expect(DEFAULT_PLAN).toBe('box');
    const day = 24 * 60 * 60 * 1000;
    const ends = Date.parse(sub.trial_ends_at);
    expect(ends).toBeGreaterThanOrEqual(before + TRIAL_DAYS * day);
    expect(ends).toBeLessThanOrEqual(after + TRIAL_DAYS * day);
    expect(db.tables.box_members).toEqual([{ box_id: 'box-513', member_id: 'user-1', status: 'active' }]);
  });

  it('échec de box_subscriptions : box_members puis la box sont supprimés, 500, rien ne reste', async () => {
    const db = fakeDb({ 'box_subscriptions.insert': { code: '23514' } });
    const { res, body } = await post(db);

    expect(res._status).toBe(500);
    expect(body).toEqual({ error: "La création de la box a échoué. Rien n'a été créé : réessaie." });
    expect(db.ops).toEqual([
      'boxes.insert', 'box_members.insert', 'box_subscriptions.insert', 'box_members.delete', 'boxes.delete',
    ]);
    expect(db.tables).toEqual({ boxes: [], box_members: [], box_subscriptions: [] });
    expect(errorSpy).toHaveBeenCalledWith('admin-boxes error', JSON.stringify({
      etape: 'box_subscriptions.insert', code: '23514', box_id: 'box-513',
    }));
  });

  it('échec de box_members : même compensation, aucune ligne d\'essai tentée', async () => {
    const db = fakeDb({ 'box_members.insert': { code: '23505' } });
    const { res } = await post(db);

    expect(res._status).toBe(500);
    expect(db.ops).toEqual(['boxes.insert', 'box_members.insert', 'box_members.delete', 'boxes.delete']);
    expect(db.tables).toEqual({ boxes: [], box_members: [], box_subscriptions: [] });
    expect(errorSpy).toHaveBeenCalledWith('admin-boxes error', JSON.stringify({
      etape: 'box_members.insert', code: '23505', box_id: 'box-513',
    }));
  });

  it('échec de la suppression : journal box_orpheline et référence dans la réponse', async () => {
    const db = fakeDb({ 'box_subscriptions.insert': { code: '23514' }, 'boxes.delete': { code: '42501' } });
    const { res, body } = await post(db);

    expect(res._status).toBe(500);
    expect(body.box_orpheline).toBe('box-513');
    expect(body.error).toContain('box-513');
    expect(errorSpy).toHaveBeenCalledWith('admin-boxes error', JSON.stringify({
      etape: 'boxes.delete_compensation', code: '42501', box_orpheline: 'box-513',
    }));
  });

  it('échec de la suppression des membres : la box est signalée orpheline', async () => {
    const db = fakeDb({ 'box_subscriptions.insert': { code: '23514' }, 'box_members.delete': { code: '42501' } });
    const { res, body } = await post(db);

    expect(res._status).toBe(500);
    expect(body.box_orpheline).toBe('box-513');
    expect(errorSpy).toHaveBeenCalledWith('admin-boxes error', JSON.stringify({
      etape: 'box_members.delete_compensation', code: '42501', box_orpheline: 'box-513',
    }));
  });
});
