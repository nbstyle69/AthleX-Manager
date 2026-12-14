// #482 lot 7c, décision de Nab : avec les offres, les boutons génériques
// « Essai gratuit » / « Créer ma box » mènent à /pricing pour choisir son plan.
// En production : le tunnel comme avant (/pricing/onboarding, plan Box).

jest.mock('react', () => jest.requireActual(require('path').join(process.cwd(), 'node_modules', 'react', 'index.js')));
jest.mock('@/components/landing/public-chrome.css', () => ({}));
jest.mock('@/app/landing/landing.css', () => ({}));
jest.mock('@/app/globals.css', () => ({}));
jest.mock('next/font/google', () => ({ Inter: () => ({ variable: 'i' }), Oswald: () => ({ variable: 'o' }) }));
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }),
  usePathname: () => '/',
}));

import React from 'react';
import fs from 'fs';
import path from 'path';
import { renderToStaticMarkup } from 'react-dom/server';

(globalThis as unknown as { React: typeof React }).React = React;

const ENV_AVANT = process.env.VERCEL_ENV;
afterEach(() => {
  if (ENV_AVANT === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = ENV_AVANT;
});

const ATTENDU = { production: '/pricing/onboarding', preview: '/pricing' } as const;
type Env = keyof typeof ATTENDU;

/** Rend une page publique comme en vrai : sous le fournisseur du layout, avec OFFRES_PUBLIQUES. */
async function rendre(env: Env, page: string, searchParams = {}) {
  process.env.VERCEL_ENV = env;
  let el!: Promise<React.ReactElement>;
  jest.isolateModules(() => {
    const { OFFRES_PUBLIQUES } = require('@/lib/plans');
    const { OffresProvider } = require('@/components/offres-context');
    const Page = require(page).default;
    el = Promise.resolve(Page({ searchParams: Promise.resolve(searchParams) })).then((p) =>
      React.createElement(OffresProvider, { offres: OFFRES_PUBLIQUES }, p),
    );
  });
  return renderToStaticMarkup(await el);
}

const href = (bloc: string, marque: RegExp) => {
  const m = bloc.match(marque);
  if (!m) throw new Error(`introuvable : ${marque}`);
  return m[1];
};
const section = (html: string, debut: string) => html.split(debut)[1].split('</section>')[0];

describe.each(['production', 'preview'] as Env[])('%s', (env) => {
  const cible = ATTENDU[env];

  it('accueil : en-tête, hero, carte pro, appel final', async () => {
    const html = await rendre(env, '@/app/landing/page');
    expect(href(html, /class="button button-primary header-trial" href="([^"]+)"/)).toBe(cible);
    expect(href(section(html, 'class="hero"'), /class="button button-primary" href="([^"]+)"/)).toBe(cible);
    expect(href(section(html, 'class="section final-section"'), /class="button button-primary" href="([^"]+)"/)).toBe(cible);
    const pro = [...html.matchAll(/<a[^>]*href="([^"]+)"[^>]*>(?:(?!<\/a>)[\s\S])*Essai gratuit/g)].map((m) => m[1]);
    expect(pro.length).toBeGreaterThanOrEqual(2); // en-tête + carte pro (+ cartes de tarifs en preview)
    expect(pro.filter((h) => h === cible || h.startsWith('/pricing/onboarding?plan=')).length).toBe(pro.length);
  });

  it('/coachs et /athletes : en-tête et bouton d’essai', async () => {
    const coachs = await rendre(env, '@/app/coachs/page');
    expect(href(coachs, /class="button button-primary header-trial" href="([^"]+)"/)).toBe(cible);
    const essais = [...coachs.split('</header>')[1].matchAll(/<a[^>]*href="([^"]+)"[^>]*>(?:(?!<\/a>)[\s\S])*Essai gratuit/g)].map((m) => m[1]);
    expect(essais.length).toBeGreaterThan(0);
    expect(new Set(essais)).toEqual(new Set([cible]));
    const athletes = await rendre(env, '@/app/athletes/page');
    expect(href(athletes, /class="button button-primary header-trial" href="([^"]+)"/)).toBe(cible);
  });

  it('en-tête des pages publiques (/box, /classement, /privacy, /pricing)', () => {
    process.env.VERCEL_ENV = env;
    let html = '';
    jest.isolateModules(() => {
      const { OFFRES_PUBLIQUES } = require('@/lib/plans');
      const { OffresProvider } = require('@/components/offres-context');
      const { LanguageProvider } = require('@/components/language-provider');
      const { LandingHeader } = require('@/components/landing/header');
      html = renderToStaticMarkup(
        React.createElement(LanguageProvider, null,
          React.createElement(OffresProvider, { offres: OFFRES_PUBLIQUES }, React.createElement(LandingHeader))),
      );
    });
    expect(href(html, /class="axp-trial" href="([^"]+)"/)).toBe(cible);
  });

  it('le layout transmet OFFRES_PUBLIQUES au fournisseur', () => {
    process.env.VERCEL_ENV = env;
    let offres: unknown;
    jest.isolateModules(() => {
      const { OffresProvider } = require('@/components/offres-context');
      const trouve = (el: any): any => {
        if (!el || typeof el !== 'object') return null;
        if (el.type === OffresProvider) return el;
        for (const k of ([] as any[]).concat(el.props?.children ?? [])) { const f = trouve(k); if (f) return f; }
        return null;
      };
      offres = trouve(require('@/app/layout').default({ children: null })).props.offres;
    });
    expect(offres).toBe(env === 'preview');
  });
});

it('sans fournisseur : comportement de production', () => {
  const { useOffres } = require('@/components/offres-context');
  let v: unknown;
  const Lire = () => { v = useOffres(); return null; };
  renderToStaticMarkup(React.createElement(Lire));
  expect(v).toBe(false);
});

it('/compte : « Créer ma box » vers /pricing avec les offres, comme avant sinon', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'app/compte/page.tsx'), 'utf8');
  expect(src).toMatch(/<Link href=\{OFFRES_PUBLIQUES \? '\/pricing' : '\/compte\/creer-ma-box'\}[^>]*data-testid="creer-ma-box-lien"/);
  expect(src).toMatch(/import \{ OFFRES_PUBLIQUES \} from '@\/lib\/plans';/);
});

it('essaiHref', () => {
  const { essaiHref } = require('@/lib/plans');
  expect(essaiHref(false)).toBe('/pricing/onboarding');
  expect(essaiHref(true)).toBe('/pricing');
});

it('menu mobile et liens « se connecter » du tunnel : même lien que le bouton rendu', () => {
  const lire = (f: string) => fs.readFileSync(path.join(process.cwd(), f), 'utf8');
  const entete = lire('components/landing/header.tsx');
  expect(entete.match(/href=\{essai\}/g)).toHaveLength(2); // bureau + menu mobile (rendu ouvert seulement)
  expect(entete).not.toContain('/pricing/onboarding');
  const tunnel = lire('app/pricing/onboarding/OnboardingPage.tsx');
  expect(tunnel.match(/href=\{connexion\}/g)).toHaveLength(2); // lien d'en-tête + compte déjà existant
  expect(tunnel).toMatch(/const connexion = connexionHref\(offres, planParam\);/);
  expect(tunnel).not.toContain('/login?next=');
});
