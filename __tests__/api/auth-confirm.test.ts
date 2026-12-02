// Vérification serveur des liens d'e-mail (`/auth/confirm`).
//
// Ce qui est verrouillé ici : le lien est vérifié sur son `token_hash`, donc
// sans aucun état du navigateur d'origine (c'est la panne « PKCE code verifier
// not found in storage ») ; un lien incomplet, expiré ou déjà utilisé n'expose
// jamais le message brut de GoTrue ; une vérification réussie ouvre la session
// du back-office ; et `next` ne peut pas emmener l'utilisateur — session
// fraîche en poche — vers un autre domaine.

const verifyOtp = jest.fn();

jest.mock('@supabase/ssr', () => ({
  createServerClient: jest.fn(() => ({ auth: { verifyOtp } })),
}));

import { GET } from '../../app/auth/confirm/route';
import { recoveryErrorFrom } from '../../lib/auth/recovery';

const SITE = 'https://athlexapp.eu';

function req(query: string): any {
  return { url: `${SITE}/auth/confirm${query}` };
}

type Redirect = {
  _redirect: URL;
  cookies: { get: (name: string) => { name: string; value: string } | undefined };
};

async function call(query: string) {
  const res = (await GET(req(query))) as unknown as Redirect;
  return { url: new URL(res._redirect.toString()), res };
}

const SESSION = {
  session: { access_token: 'jeton-acces', refresh_token: 'jeton-rafraichissement' },
};

describe('GET /auth/confirm', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://exemple.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'cle-publique';
  });

  it('vérifie le token_hash et renvoie vers next avec la session du back-office', async () => {
    verifyOtp.mockResolvedValue({ data: SESSION, error: null });

    const { url, res } = await call('?token_hash=abc&type=recovery&next=/update-password');

    expect(verifyOtp).toHaveBeenCalledWith({ type: 'recovery', token_hash: 'abc' });
    expect(url.pathname).toBe('/update-password');
    expect(url.searchParams.get('error')).toBeNull();
    expect(res.cookies.get('sb-access-token')?.value).toBe('jeton-acces');
    expect(res.cookies.get('sb-refresh-token')?.value).toBe('jeton-rafraichissement');
  });

  it('accepte le redirectTo absolu du template partagé, réduit à son chemin', async () => {
    verifyOtp.mockResolvedValue({ data: SESSION, error: null });

    const { url } = await call(
      `?token_hash=abc&type=recovery&next=${encodeURIComponent(`${SITE}/update-password`)}`,
    );

    expect(url.origin).toBe(SITE);
    expect(url.pathname).toBe('/update-password');
  });

  it("refuse d'emmener la session vers un autre domaine", async () => {
    verifyOtp.mockResolvedValue({ data: SESSION, error: null });

    const { url } = await call(
      `?token_hash=abc&type=recovery&next=${encodeURIComponent('https://exemple-pirate.tld/vol')}`,
    );

    expect(url.origin).toBe(SITE);
    expect(url.pathname).toBe('/update-password');
  });

  it('jeton invalide : code lisible, message de GoTrue jamais transmis', async () => {
    verifyOtp.mockResolvedValue({
      data: { session: null },
      error: { message: 'Email link is invalid or has expired' },
    });

    const { url, res } = await call('?token_hash=perime&type=recovery');

    expect(url.pathname).toBe('/update-password');
    expect(url.searchParams.get('error')).toBe('expired');
    expect(url.toString()).not.toMatch(/GoTrue|Email link/i);
    expect(res.cookies.get('sb-access-token')).toBeUndefined();
  });

  it('type manquant ou inconnu : aucune vérification tentée', async () => {
    const sansType = await call('?token_hash=abc');
    expect(sansType.url.searchParams.get('error')).toBe('incomplete');

    const typeInconnu = await call('?token_hash=abc&type=whatever');
    expect(typeInconnu.url.searchParams.get('error')).toBe('incomplete');

    const sansJeton = await call('?type=recovery');
    expect(sansJeton.url.searchParams.get('error')).toBe('incomplete');

    expect(verifyOtp).not.toHaveBeenCalled();
  });
});

describe('GET /auth/confirm : lien de retour filtré', () => {
  const PIEGES = [
    '/\t/evil.example',
    '/\n/evil.example',
    '/\r/evil.example',
    '//evil.example',
    '/\\evil.example',
    'https://evil.example/x',
    'javascript:alert(1)',
    '/login',
    '/.//evil.example',
    '/..//evil.example',
    '/x/..//evil.example',
    '/%2e//evil.example',
    `${SITE}//evil.example`,
    '/compte/..//evil.example',
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://exemple.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'cle-publique';
  });

  it.each(PIEGES)('échec sans jeton : %p ne quitte pas le site', async (piege) => {
    const { url } = await call(`?next=${encodeURIComponent(piege)}`);
    expect(url.origin).toBe(SITE);
    expect(url.pathname).toBe('/update-password');
    expect(url.searchParams.get('error')).toBe('incomplete');
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it.each(PIEGES)('succès : %p ne quitte pas le site', async (piege) => {
    verifyOtp.mockResolvedValue({ data: SESSION, error: null });
    const { url } = await call(`?token_hash=abc&type=recovery&next=${encodeURIComponent(piege)}`);
    expect(url.origin).toBe(SITE);
    expect(url.pathname).toBe('/update-password');
  });

  it.each(PIEGES)('encodé deux fois : %p reste sur le site', async (piege) => {
    const { url } = await call(`?next=${encodeURIComponent(encodeURIComponent(piege))}`);
    expect(url.origin).toBe(SITE);
  });

  it.each(['/..//', '/.//[', '/x/..//:99999'])(
    'relecture impossible : %p redirige sur le site, jamais d’erreur',
    async (valeur) => {
      verifyOtp.mockResolvedValue({ data: SESSION, error: null });
      for (const query of [
        `?next=${encodeURIComponent(valeur)}`,
        `?token_hash=abc&type=recovery&next=${encodeURIComponent(valeur)}`,
      ]) {
        const { url } = await call(query);
        expect(url.origin).toBe(SITE);
        expect(url.pathname).toBe('/update-password');
      }
    },
  );

  it('garde un retour interne valide', async () => {
    verifyOtp.mockResolvedValue({ data: SESSION, error: null });
    const { url } = await call(`?token_hash=abc&type=email&next=${encodeURIComponent('/compte?x=1')}`);
    expect(url.pathname).toBe('/compte');
    expect(url.searchParams.get('x')).toBe('1');
  });
});

describe('recoveryErrorFrom', () => {
  it('un lien expiré et un lien déjà consommé se disent de la même façon', () => {
    expect(recoveryErrorFrom('Email link is invalid or has expired')).toBe('expired');
    expect(recoveryErrorFrom('Token has already been used')).toBe('expired');
    expect(recoveryErrorFrom('unexpected_failure')).toBe('invalid');
    expect(recoveryErrorFrom(undefined)).toBe('invalid');
  });

  it.each(['email', 'magiclink'])('%s sans next : destination calculée par la base', async (type) => {
    verifyOtp.mockResolvedValue({ data: SESSION, error: null });
    const { url } = await call(`?token_hash=abc&type=${type}`);
    expect(url.pathname).toBe('/auth/destination');
    expect(url.search).toBe('');
  });

  it.each(['recovery', 'invite'])('%s sans next : page de mot de passe', async (type) => {
    verifyOtp.mockResolvedValue({ data: SESSION, error: null });
    expect((await call(`?token_hash=abc&type=${type}`)).url.pathname).toBe('/update-password');
  });

  it('email avec un next valide : le next passe avant la destination', async () => {
    verifyOtp.mockResolvedValue({ data: SESSION, error: null });
    expect((await call('?token_hash=abc&type=email&next=/compte')).url.pathname).toBe('/compte');
  });

  it('email en échec sans next : l’erreur s’affiche sur la page de mot de passe', async () => {
    verifyOtp.mockResolvedValue({ data: null, error: { message: 'Token has expired' } });
    const { url } = await call('?token_hash=abc&type=email');
    expect(url.pathname).toBe('/update-password');
    expect(url.searchParams.get('error')).toBe('expired');
  });
});
