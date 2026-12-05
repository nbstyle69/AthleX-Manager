// #482 lot 7c : compte existant, le plan choisi (?plan=) survit à la connexion
// et arrive à « Créer ma box », puis à create-box. Par le `next` existant, filtré
// par safeNext sans l'élargir. Absent ou inconnu → box. Production : inchangé.


// Sous Jest, `react` est un shim incomplet : ce fichier charge des pages, il lui
// faut le vrai React (avec `cache`, que lib/supabase/server utilise).
jest.mock('react', () => ({
  ...jest.requireActual(require('path').join(process.cwd(), 'node_modules', 'react', 'index.js')),
  cache: (fn: unknown) => fn,
}));

jest.mock('@/components/landing/public-chrome.css', () => ({}));
const getUser = jest.fn();
const redirect = jest.fn((url: string) => { throw new Error(`REDIRECT ${url}`); });
jest.mock('next/navigation', () => ({ redirect: (u: string) => redirect(u) }));
jest.mock('@/lib/supabase/server', () => ({
  ...jest.requireActual('@/lib/supabase/server'),
  getServerUser: () => getUser(),
  createClient: async () => ({}),
  getAdminBoxes: async () => [],
}));

import React from 'react';
import fs from 'fs';
import path from 'path';
import { GET } from '../../app/auth/destination/route';
import { middleware } from '../../middleware';
import { destinationHref } from '../../lib/auth/destination';
import { safeReturnPath } from '../../lib/auth/safeNext';
import { connexionHref } from '../../lib/plans';

(globalThis as unknown as { React: typeof React }).React = React;

const SITE = 'https://athlexapp.eu';
const ENV_AVANT = process.env.VERCEL_ENV;
afterEach(() => {
  if (ENV_AVANT === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = ENV_AVANT;
});
beforeEach(() => jest.clearAllMocks());

async function destination(href: string) {
  const res: any = await GET({ url: new URL(href, SITE).toString() } as any);
  const url = new URL(res._redirect.toString());
  return `${url.pathname}${url.search}`;
}

describe('onboarding → connexion → Créer ma box, avec le plan', () => {
  it.each([
    ['coach', 'coach'],
    ['coach_plus', 'coach_plus'],
    ['box', 'box'],
    [null, 'box'],
    ['gold', 'box'],
  ])('?plan=%p : sans session, connexion avec next = Créer ma box ?plan=%s', async (p, attendu) => {
    getUser.mockResolvedValue(null);
    const cible = `/compte/creer-ma-box?plan=${attendu}`;
    expect(await destination(connexionHref(true, p))).toBe(`/login?next=${encodeURIComponent(cible)}`);
    // safeNext tel quel accepte ce retour, requête comprise
    expect(safeReturnPath(cible, SITE)).toBe(cible);
    // après connexion, LoginForm renvoie à destinationHref(next) : on y arrive
    getUser.mockResolvedValue({ id: 'u1' });
    expect(await destination(destinationHref(cible))).toBe(cible);
  });

  it('déjà connecté : droit à Créer ma box avec le plan', async () => {
    // par la route de destination, pas /login : connecté, aucun formulaire à refaire
    expect(connexionHref(true, 'coach_plus')).toBe('/auth/destination?next=%2Fcompte%2Fcreer-ma-box%3Fplan%3Dcoach_plus');
    getUser.mockResolvedValue({ id: 'u1' });
    expect(await destination(connexionHref(true, 'coach_plus'))).toBe('/compte/creer-ma-box?plan=coach_plus');
  });

  it('production : le lien d’avant, vers /compte', () => {
    for (const p of [null, 'coach', 'gold']) expect(connexionHref(false, p)).toBe('/login?next=%2Fcompte');
  });

  it('le middleware garde ?plan= en renvoyant à la connexion', async () => {
    const res: any = await middleware({
      url: `${SITE}/compte/creer-ma-box?plan=coach`,
      nextUrl: { pathname: '/compte/creer-ma-box', search: '?plan=coach', origin: SITE },
      cookies: { get: () => undefined },
    } as any);
    const url = new URL(res._redirect.toString());
    expect(`${url.pathname}${url.search}`).toBe('/login?next=%2Fcompte%2Fcreer-ma-box%3Fplan%3Dcoach');
  });
});

describe('/compte/creer-ma-box : plan transmis au formulaire', () => {
  function page(env: string, plan?: string | string[]) {
    process.env.VERCEL_ENV = env;
    let out!: { Page: any; Form: any };
    jest.isolateModules(() => {
      out = {
        Page: require('@/app/compte/creer-ma-box/page').default,
        Form: require('@/app/compte/creer-ma-box/CreateBoxForm').default,
      };
    });
    return { ...out, run: () => out.Page({ searchParams: Promise.resolve(plan === undefined ? {} : { plan }) }) };
  }
  const formulaire = (el: any, Form: any): any => {
    if (!el || typeof el !== 'object') return null;
    if (el.type === Form) return el;
    const kids = ([] as any[]).concat(el.props?.children ?? []);
    for (const k of kids) { const f = formulaire(k, Form); if (f) return f; }
    return null;
  };

  it.each([
    ['coach', 'coach'], ['coach_plus', 'coach_plus'], ['box', 'box'],
    [undefined, 'box'], ['gold', 'box'], [['coach', 'box'], 'box'],
  ])('preview, ?plan=%p → %s', async (p, attendu) => {
    getUser.mockResolvedValue({ id: 'u1', email: 'a@b.c' });
    const { run, Form } = page('preview', p as any);
    expect(formulaire(await run(), Form).props.plan).toBe(attendu);
  });

  it('preview sans session : connexion qui ramène avec le plan', async () => {
    getUser.mockResolvedValue(null);
    await expect(page('preview', 'gold').run()).rejects.toThrow('REDIRECT /login?next=%2Fcompte%2Fcreer-ma-box%3Fplan%3Dbox');
    await expect(page('preview', 'coach').run()).rejects.toThrow('REDIRECT /login?next=%2Fcompte%2Fcreer-ma-box%3Fplan%3Dcoach');
  });

  it('production : aucun plan, retour d’avant', async () => {
    getUser.mockResolvedValue({ id: 'u1', email: 'a@b.c' });
    const { run, Form } = page('production', 'coach');
    expect(formulaire(await run(), Form).props.plan).toBeUndefined();
    getUser.mockResolvedValue(null);
    await expect(page('production', 'coach').run()).rejects.toThrow('REDIRECT /login?next=%2Fcompte%2Fcreer-ma-box');
  });

  it('le formulaire envoie ce plan à create-box (mode existing_account), rien sans plan', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'app/compte/creer-ma-box/CreateBoxForm.tsx'), 'utf8');
    expect(src).toMatch(/mode: 'existing_account',\s*\.\.\.\(plan && \{ plan \}\),/);
  });
});

describe('/pricing/onboarding avec une session active', () => {
  const getServerUserMock = getUser;
  function ouvrir(env: string, plan?: string | string[]) {
    process.env.VERCEL_ENV = env;
    let Page!: any;
    jest.isolateModules(() => { Page = require('@/app/pricing/onboarding/page').default; });
    return Page({ searchParams: Promise.resolve(plan === undefined ? {} : { plan }) });
  }

  it.each([
    ['coach', 'coach'], ['coach_plus', 'coach_plus'], ['box', 'box'],
    [undefined, 'box'], ['gold', 'box'], [['coach', 'box'], 'box'],
  ])('preview, connecté, ?plan=%p → Créer ma box ?plan=%s', async (p, attendu) => {
    getServerUserMock.mockResolvedValue({ id: 'u1' });
    await expect(ouvrir('preview', p as any)).rejects.toThrow(`REDIRECT /compte/creer-ma-box?plan=${attendu}`);
  });

  it('preview, sans session : le tunnel, inchangé', async () => {
    getServerUserMock.mockResolvedValue(null);
    const el = await ouvrir('preview', 'coach');
    expect(el.props.children.props.offres).toBe(true);
    expect(redirect).not.toHaveBeenCalled();
  });

  it('production : le tunnel, session lue ou non, sans redirection', async () => {
    getServerUserMock.mockResolvedValue({ id: 'u1' });
    const el = await ouvrir('production', 'coach');
    expect(el.props.children.props.offres).toBe(false);
    expect(redirect).not.toHaveBeenCalled();
    expect(getServerUserMock).not.toHaveBeenCalled();
  });
});
