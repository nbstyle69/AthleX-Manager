// Route de destination (#483) : seule à décider où va un compte connecté.
//
// Verrouillé ici : chaque valeur de la base mène à son chemin ; un `next`
// accepté par le filtre passe avant la base, un `next` piégé est ignoré ; la
// valeur filtrée n'est jamais décodée ; le cookie de box active part en indice
// (et seulement s'il a la forme d'un identifiant) ; la box rendue est posée ;
// avec une session, jamais de retour vers /login.

const rpc = jest.fn();
const getUser = jest.fn();

jest.mock('@supabase/supabase-js', () => ({
  createClient: jest.fn(() => ({ rpc })),
}));

jest.mock('@/lib/supabase/server', () => ({
  ...jest.requireActual('@/lib/supabase/server'),
  getServerUser: () => getUser(),
}));

import { cookies } from 'next/headers';
import { GET } from '../../app/auth/destination/route';
import { getActiveBox } from '../../lib/supabase/server';

const SITE = 'https://athlexapp.eu';
const BOX_A = '11111111-1111-4111-8111-111111111111';
const BOX_B = '22222222-2222-4222-8222-222222222222';

type Redirect = {
  _redirect: URL;
  cookies: { get: (name: string) => { name: string; value: string } | undefined };
};

function setCookie(value?: string) {
  (cookies as jest.Mock).mockResolvedValue({
    get: (name: string) => (name === 'active_box_id' && value !== undefined ? { value } : undefined),
  });
}

function destination(destination: string, box_id: string | null = null, box_role: string | null = null) {
  rpc.mockImplementation(async (fn: string) =>
    fn === 'get_my_destination'
      ? { data: [{ destination, box_id, box_role }], error: null }
      : { data: [], error: null },
  );
}

async function call(query = '') {
  const res = (await GET({ url: `${SITE}/auth/destination${query}` } as any)) as unknown as Redirect;
  const url = new URL(res._redirect.toString());
  return { url, res, path: `${url.pathname}${url.search}` };
}

beforeEach(() => {
  jest.clearAllMocks();
  getUser.mockResolvedValue({ id: 'u1' });
  setCookie(undefined);
});

describe('GET /auth/destination : sans session', () => {
  beforeEach(() => getUser.mockResolvedValue(null));

  it('renvoie vers /login en gardant next', async () => {
    const { path } = await call('?next=%2Fcompte%3Ftab%3D1');
    expect(path).toBe('/login?next=%2Fcompte%3Ftab%3D1');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('renvoie vers /login sans next quand next est piégé', async () => {
    const { path } = await call('?next=%2F%09%2Fevil.example');
    expect(path).toBe('/login');
  });
});

describe('GET /auth/destination : chaque destination', () => {
  it.each([
    ['admin', '/admin'],
    ['manager_owner', '/'],
    ['manager_coach', '/wods'],
    ['compte', '/compte'],
  ])('%s → %s', async (value, expected) => {
    destination(value);
    const { url } = await call();
    expect(url.origin).toBe(SITE);
    expect(url.pathname).toBe(expected);
  });

  it('une valeur inconnue mène à /compte', async () => {
    destination('autre');
    expect((await call()).url.pathname).toBe('/compte');
  });

  it('pose la box rendue comme box active', async () => {
    destination('manager_owner', BOX_A, 'owner');
    const { res } = await call();
    expect(res.cookies.get('active_box_id')?.value).toBe(BOX_A);
  });

  it('ne pose aucun cookie de box sans box rendue', async () => {
    destination('compte');
    const { res } = await call();
    expect(res.cookies.get('active_box_id')).toBeUndefined();
  });
});

describe('GET /auth/destination : next', () => {
  it('un next valide passe avant la base', async () => {
    destination('manager_owner', BOX_A, 'owner');
    const { path } = await call('?next=%2Frejoindre%2Fabc%3Fx%3D1');
    expect(path).toBe('/rejoindre/abc?x=1');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('la valeur filtrée n’est jamais décodée', async () => {
    const { url } = await call(`?next=${encodeURIComponent('/a%2F%2Fevil.example')}`);
    expect(url.origin).toBe(SITE);
    expect(url.pathname).toBe('/a%2F%2Fevil.example');
  });

  it.each([
    '%2F%09%2Fevil.example',
    '%2F%2Fevil.example',
    '%2F%5Cevil.example',
    'https%3A%2F%2Fevil.example%2F',
    'javascript%3Aalert(1)',
  ])('un next piégé (%s) est ignoré : la base décide', async (raw) => {
    destination('compte');
    const { url } = await call(`?next=${raw}`);
    expect(url.origin).toBe(SITE);
    expect(url.pathname).toBe('/compte');
    expect(rpc).toHaveBeenCalledWith('get_my_destination', { p_box_hint: null });
  });
});

describe('GET /auth/destination : indice de box', () => {
  it('transmet le cookie de box active en indice', async () => {
    setCookie(BOX_B);
    destination('manager_owner', BOX_A, 'owner');
    await call();
    expect(rpc).toHaveBeenCalledWith('get_my_destination', { p_box_hint: BOX_B });
  });

  it('un cookie qui n’est pas un identifiant n’est pas transmis', async () => {
    setCookie("x' OR 1=1");
    destination('compte');
    await call();
    expect(rpc).toHaveBeenCalledWith('get_my_destination', { p_box_hint: null });
  });

  it('la box rendue l’emporte sur le cookie (gérant de A, cookie sur sa box de coach B)', async () => {
    setCookie(BOX_B);
    destination('manager_owner', BOX_A, 'owner');
    const { res } = await call();
    expect(res.cookies.get('active_box_id')?.value).toBe(BOX_A);
  });
});

describe('GET /auth/destination : pas de boucle', () => {
  it.each(['%2Flogin', '%2Flogin%2Fbox', '%2Fauth%2Fdestination', '%2Fauth%2Fdestination%3Fnext%3D%2Fx'])(
    'next=%s n’est pas suivi',
    async (raw) => {
      destination('manager_coach', BOX_A, 'coach');
      expect((await call(`?next=${raw}`)).url.pathname).toBe('/wods');
    },
  );

  it.each(['admin', 'manager_owner', 'manager_coach', 'compte', 'autre'])(
    'avec une session, %s ne mène jamais à /login',
    async (value) => {
      destination(value);
      const { url } = await call();
      expect(url.pathname.startsWith('/login')).toBe(false);
      expect(url.pathname.startsWith('/auth/')).toBe(false);
    },
  );

  it('une panne de la base mène à /compte, pas à /login', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'panne' } });
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    expect((await call()).url.pathname).toBe('/compte');
    expect(log).toHaveBeenCalled();
  });
});

describe('getActiveBox suit la box rendue par la base', () => {
  const boxes = [
    { id: BOX_B, name: 'B', my_role: 'coach' },
    { id: BOX_A, name: 'A', my_role: 'owner' },
  ];

  function rpcs(dest: { destination: string; box_id: string | null; box_role: string | null }) {
    rpc.mockImplementation(async (fn: string) =>
      fn === 'get_my_admin_boxes' ? { data: boxes, error: null } : { data: [dest], error: null },
    );
  }

  it('gérant de A, coach de B plus ancienne, cookie sur B : A', async () => {
    setCookie(BOX_B);
    rpcs({ destination: 'manager_owner', box_id: BOX_A, box_role: 'owner' });
    const box = await getActiveBox({ rpc } as any);
    expect(box?.id).toBe(BOX_A);
    expect(rpc).toHaveBeenCalledWith('get_my_destination', { p_box_hint: BOX_B });
  });

  it('sans box rendue (admin), le cookie revalidé, sinon la plus ancienne', async () => {
    setCookie(BOX_A);
    rpcs({ destination: 'admin', box_id: null, box_role: null });
    expect((await getActiveBox({ rpc } as any))?.id).toBe(BOX_A);
    setCookie(undefined);
    expect((await getActiveBox({ rpc } as any))?.id).toBe(BOX_B);
  });

  it('aucune box administrée : null, sans appeler la destination', async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    expect(await getActiveBox({ rpc } as any)).toBeNull();
    expect(rpc).not.toHaveBeenCalledWith('get_my_destination', expect.anything());
  });
});
