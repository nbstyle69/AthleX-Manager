import fs from 'fs';
import path from 'path';
import { getMyBox } from '@/lib/getMyBox';
import { destinationHref, destinationPath, DESTINATION_PATH } from '@/lib/auth/destination';

/**
 * #483 : la règle « où va ce compte » vit dans la base. Le site gardait quatre
 * copies (formulaire de connexion, accueil de /compte, logo des pages
 * publiques, garde admin du Manager) et un `redirect('/wods')` : aucune ne doit
 * revenir.
 */
const read = (...p: string[]) => fs.readFileSync(path.join(process.cwd(), ...p), 'utf8');

describe('une seule table destination → chemin', () => {
  it('chaque destination a son chemin', () => {
    expect(DESTINATION_PATH).toEqual({
      admin: '/admin',
      manager_owner: '/',
      manager_coach: '/wods',
      compte: '/compte',
    });
    expect(destinationPath('toString')).toBe('/compte');
  });

  it('le lien transmet next tel quel, une seule fois encodé', () => {
    expect(destinationHref(null)).toBe('/auth/destination');
    expect(destinationHref('/rejoindre/abc?x=1')).toBe('/auth/destination?next=%2Frejoindre%2Fabc%3Fx%3D1');
  });
});

describe('aucune copie de la règle côté site', () => {
  it('le formulaire de connexion passe par la route de destination', () => {
    const src = read('app', '(auth)', 'login', 'LoginForm.tsx');
    expect(src).toContain("destinationHref(params.get('next'))");
    expect(src).not.toMatch(/get_my_admin_boxes|super_admin|from\('profiles'\)/);
  });

  it('le Manager ne relit plus le rôle du profil pour renvoyer vers /admin', () => {
    const src = read('app', '(dashboard)', 'layout.tsx');
    expect(src).not.toMatch(/super_admin|profile\?\.role/);
    expect(src).toContain('getMyDestination()');
  });

  it('le tableau de bord ne code plus la page du coach', () => {
    expect(read('app', '(dashboard)', 'page.tsx')).not.toContain("redirect('/wods')");
  });

  it('les liens d’accueil ne recalculent plus le titre', () => {
    expect(read('app', 'compte', 'layout.tsx')).not.toContain('resolveHomeHref');
    expect(read('lib', 'useHomeHref.ts')).not.toContain('get_my_admin_boxes');
    expect(read('lib', 'supabase', 'server.ts')).not.toContain('resolveHomeHref');
  });
});

describe('getMyBox (client) suit la box rendue par la base', () => {
  const A = '11111111-1111-4111-8111-111111111111';
  const B = '22222222-2222-4222-8222-222222222222';

  afterEach(() => {
    delete (global as any).document;
  });

  it('gérant de A, cookie sur sa box de coach B : A, cookie transmis en indice', async () => {
    (global as any).document = { cookie: `active_box_id=${B}` };
    const rpc = jest.fn(async (fn: string) =>
      fn === 'get_my_destination'
        ? { data: [{ destination: 'manager_owner', box_id: A, box_role: 'owner' }], error: null }
        : { data: [{ id: B, my_role: 'coach' }, { id: A, my_role: 'owner' }], error: null },
    );
    expect(await getMyBox({ rpc } as any)).toEqual({ id: A, my_role: 'owner' });
    expect(rpc).toHaveBeenCalledWith('get_my_destination', { p_box_hint: B });
  });

  it('sans box rendue : le cookie revalidé, sinon la plus ancienne ; aucune box : null', async () => {
    (global as any).document = { cookie: `active_box_id=${A}` };
    const boxes = [{ id: B, my_role: 'owner' }, { id: A, my_role: 'owner' }];
    const rpc = jest.fn(async (fn: string) =>
      fn === 'get_my_destination'
        ? { data: [{ destination: 'admin', box_id: null, box_role: null }], error: null }
        : { data: boxes, error: null },
    );
    expect((await getMyBox({ rpc } as any))?.id).toBe(A);
    boxes.length = 0;
    expect(await getMyBox({ rpc } as any)).toBeNull();
  });

  it('une panne de la base n’est pas « aucune box »', async () => {
    const rpc = jest.fn(async () => ({ data: null, error: { message: 'panne' } }));
    await expect(getMyBox({ rpc } as any)).rejects.toThrow('get_my_destination');
  });
});
