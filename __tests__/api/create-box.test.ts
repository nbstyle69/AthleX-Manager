// Tests pour app/api/create-box/route.ts — issue #342.
//
// Le défaut corrigé : un e-mail déjà connu, avec le bon mot de passe, faisait
// que la route se connectait, créait une box, et basculait le profil en
// gérant. Un athlète est devenu gérant sans l'avoir demandé.

/** Chaîne PostgREST minimale : chaque table rend le résultat qu'on lui donne. */
const makeChain = (result: any = { data: null, error: null }) => {
  const c: any = {};
  for (const m of ['select', 'insert', 'update', 'upsert', 'delete', 'eq', 'ilike', 'limit']) c[m] = jest.fn(() => c);
  c.single = jest.fn().mockResolvedValue(result);
  c.maybeSingle = jest.fn().mockResolvedValue(result);
  c.then = (resolve: Function) => Promise.resolve(result).then(resolve as any);
  return c;
};

const mockCreateUser = jest.fn();
const mockSignIn = jest.fn();
const mockRpc = jest.fn();
const tables: Record<string, any> = {};
const mockFrom = jest.fn((table: string) => tables[table] ?? makeChain());

jest.mock('@supabase/supabase-js', () => ({
  createClient: jest.fn(() => ({
    from: mockFrom,
    rpc: mockRpc,
    auth: { admin: { createUser: mockCreateUser }, signInWithPassword: mockSignIn },
  })),
}));
jest.mock('@/lib/supabase/server', () => ({ getServerUser: jest.fn() }));
jest.mock('@/lib/trialRateLimit', () => ({
  clientIp: () => '127.0.0.1',
  takeToken: jest.fn(() => ({ allowed: true })),
}));

import { POST } from '../../app/api/create-box/route';
import { getServerUser } from '@/lib/supabase/server';
import { takeToken } from '@/lib/trialRateLimit';

const mockGetServerUser = getServerUser as jest.Mock;
const req = (body: any): any => ({ json: jest.fn().mockResolvedValue(body), headers: new Map() });

const BOX = { box_name: 'Crossfit lyon', box_address: '' };
const EXISTANT = 'chachou@test.local';

function profils(existe: boolean) {
  tables.profiles = makeChain({ data: existe ? { id: 'u-existant' } : null, error: null });
}

beforeEach(() => {
  jest.clearAllMocks();
  for (const k of Object.keys(tables)) delete tables[k];
  tables.boxes = makeChain({ data: null, error: null });
  tables.box_subscriptions = makeChain();
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://ref.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-de-test';
});

describe('mode check — l’e-mail est vérifié dès la première étape', () => {
  it('dit qu’un compte existe, sans rien écrire', async () => {
    profils(true);
    const res: any = await POST(req({ mode: 'check', email: EXISTANT }));
    const body = await res.json();
    expect(res._status ?? 200).toBe(200);
    expect(body.exists).toBe(true);
    expect(mockCreateUser).not.toHaveBeenCalled();
    expect(tables.boxes.insert).not.toHaveBeenCalled();
  });

  it('dit qu’aucun compte n’existe', async () => {
    profils(false);
    const res: any = await POST(req({ mode: 'check', email: 'neuf@test.local' }));
    expect((await res.json()).exists).toBe(false);
  });

  it('est borné en débit', async () => {
    (takeToken as jest.Mock).mockReturnValueOnce({ allowed: false, retryAfterSeconds: 60 });
    const res: any = await POST(req({ mode: 'check', email: EXISTANT }));
    expect(res._status).toBe(429);
    expect(mockFrom).not.toHaveBeenCalledWith('profiles');
  });
});

describe('mode signup — un compte existant ne crée ni box ni rôle', () => {
  it('refuse un e-mail connu AVANT toute création, avec le message explicite', async () => {
    profils(true);
    const res: any = await POST(req({ mode: 'signup', email: EXISTANT, password: 'le-bon-mot-de-passe', ...BOX }));
    const body = await res.json();

    expect(res._status).toBe(409);
    expect(body.error).toBe('Un compte existe déjà avec cet e-mail. Connecte-toi, puis crée ta box depuis ton compte.');
    expect(body.account_exists).toBe(true);
    // Ni tentative de connexion, ni compte, ni box, ni rôle.
    expect(mockSignIn).not.toHaveBeenCalled();
    expect(mockCreateUser).not.toHaveBeenCalled();
    expect(tables.boxes.insert).not.toHaveBeenCalled();
    expect(tables.profiles.update).not.toHaveBeenCalled();
  });

  it('refuse aussi si seul le compte auth existe, sans repli sur la connexion', async () => {
    profils(false);
    mockCreateUser.mockResolvedValue({ data: null, error: { message: 'User already registered' } });
    const res: any = await POST(req({ mode: 'signup', email: EXISTANT, password: 'x-y-z-1', ...BOX }));
    expect(res._status).toBe(409);
    expect(mockSignIn).not.toHaveBeenCalled();
    expect(tables.boxes.insert).not.toHaveBeenCalled();
  });

  it('un compte neuf suit le tunnel : compte, profil, box, rôle', async () => {
    mockCreateUser.mockResolvedValue({ data: { user: { id: 'u-neuf' } }, error: null });
    // `profiles` répond deux fois : d'abord « aucun compte » (contrôle
    // d'existence), puis le profil créé (boucle d'attente avant la box).
    tables.profiles = makeChain({ data: { id: 'u-neuf' }, error: null });
    tables.profiles.maybeSingle = jest.fn()
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValue({ data: { id: 'u-neuf' }, error: null });
    tables.boxes = makeChain({ data: { id: 'box-neuve' }, error: null });

    const res: any = await POST(req({ mode: 'signup', email: 'neuf@test.local', password: 'x-y-z-1', ...BOX }));
    const body = await res.json();

    expect(res._status ?? 200).toBe(200);
    expect(body.box_id).toBe('box-neuve');
    expect(mockCreateUser).toHaveBeenCalledTimes(1);
    expect(tables.boxes.insert).toHaveBeenCalledWith(expect.objectContaining({ owner_id: 'u-neuf', name: 'Crossfit lyon' }));
    expect(tables.profiles.update).toHaveBeenCalledWith({ role: 'box_owner' });
  }, 10000);
});

describe('mode login — ne crée plus rien', () => {
  it('refuse avec le message explicite, sans se connecter', async () => {
    const res: any = await POST(req({ mode: 'login', email: EXISTANT, password: 'le-bon-mot-de-passe', ...BOX }));
    expect(res._status).toBe(409);
    expect(mockSignIn).not.toHaveBeenCalled();
    expect(tables.boxes.insert).not.toHaveBeenCalled();
  });
});

describe('mode existing_account — l’intention est la session, pas un champ', () => {
  it('refuse sans session', async () => {
    mockGetServerUser.mockResolvedValue(null);
    const res: any = await POST(req({ mode: 'existing_account', ...BOX }));
    expect(res._status).toBe(401);
    expect(tables.boxes.insert).not.toHaveBeenCalled();
  });

  it('ignore e-mail et mot de passe du corps : seule la session compte', async () => {
    mockGetServerUser.mockResolvedValue({ id: 'u-athlete', email: 'athlete@test.local' });
    tables.boxes = makeChain({ data: null, error: null });
    const boxesInsert = makeChain({ data: { id: 'box-athlete' }, error: null });
    tables.boxes.insert = jest.fn(() => boxesInsert);
    tables.profiles = makeChain();

    const res: any = await POST(req({ mode: 'existing_account', email: 'autre@test.local', password: 'p', ...BOX }));
    const body = await res.json();

    expect(mockSignIn).not.toHaveBeenCalled();
    expect(body.box_id).toBe('box-athlete');
    expect(tables.boxes.insert).toHaveBeenCalledWith(expect.objectContaining({ owner_id: 'u-athlete' }));
    expect(tables.profiles.update).toHaveBeenCalledWith({ role: 'box_owner' });
  });

  it('un compte qui possède déjà une box y est renvoyé, sans en créer une deuxième', async () => {
    mockGetServerUser.mockResolvedValue({ id: 'u-gerant' });
    tables.boxes = makeChain({ data: { id: 'box-deja' }, error: null });
    const res: any = await POST(req({ mode: 'existing_account', ...BOX }));
    const body = await res.json();
    expect(body.already_exists).toBe(true);
    expect(body.box_id).toBe('box-deja');
    expect(tables.boxes.insert).not.toHaveBeenCalled();
  });
});

describe('essai unique et plan (#482) — 14 jours pour toute box, plan écrit dès l’essai', () => {
  const JOUR = 24 * 60 * 60 * 1000;

  /** Crée une box par un compte connecté et rend la ligne box_subscriptions insérée. */
  async function creer(corps: any = {}) {
    mockGetServerUser.mockResolvedValue({ id: 'u-athlete' });
    tables.boxes = makeChain({ data: null, error: null });
    tables.boxes.insert = jest.fn(() => makeChain({ data: { id: 'box-neuve' }, error: null }));
    tables.profiles = makeChain();
    const avant = Date.now();
    const res: any = await POST(req({ mode: 'existing_account', ...BOX, ...corps }));
    const body = await res.json();
    const ligne = tables.box_subscriptions.insert.mock.calls[0]?.[0];
    return { res, body, ligne, avant };
  }

  it.each([1, 3, 5, 6, 250])('box de rang %i : essai de 14 jours, jamais 30', async (rang) => {
    mockRpc.mockResolvedValue({ data: rang });
    const { body, ligne, avant } = await creer();
    const duree = new Date(ligne.trial_ends_at).getTime() - avant;
    expect(body.trial_days).toBe(14);
    expect(duree).toBeGreaterThanOrEqual(14 * JOUR);
    expect(duree).toBeLessThan(14 * JOUR + 60_000);
    expect(ligne.is_early_adopter).toBe(false);
    expect(body.is_early_adopter).toBeUndefined();
  });

  it('le rang de la box n’est même plus lu', async () => {
    await creer();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('sans plan fourni : box', async () => {
    const { body, ligne } = await creer();
    expect(ligne).toEqual(expect.objectContaining({ box_id: 'box-neuve', plan: 'box', plan_tier: 'trial', status: 'trialing' }));
    expect(body.plan).toBe('box');
  });

  it.each(['coach', 'coach_plus', 'box'])('plan %s fourni : écrit dès la ligne d’essai, plan_tier inchangé', async (plan) => {
    const { body, ligne } = await creer({ plan });
    expect(ligne).toEqual(expect.objectContaining({ plan, plan_tier: 'trial', status: 'trialing' }));
    expect(body.plan).toBe(plan);
  });

  it('plan inconnu : 400 avant toute création (compte connecté)', async () => {
    const { res } = await creer({ plan: 'gold' });
    expect(res._status).toBe(400);
    expect(tables.boxes.insert).not.toHaveBeenCalled();
    expect(tables.box_subscriptions.insert).not.toHaveBeenCalled();
  });

  it('plan inconnu : 400 avant toute création (compte neuf)', async () => {
    profils(false);
    const res: any = await POST(req({ mode: 'signup', email: 'neuf@test.local', password: 'x-y-z-1', ...BOX, plan: 'complete' }));
    expect(res._status).toBe(400);
    expect(mockCreateUser).not.toHaveBeenCalled();
    expect(tables.boxes.insert).not.toHaveBeenCalled();
  });
});


describe('ligne d’essai refusée par la base (#482) — aucune box ne reste', () => {
  let journal: jest.SpyInstance;
  beforeEach(() => { journal = jest.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => journal.mockRestore());

  /** Box créée, puis insertion de la ligne d'essai refusée ; `suppression` = résultat du DELETE de compensation. */
  async function creerAvecRefus(suppression: any = { data: null, error: null }) {
    mockGetServerUser.mockResolvedValue({ id: 'u-athlete' });
    tables.boxes = makeChain({ data: null, error: null });
    tables.boxes.insert = jest.fn(() => makeChain({ data: { id: 'box-neuve' }, error: null }));
    const chaineSuppression = makeChain(suppression);
    tables.boxes.delete = jest.fn(() => chaineSuppression);
    tables.profiles = makeChain();
    tables.box_subscriptions = makeChain({ data: null, error: { code: '23514', message: 'PLAN_DESCENTE: refus de la base pour gerant@test.invalid' } });
    const res: any = await POST(req({ mode: 'existing_account', ...BOX, plan: 'coach' }));
    return { res, body: await res.json(), chaineSuppression };
  }

  it('la box créée par la requête est supprimée par son identifiant, et la réponse est une erreur claire', async () => {
    const { res, body, chaineSuppression } = await creerAvecRefus();
    expect(res._status).toBe(500);
    expect(body.error).toBe('La création de ta box a échoué. Rien n’a été créé : réessaie dans un instant.');
    expect(body.box_id).toBeUndefined();
    expect(tables.boxes.delete).toHaveBeenCalledTimes(1);
    expect(chaineSuppression.eq).toHaveBeenCalledTimes(1);
    expect(chaineSuppression.eq).toHaveBeenCalledWith('id', 'box-neuve');
  });

  it('le rôle de gérant n’est pas posé quand la création échoue', async () => {
    await creerAvecRefus();
    expect(tables.profiles.update).not.toHaveBeenCalled();
  });

  it('le refus est journalisé sans donnée personnelle : étape, code, identifiant de box', async () => {
    await creerAvecRefus();
    const lignes = journal.mock.calls.map((c) => String(c[1]));
    expect(lignes).toHaveLength(1);
    expect(JSON.parse(lignes[0])).toEqual({ etape: 'box_subscriptions.insert', code: '23514', box_id: 'box-neuve' });
    expect(lignes[0]).not.toMatch(/@|PLAN_DESCENTE|u-athlete/);
  });

  it('suppression de compensation en échec : box orpheline journalisée et nommée dans la réponse', async () => {
    const { res, body } = await creerAvecRefus({ data: null, error: { code: '23503', message: 'violates foreign key' } });
    expect(res._status).toBe(500);
    expect(body.box_orpheline).toBe('box-neuve');
    expect(body.error).toContain('n’a pas pu être annulée');
    expect(body.error).toContain('box-neuve');
    const lignes = journal.mock.calls.map((c) => JSON.parse(String(c[1])));
    expect(lignes).toEqual([
      { etape: 'box_subscriptions.insert', code: '23514', box_id: 'box-neuve' },
      { etape: 'boxes.delete_compensation', code: '23503', box_orpheline: 'box-neuve' },
    ]);
    expect(tables.profiles.update).not.toHaveBeenCalled();
  });

  it('insertion acceptée : aucune suppression, rôle posé (chemin normal inchangé)', async () => {
    mockGetServerUser.mockResolvedValue({ id: 'u-athlete' });
    tables.boxes = makeChain({ data: null, error: null });
    tables.boxes.insert = jest.fn(() => makeChain({ data: { id: 'box-neuve' }, error: null }));
    tables.profiles = makeChain();
    const res: any = await POST(req({ mode: 'existing_account', ...BOX }));
    expect((await res.json()).box_id).toBe('box-neuve');
    expect(tables.boxes.delete).not.toHaveBeenCalled();
    expect(tables.profiles.update).toHaveBeenCalledWith({ role: 'box_owner' });
  });
});

