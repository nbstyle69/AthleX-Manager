// Déconnexion du site : la session serveur (cookies httpOnly) tombe toujours,
// quelle que soit la barre d'où l'on se déconnecte.
//
// Constaté en local avant correction (#484) : depuis la barre du Manager ou de
// l'admin, `sb-access-token` et `sb-refresh-token` restaient posés après
// « Déconnexion » ; le JavaScript de la page ne peut pas les effacer.

import { readFileSync } from 'fs';
import { join } from 'path';

// Une vraie `Response` (Node) : la route ajoute ses Set-Cookie par `headers.append`.
jest.mock('next/server', () => ({
  NextResponse: {
    json: (data: unknown, init?: ResponseInit) =>
      new Response(JSON.stringify(data), { ...init, headers: { 'content-type': 'application/json' } }),
  },
}));

const signOut = jest.fn();
jest.mock('@/lib/supabase/client', () => ({
  createClient: () => ({ auth: { signOut } }),
}));

import { POST as clearSession } from '@/app/api/auth/clear-session/route';
import { logout } from '@/lib/auth/logout';

describe('POST /api/auth/clear-session', () => {
  it('efface les deux cookies de session du serveur', async () => {
    const sansCookie = { cookies: { get: () => undefined } } as any;
    const res = (await clearSession(sansCookie)) as unknown as Response;
    const cookies = res.headers.getSetCookie();

    for (const name of ['sb-access-token', 'sb-refresh-token']) {
      const c = cookies.find((v) => v.startsWith(`${name}=`));
      expect(c).toBeDefined();
      expect(c).toMatch(new RegExp(`^${name}=;`));
      expect(c).toMatch(/Max-Age=0/);
      expect(c).toMatch(/Path=\//);
      expect(c).toMatch(/HttpOnly/);
    }
  });
});

describe('logout()', () => {
  const fetchMock = jest.fn();
  const order: string[] = [];

  beforeEach(() => {
    order.length = 0;
    signOut.mockReset().mockImplementation(async () => { order.push('navigateur'); });
    fetchMock.mockReset().mockImplementation(async (url: string, init?: RequestInit) => {
      order.push(`${init?.method ?? 'GET'} ${url}`);
      return new Response('{"ok":true}');
    });
    (globalThis as any).fetch = fetchMock;
    (globalThis as any).window = { location: { href: '/wods' } };
  });

  it('ferme la session du navigateur, puis celle du serveur, puis recharge /login', async () => {
    await logout();
    expect(order).toEqual(['navigateur', 'POST /api/auth/clear-session']);
    expect((globalThis as any).window.location.href).toBe('/login');
  });

  it('efface la session serveur même si la fermeture côté navigateur échoue', async () => {
    signOut.mockRejectedValue(new Error('réseau'));
    await logout();
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/clear-session', { method: 'POST' });
    expect((globalThis as any).window.location.href).toBe('/login');
  });

  it('va sur /login même si la route serveur ne répond pas', async () => {
    fetchMock.mockRejectedValue(new Error('réseau'));
    await expect(logout()).resolves.toBeUndefined();
    expect((globalThis as any).window.location.href).toBe('/login');
  });
});

describe('toutes les déconnexions passent par logout()', () => {
  const ROOT = join(__dirname, '..', '..');
  it.each([
    'components/layout/Sidebar.tsx',
    'components/layout/AdminSidebar.tsx',
    'app/compte/LogoutButton.tsx',
  ])('%s', (file) => {
    const src = readFileSync(join(ROOT, file), 'utf8');
    expect(src).toMatch(/import \{ logout \} from '@\/lib\/auth\/logout';/);
    expect(src).not.toMatch(/auth\.signOut\(/);
    expect(src).not.toMatch(/document\.cookie/);
  });
});
