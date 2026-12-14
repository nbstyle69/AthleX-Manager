// Middleware et connexion unique (#483) : la page demandée survit au détour
// par /login, les anciennes pages de connexion redirigent en gardant la
// requête, /login s'affiche toujours (pas de boucle), et / reste la landing.

import { NextResponse } from 'next/server';
import { middleware } from '../../middleware';

const SITE = 'https://athlexapp.eu';

function jwt(expOffset: number) {
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + expOffset })).toString('base64url');
  return `x.${payload}.y`;
}

function req(pathAndQuery: string, token?: string): any {
  const url = new URL(pathAndQuery, SITE);
  return {
    url: url.toString(),
    nextUrl: { pathname: url.pathname, search: url.search, origin: url.origin },
    cookies: { get: (n: string) => (n === 'sb-access-token' && token ? { value: token } : undefined) },
  };
}

async function run(pathAndQuery: string, token?: string) {
  const res: any = await middleware(req(pathAndQuery, token));
  const redirect = res._redirect ? new URL(res._redirect.toString()) : null;
  return { res, redirect, path: redirect ? `${redirect.pathname}${redirect.search}` : null };
}

beforeEach(() => jest.clearAllMocks());

describe('visiteur non connecté sur une page protégée', () => {
  it.each([
    ['/compte', '/login?next=%2Fcompte'],
    ['/suivi?seance=12', '/login?next=%2Fsuivi%3Fseance%3D12'],
    ['/stats', '/login?next=%2Fstats'],
    ['/admin/boxes', '/login?next=%2Fadmin%2Fboxes'],
  ])('%s → %s', async (from, to) => {
    expect((await run(from)).path).toBe(to);
  });

  it('un jeton expiré compte comme pas de session', async () => {
    expect((await run('/compte', jwt(-60))).path).toBe('/login?next=%2Fcompte');
  });

  it('un chemin refusé par le filtre n’est pas transmis', async () => {
    const r = req('/x');
    r.nextUrl.pathname = '//evil.example';
    const res: any = await middleware(r);
    const url = new URL(res._redirect.toString());
    expect(`${url.origin}${url.pathname}${url.search}`).toBe(`${SITE}/login`);
  });

  it('/ reste la landing, sans next', async () => {
    expect((await run('/')).path).toBe('/landing');
  });
});

describe('anciennes pages de connexion', () => {
  it.each([
    ['/login/athlete?next=%2Frejoindre%2Fabc', '/login?next=%2Frejoindre%2Fabc'],
    ['/login/box?next=%2Fcompte', '/login?next=%2Fcompte'],
    ['/login/athlete', '/login'],
  ])('%s → %s, redirection permanente', async (from, to) => {
    expect((await run(from)).path).toBe(to);
    expect(NextResponse.redirect).toHaveBeenCalledWith(expect.anything(), 308);
  });

  it('même avec une session valide', async () => {
    expect((await run('/login/box?next=%2Fcompte', jwt(3600))).path).toBe('/login?next=%2Fcompte');
  });
});

describe('pas de boucle', () => {
  it('/login s’affiche toujours, même avec un jeton localement valide', async () => {
    const { res } = await run('/login?next=%2Fcompte', jwt(3600));
    expect(res._next).toBe(true);
    expect(NextResponse.redirect).not.toHaveBeenCalled();
  });

  it('/login s’affiche sans session', async () => {
    expect((await run('/login')).res._next).toBe(true);
  });

  it('/auth/destination passe : la route gère elle-même l’absence de session', async () => {
    expect((await run('/auth/destination?next=%2Fcompte')).res._next).toBe(true);
  });

  it('/auth/invitation-gerant passe sans session : le lien d’invitation d’un gérant sans compte (#518)', async () => {
    expect((await run('/auth/invitation-gerant?u=x&t=y')).res._next).toBe(true);
  });

  it('une page protégée avec une session valide passe', async () => {
    expect((await run('/compte', jwt(3600))).res._next).toBe(true);
  });
});
