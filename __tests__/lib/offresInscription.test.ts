// #482 lot 7b : choix du compte en trois entrées et plan présélectionné jusqu'à
// create-box, derrière OFFRES_PUBLIQUES (production : inscription inchangée).
// La validation serveur du plan (absent → box, inconnu → 400) est couverte par
// __tests__/api/create-box.test.ts.

// Sous Jest, `react` est un shim : ce fichier rend des pages, il lui faut le vrai React.
jest.mock('react', () => ({
  ...jest.requireActual(require('path').join(process.cwd(), 'node_modules', 'react', 'index.js')),
  cache: (fn: unknown) => fn,
}));
// La page serveur du tunnel lit la session (lot 7c) : ici, aucune.
jest.mock('@/lib/supabase/server', () => ({ getServerUser: async () => null }));
jest.mock('@/components/landing/public-chrome.css', () => ({}));
jest.mock('@/app/landing/landing.css', () => ({}));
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

function sous<T>(env: string, charger: () => T): T {
  process.env.VERCEL_ENV = env;
  let out!: T;
  jest.isolateModules(() => { out = charger(); });
  return out;
}

const liens = (html: string) => [...html.matchAll(/<a[^>]*href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));

describe('planDemande : ?plan= du site public', () => {
  const { planDemande, onboardingHref } = require('@/lib/plans');

  it.each(['coach', 'coach_plus', 'box'])('%s : gardé', (p) => {
    expect(planDemande(p)).toBe(p);
    expect(onboardingHref(p)).toBe(`/pricing/onboarding?plan=${p}`);
  });

  it.each([null, undefined, '', 'gold', 'Coach', 'BOX', 'multi', 42])('%p : box', (v) => {
    expect(planDemande(v)).toBe('box');
  });
});

describe('/signup/choix', () => {
  function choix(env: string) {
    return sous(env, () => {
      const { LanguageProvider } = require('@/components/language-provider');
      const Page = require('@/app/(auth)/signup/choix/page').default;
      return renderToStaticMarkup(React.createElement(LanguageProvider, null, React.createElement(Page)));
    });
  }

  it('production : les deux entrées d’avant, inchangées', () => {
    const html = choix('production');
    expect(liens(html).filter((h) => h !== '/login')).toEqual(['/signup', '/pricing/onboarding']);
    expect(html).toContain('Crée ton compte AthleX');
    expect(html).not.toContain('Je suis coach');
  });

  it('preview : trois entrées, athlète, coach (plan Coach), box (plan Box)', () => {
    const html = choix('preview');
    expect(liens(html).filter((h) => h !== '/login')).toEqual([
      '/signup',
      '/pricing/onboarding?plan=coach',
      '/pricing/onboarding?plan=box',
    ]);
    const { translations } = require('@/data/landing');
    const s = translations.fr.offres.signup;
    for (const t of [s.subtitle, s.athleteTitle, s.coachTitle, s.boxTitle]) {
      expect(html).toContain(t.replace(/’/g, '’'));
    }
  });
});

describe('cartes de tarifs : chacune vers son plan', () => {
  it.each(['fr', 'en'])('%s : lien de chaque carte = son plan', (locale) => {
    const { PlanCards } = require('@/components/landing-gym/plan-cards');
    const html = renderToStaticMarkup(React.createElement(PlanCards, { locale, annual: false }));
    const cartes = [...html.matchAll(/data-plan="([a-z_]+)"[\s\S]*?href="([^"]+)"/g)].map((m) => [m[1], m[2]]);
    expect(cartes).toEqual([
      ['coach', '/pricing/onboarding?plan=coach'],
      ['coach_plus', '/pricing/onboarding?plan=coach_plus'],
      ['box', '/pricing/onboarding?plan=box'],
    ]);
  });

  it('landing en production : les cartes d’avant, sans plan', async () => {
    const html = await sous('production', () => {
      const Page = require('@/app/landing/page').default;
      return Page({ searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>;
    }).then((el) => renderToStaticMarkup(el));
    const tarifs = html.split('id="tarifs"')[1].split('</section>')[0];
    expect(tarifs).not.toContain('?plan=');
    expect(liens(tarifs)).toContain('/pricing/onboarding');
  });
});

describe('/pricing/onboarding : plan envoyé à create-box', () => {
  const { planDuCorps } = require('@/lib/plans');

  it('production : corps d’avant, sans plan, quel que soit ?plan=', () => {
    for (const p of [null, 'coach', 'coach_plus', 'box', 'gold']) expect(planDuCorps(false, p)).toEqual({});
  });

  it('offres : le plan de ?plan=, absent ou inconnu → box', () => {
    expect(planDuCorps(true, 'coach')).toEqual({ plan: 'coach' });
    expect(planDuCorps(true, 'coach_plus')).toEqual({ plan: 'coach_plus' });
    expect(planDuCorps(true, 'box')).toEqual({ plan: 'box' });
    expect(planDuCorps(true, null)).toEqual({ plan: 'box' });
    expect(planDuCorps(true, 'gold')).toEqual({ plan: 'box' });
  });

  it('la page serveur passe OFFRES_PUBLIQUES au tunnel', async () => {
    const offres = async (env: string) => {
      const el = await sous(env, () => require('@/app/pricing/onboarding/page').default({ searchParams: Promise.resolve({}) }));
      return el.props.children.props.offres;
    };
    expect(await offres('production')).toBe(false);
    expect(await offres('preview')).toBe(true);
  });

  it('le corps de la requête create-box (mode signup) porte ce plan', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'app/pricing/onboarding/OnboardingPage.tsx'), 'utf8');
    expect(src).toMatch(/mode: 'signup',\s*\.\.\.planDuCorps\(offres, planParam\),/);
    expect(src).toMatch(/const planParam = useSearchParams\(\)\.get\('plan'\);/);
  });
});
