// Déconnexion côté serveur : la session GoTrue du cookie est révoquée (elle
// seule), puis les cookies sont effacés — dans tous les cas.
//
// Constaté sur une pile Supabase locale (#484) : quand la session du
// navigateur avait déjà disparu, la déconnexion effaçait les cookies mais la
// session restait ouverte côté GoTrue.

jest.mock('next/server', () => ({
  NextResponse: {
    json: (data: unknown, init?: ResponseInit) =>
      new Response(JSON.stringify(data), { ...init, headers: { 'content-type': 'application/json' } }),
  },
}));

import { POST } from '@/app/api/auth/clear-session/route';

const JETON = 'jeton-de-session-a-ne-jamais-montrer';
const GOTRUE = 'https://exemple.supabase.co';

function requete(jeton?: string): any {
  return { cookies: { get: (name: string) => (name === 'sb-access-token' && jeton ? { name, value: jeton } : undefined) } };
}

const fetchMock = jest.fn();
let journaux: string[] = [];

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = GOTRUE;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'cle-publique';
  fetchMock.mockReset().mockResolvedValue(new Response(null, { status: 204 }));
  (globalThis as any).fetch = fetchMock;
  journaux = [];
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    jest.spyOn(console, m).mockImplementation((...args: unknown[]) => {
      journaux.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    });
  }
});

afterEach(() => {
  jest.restoreAllMocks();
});

async function appeler(jeton?: string) {
  const res = (await POST(requete(jeton))) as unknown as Response;
  return { res, corps: await res.text(), cookies: res.headers.getSetCookie() };
}

function cookiesEffaces(cookies: string[]) {
  for (const name of ['sb-access-token', 'sb-refresh-token']) {
    const c = cookies.find((v) => v.startsWith(`${name}=`));
    expect(c).toMatch(new RegExp(`^${name}=;`));
    expect(c).toMatch(/Max-Age=0/);
  }
}

describe('POST /api/auth/clear-session', () => {
  it('jeton présent : révoque cette session seulement, avec ce jeton, puis efface les cookies', async () => {
    const { res, corps, cookies } = await appeler(JETON);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe(`${GOTRUE}/auth/v1/logout`);
    expect(u.searchParams.get('scope')).toBe('local');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe(`Bearer ${JETON}`);
    expect(init.headers.apikey).toBe('cle-publique');

    expect(res.status).toBe(200);
    expect(JSON.parse(corps)).toEqual({ ok: true });
    cookiesEffaces(cookies);
  });

  it('jeton absent : aucun appel à GoTrue, cookies effacés', async () => {
    const { res, cookies } = await appeler();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.status).toBe(200);
    cookiesEffaces(cookies);
  });

  it.each([401, 403, 500])('révocation refusée (%i) : cookies effacés, réponse ok', async (status) => {
    fetchMock.mockResolvedValue(new Response('{}', { status }));
    const { res, corps, cookies } = await appeler(JETON);
    expect(res.status).toBe(200);
    expect(JSON.parse(corps)).toEqual({ ok: true });
    cookiesEffaces(cookies);
  });

  it('GoTrue injoignable : cookies effacés, réponse ok', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));
    const { res, corps, cookies } = await appeler(JETON);
    expect(res.status).toBe(200);
    expect(JSON.parse(corps)).toEqual({ ok: true });
    cookiesEffaces(cookies);
  });

  it('GoTrue qui ne répond pas : abandon au bout du délai, cookies effacés', async () => {
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const debut = Date.now();
    const { res, cookies } = await appeler(JETON);
    expect(Date.now() - debut).toBeLessThan(4500);
    expect(res.status).toBe(200);
    cookiesEffaces(cookies);
  }, 8000);

  it.each([
    ['refus', () => fetchMock.mockResolvedValue(new Response('{}', { status: 403 })), 'révocation refusée'],
    ['panne', () => fetchMock.mockRejectedValue(new Error('ECONNREFUSED')), 'GoTrue injoignable'],
  ])('%s : un avertissement est journalisé', async (_nom, preparer, message) => {
    preparer();
    await appeler(JETON);
    expect(journaux.some((l) => l.includes(message))).toBe(true);
  });

  it.each([
    ['succès', () => {}],
    ['refus', () => fetchMock.mockResolvedValue(new Response('{}', { status: 403 }))],
    ['panne', () => fetchMock.mockRejectedValue(new Error(`boom ${JETON}`))],
  ])('le jeton n’apparaît ni dans la réponse ni dans les journaux (%s)', async (_nom, preparer) => {
    preparer();
    const { corps, cookies } = await appeler(JETON);
    expect(corps).not.toContain(JETON);
    expect(cookies.join('\n')).not.toContain(JETON);
    expect(journaux.join('\n')).not.toContain(JETON);
  });
});
