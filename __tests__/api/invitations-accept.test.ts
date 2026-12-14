// Tests for app/api/invitations/accept/route.ts
//
// Frontière centrale : la route ne décide JAMAIS d'un rattachement. Elle relit
// l'adresse dans l'invitation (jamais celle du corps de la requête) et laisse
// les RPC du lot 1 trancher.

const makeChain = (overrides: Record<string, any> = {}) => {
  const c: any = {};
  c.select      = jest.fn(() => c);
  c.insert      = jest.fn(() => c);
  c.update      = jest.fn(() => c);
  c.upsert      = jest.fn().mockResolvedValue({ error: null });
  c.eq          = jest.fn(() => c);
  c.ilike       = jest.fn(() => c);
  c.maybeSingle = jest.fn().mockResolvedValue({ data: null });
  Object.assign(c, overrides);
  return c;
};

jest.mock('@/lib/supabase/server', () => ({
  createServiceClient: jest.fn(),
  getAccessToken: jest.fn(),
}));

const mockSignUp = jest.fn();
jest.mock('@supabase/supabase-js', () => ({
  createClient: jest.fn(() => ({
    auth: { signUp: mockSignUp },
    rpc: mockAsUserRpc,
  })),
}));

const mockAsUserRpc = jest.fn();

import { POST } from '../../app/api/invitations/accept/route';
import { createServiceClient, getAccessToken } from '@/lib/supabase/server';

const mockCreateSvc = createServiceClient as jest.Mock;
const mockGetToken = getAccessToken as jest.Mock;

function makeReq(body: any): any {
  return { json: jest.fn().mockResolvedValue(body) };
}

/**
 * Client service : `rpc` scripté. Côté `from`, la recherche de pseudo (ilike)
 * ne trouve rien — le pseudo demandé est libre — tandis que la relecture du
 * profil (eq) renvoie le pseudo réellement posé en base.
 */
function svcWith(rpc: jest.Mock, profileUsername = 'Lea') {
  return {
    rpc,
    from: jest.fn(() => {
      const chain: any = makeChain();
      let lookedUpByName = false;
      chain.ilike = jest.fn(() => { lookedUpByName = true; return chain; });
      chain.maybeSingle = jest.fn(async () =>
        lookedUpByName ? { data: null } : { data: { username: profileUsername } });
      return chain;
    }),
  };
}

const INVITATION = {
  ok: true,
  email: 'lea@example.com',
  first_name: 'Léa',
  payment_mode: 'box',
  box: { name: 'CrossFit Test' },
  plan: null,
};

describe('POST /api/invitations/accept', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSignUp.mockResolvedValue({
      data: { user: { id: 'user-1', identities: [{ id: 'ident-1' }] }, session: null },
      error: null,
    });
  });

  it('refuse une requête sans jeton', async () => {
    const res = await POST(makeReq({ mode: 'signup', username: 'Lea', password: 'secret1' })) as any;
    expect(res._status).toBe(400);
  });

  it('refuse un mot de passe trop court', async () => {
    const res = await POST(makeReq({ token: 'tok', username: 'Lea', password: '123' })) as any;
    expect(res._status).toBe(400);
  });

  it('crée le compte avec l’adresse DE L’INVITATION, jamais celle du corps de la requête', async () => {
    const rpc = jest.fn()
      .mockResolvedValueOnce({ data: INVITATION, error: null })            // peek
      .mockResolvedValueOnce({ data: { ok: true }, error: null });         // consume_for
    mockCreateSvc.mockReturnValue(svcWith(rpc));

    const res = await POST(makeReq({
      token: 'tok', username: 'Lea', password: 'secret1',
      email: 'attaquant@example.com', // ignoré
    })) as any;

    expect(res._status).toBe(200);
    expect(mockSignUp).toHaveBeenCalledWith(expect.objectContaining({ email: 'lea@example.com' }));
    // Le lien de confirmation ne dépend pas du Site URL : la page est nommée.
    expect(mockSignUp.mock.calls[0][0].options.emailRedirectTo).toMatch(/^https:\/\/.+\/email-confirme$/);
    expect(rpc).toHaveBeenNthCalledWith(1, 'peek_box_invitation', { p_token: 'tok' });
    expect(rpc).toHaveBeenNthCalledWith(2, 'consume_box_invitation_for', {
      p_token: 'tok', p_user_id: 'user-1',
    });
  });

  it('ne crée AUCUN compte quand l’invitation est refusée', async () => {
    const rpc = jest.fn().mockResolvedValueOnce({
      data: { ok: false, reason: 'invitation_expiree' }, error: null,
    });
    mockCreateSvc.mockReturnValue(svcWith(rpc));

    const res = await POST(makeReq({ token: 'tok', username: 'Lea', password: 'secret1' })) as any;

    expect(res._status).toBe(400);
    expect(res._data?.error).toMatch(/expiré/i);
    expect(mockSignUp).not.toHaveBeenCalled();
  });

  it('signale l’échec du rattachement plutôt que de laisser croire à une adhésion', async () => {
    const rpc = jest.fn()
      .mockResolvedValueOnce({ data: INVITATION, error: null })
      .mockResolvedValueOnce({ data: { ok: false, reason: 'membre_exclu' }, error: null });
    mockCreateSvc.mockReturnValue(svcWith(rpc));

    const res = await POST(makeReq({ token: 'tok', username: 'Lea', password: 'secret1' })) as any;

    expect(res._status).toBe(400);
    expect(res._data?.error).toMatch(/suspendu/i);
    expect(res._data?.error).toMatch(/compte AthleX a bien été créé/i);
  });

  it('renvoie 409 quand l’adresse invitée a déjà un compte', async () => {
    const rpc = jest.fn().mockResolvedValueOnce({ data: INVITATION, error: null });
    mockCreateSvc.mockReturnValue(svcWith(rpc));
    mockSignUp.mockResolvedValueOnce({ data: { user: null }, error: { message: 'User already registered' } });

    const res = await POST(makeReq({ token: 'tok', username: 'Lea', password: 'secret1' })) as any;

    expect(res._status).toBe(409);
    expect(res._data?.error).toMatch(/Connecte-toi/i);
  });

  // Confirmation d'e-mail active : Supabase ne lève pas d'erreur pour une
  // adresse déjà inscrite, il renvoie un utilisateur factice sans identité.
  it.each([
    ['identities vide', { id: 'fantome', identities: [] }],
    ['identities absent', { id: 'fantome' }],
  ])('compte existant (%s) : 409 ACCOUNT_EXISTS sans aucune écriture', async (_label, user) => {
    const rpc = jest.fn().mockResolvedValueOnce({ data: INVITATION, error: null });
    const svc = svcWith(rpc);
    mockCreateSvc.mockReturnValue(svc);
    mockSignUp.mockResolvedValueOnce({ data: { user, session: null }, error: null });

    const res = await POST(makeReq({ token: 'tok', username: 'Lea', password: 'secret1' })) as any;

    expect(res._status).toBe(409);
    expect(res._data).toEqual({
      ok: false,
      code: 'ACCOUNT_EXISTS',
      error: 'Tu as déjà un compte avec cet e-mail. Connecte-toi pour rejoindre la box.',
    });
    // Ni profil, ni rattachement : la seule RPC appelée est la lecture de l'invitation.
    expect(rpc).toHaveBeenCalledTimes(1);
    for (const r of svc.from.mock.results) {
      expect(r.value.upsert).not.toHaveBeenCalled();
      expect(r.value.insert).not.toHaveBeenCalled();
      expect(r.value.update).not.toHaveBeenCalled();
    }
  });

  describe('erreur inattendue : message générique, jamais le texte de la base', () => {
    const DB_TEXT = 'insert or update on table "profiles" violates foreign key constraint "profiles_id_fkey"';
    let logSpy: jest.SpyInstance;
    beforeEach(() => { logSpy = jest.spyOn(console, 'error').mockImplementation(() => {}); });
    afterEach(() => logSpy.mockRestore());

    function expectGeneric(res: any) {
      expect(res._status).toBe(500);
      expect(res._data).toEqual({ ok: false, error: 'La création du compte a échoué. Réessaie.' });
      // Journal serveur : l'étape et le code, ni le texte de la base ni l'adresse.
      const logged = JSON.stringify(logSpy.mock.calls);
      expect(logged).not.toMatch(/violates|lea@example\.com/);
    }

    it('échec du profil', async () => {
      const rpc = jest.fn().mockResolvedValueOnce({ data: INVITATION, error: null });
      const svc = svcWith(rpc);
      svc.from = jest.fn(() => {
        const chain: any = makeChain();
        chain.upsert = jest.fn().mockResolvedValue({ error: { message: DB_TEXT, code: '23503' } });
        return chain;
      });
      mockCreateSvc.mockReturnValue(svc);

      expectGeneric(await POST(makeReq({ token: 'tok', username: 'Lea', password: 'secret1' })));
      expect(rpc).toHaveBeenCalledTimes(1); // pas de rattachement
    });

    it('échec du rattachement', async () => {
      const rpc = jest.fn()
        .mockResolvedValueOnce({ data: INVITATION, error: null })
        .mockResolvedValueOnce({ data: null, error: { message: DB_TEXT, code: '23503' } });
      mockCreateSvc.mockReturnValue(svcWith(rpc));

      expectGeneric(await POST(makeReq({ token: 'tok', username: 'Lea', password: 'secret1' })));
    });

    it('erreur de signUp autre que « déjà inscrit »', async () => {
      const rpc = jest.fn().mockResolvedValueOnce({ data: INVITATION, error: null });
      mockCreateSvc.mockReturnValue(svcWith(rpc));
      mockSignUp.mockResolvedValueOnce({ data: { user: null }, error: { message: DB_TEXT, status: 500 } });

      expectGeneric(await POST(makeReq({ token: 'tok', username: 'Lea', password: 'secret1' })));
    });

    it('erreur de lecture de l’invitation', async () => {
      const rpc = jest.fn().mockResolvedValueOnce({ data: null, error: { message: DB_TEXT, code: 'XX000' } });
      mockCreateSvc.mockReturnValue(svcWith(rpc));

      expectGeneric(await POST(makeReq({ token: 'tok', username: 'Lea', password: 'secret1' })));
      expect(mockSignUp).not.toHaveBeenCalled();
    });
  });

  it('mode « déjà connecté » : consomme avec le JWT du visiteur, sans nommer personne', async () => {
    mockGetToken.mockResolvedValueOnce('jwt-abc');
    mockCreateSvc.mockReturnValue(svcWith(jest.fn()));
    mockAsUserRpc.mockResolvedValueOnce({ data: { ok: true }, error: null });

    const res = await POST(makeReq({ token: 'tok', mode: 'existing' })) as any;

    expect(res._status).toBe(200);
    expect(mockAsUserRpc).toHaveBeenCalledWith('consume_box_invitation', { p_token: 'tok' });
    // Aucun identifiant d'utilisateur ni de box ne transite par la requête.
    expect(mockAsUserRpc.mock.calls[0][1]).toEqual({ p_token: 'tok' });
  });

  it('mode « déjà connecté » sans session : 401', async () => {
    mockGetToken.mockResolvedValueOnce(null);
    mockCreateSvc.mockReturnValue(svcWith(jest.fn()));

    const res = await POST(makeReq({ token: 'tok', mode: 'existing' })) as any;
    expect(res._status).toBe(401);
  });

  it('mode « déjà connecté » : un compte à la mauvaise adresse est refusé par la RPC', async () => {
    mockGetToken.mockResolvedValueOnce('jwt-abc');
    mockCreateSvc.mockReturnValue(svcWith(jest.fn()));
    mockAsUserRpc.mockResolvedValueOnce({
      data: { ok: false, reason: 'email_non_correspondant' }, error: null,
    });

    const res = await POST(makeReq({ token: 'tok', mode: 'existing' })) as any;
    expect(res._status).toBe(400);
    expect(res._data?.error).toMatch(/nominative/i);
  });

  it('mode « déjà connecté » : erreur de la RPC → message générique, journal sans texte de base', async () => {
    const logSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockGetToken.mockResolvedValueOnce('jwt-abc');
    mockCreateSvc.mockReturnValue(svcWith(jest.fn()));
    mockAsUserRpc.mockResolvedValueOnce({
      data: null, error: { message: 'permission denied for table box_members', code: '42501' },
    });

    const res = await POST(makeReq({ token: 'tok', mode: 'existing' })) as any;

    expect(res._status).toBe(500);
    expect(res._data).toEqual({ ok: false, error: 'Le rattachement a échoué. Réessaie.' });
    expect(logSpy).toHaveBeenCalledWith('[invitations/accept]', 'consume_existing', { code: '42501', status: null });
    expect(JSON.stringify(logSpy.mock.calls)).not.toMatch(/permission denied/);
    logSpy.mockRestore();
  });
});

// #482, lot 5 PR 4 : box pleine. L'athlète lit un message sans le mot « plan ».
describe('box pleine (plan)', () => {
  const BOX_PLEINE = 'Cette box n’accepte plus de nouveaux membres pour le moment.';
  const REFUS = { code: 'PLAN_LIMITE', contexte: 'athlete', plan: 'coach', limite: 30, usage: 30 };
  beforeEach(() => { mockAsUserRpc.mockReset(); mockSignUp.mockReset(); });

  /** Client service dont l'invitation désigne une box ; `rpc` scripté par nom. */
  function svcBox(script: Record<string, { data?: unknown; error?: unknown }>) {
    const rpc = jest.fn(async (fn: string) => ({ data: null, error: null, ...(script[fn] ?? {}) }));
    return {
      rpc,
      from: jest.fn((table: string) => makeChain({
        maybeSingle: jest.fn().mockResolvedValue({ data: table === 'box_invitations' ? { box_id: 'box-1' } : null, error: null }),
      })),
    };
  }

  it('création de compte : refusée AVANT le compte quand la box est pleine', async () => {
    const svc = svcBox({ get_box_plan_serveur: { data: { plan: 'coach', refus_athlete: REFUS } } });
    mockCreateSvc.mockReturnValue(svc);
    const res = (await POST(makeReq({ token: 'tok', username: 'Lea', password: 'secret1' }))) as any;
    expect(res._status).toBe(409);
    expect(res._data).toEqual({ ok: false, error: BOX_PLEINE, code: 'BOX_PLEINE' });
    expect(svc.rpc).toHaveBeenCalledWith('get_box_plan_serveur', { p_box_id: 'box-1' });
    expect(mockSignUp).not.toHaveBeenCalled();
  });

  it('compte existant : même refus, l’invitation n’est pas consommée', async () => {
    mockCreateSvc.mockReturnValue(svcBox({ get_box_plan_serveur: { data: { plan: 'coach', refus_athlete: REFUS } } }));
    mockGetToken.mockResolvedValue('jwt');
    const res = (await POST(makeReq({ token: 'tok', mode: 'existing' }))) as any;
    expect(res._status).toBe(409);
    expect(res._data.error).toBe(BOX_PLEINE);
    expect(mockAsUserRpc).not.toHaveBeenCalled();
  });

  it('la box se remplit entre le contrôle et le rattachement : PLAN_LIMITE traduit, pas le texte de la base', async () => {
    mockCreateSvc.mockReturnValue(svcBox({ get_box_plan_serveur: { data: { plan: 'coach', refus_athlete: null } } }));
    mockGetToken.mockResolvedValue('jwt');
    mockAsUserRpc.mockResolvedValue({ data: null, error: { code: '23514', message: 'PLAN_LIMITE: Plan Coach : technique', details: JSON.stringify(REFUS), hint: 'coach_plus' } });
    const res = (await POST(makeReq({ token: 'tok', mode: 'existing' }))) as any;
    expect(res._status).toBe(409);
    expect(res._data).toEqual({ ok: false, error: BOX_PLEINE, code: 'BOX_PLEINE' });
    expect(JSON.stringify(res._data)).not.toMatch(/plan/i);
  });

  it('box avec de la place : le rattachement suit son cours', async () => {
    mockCreateSvc.mockReturnValue(svcBox({ get_box_plan_serveur: { data: { plan: 'coach', refus_athlete: null } } }));
    mockGetToken.mockResolvedValue('jwt');
    mockAsUserRpc.mockResolvedValue({ data: { ok: true }, error: null });
    const res = (await POST(makeReq({ token: 'tok', mode: 'existing' }))) as any;
    expect(res._data).toEqual({ ok: true });
  });

  it('lecture du plan en échec : on continue, la RPC de rattachement tranche', async () => {
    mockCreateSvc.mockReturnValue(svcBox({ get_box_plan_serveur: { error: { code: 'XX000' } } }));
    mockGetToken.mockResolvedValue('jwt');
    mockAsUserRpc.mockResolvedValue({ data: { ok: true }, error: null });
    const res = (await POST(makeReq({ token: 'tok', mode: 'existing' }))) as any;
    expect(res._data).toEqual({ ok: true });
  });
});
