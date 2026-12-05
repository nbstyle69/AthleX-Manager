// #482 lot 7 : les trois offres sur le site public, masquées en production
// tant que Stripe est en mode test (OFFRES_PUBLIQUES, lib/plans.ts).

// Sous Jest, `react` est un shim : ce fichier rend des pages, il lui faut le vrai React.
jest.mock('react', () => jest.requireActual(require('path').join(process.cwd(), 'node_modules', 'react', 'index.js')));
// Feuilles de style : compilées par webpack au build, pas par Jest.
jest.mock('@/components/landing/public-chrome.css', () => ({}));
jest.mock('@/app/landing/landing.css', () => ({}));
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }),
  usePathname: () => '/pricing',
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

/** Charge un module avec VERCEL_ENV posé, registre de modules neuf. */
function sous<T>(env: string | undefined, charger: () => T): T {
  if (env === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = env;
  let out!: T;
  jest.isolateModules(() => { out = charger(); });
  return out;
}

const rendre = (el: React.ReactElement) => renderToStaticMarkup(el);
const plansDeLaPage = (html: string) => [...html.matchAll(/data-plan="([a-z_]+)"/g)].map((m) => m[1]);

describe('OFFRES_PUBLIQUES', () => {
  it('faux en production seulement', () => {
    const { offresPubliques } = require('@/lib/plans');
    expect(offresPubliques('production')).toBe(false);
    expect(offresPubliques('preview')).toBe(true);
    expect(offresPubliques('development')).toBe(true);
    expect(offresPubliques(undefined)).toBe(true);
  });

  it('la constante suit VERCEL_ENV au chargement', () => {
    expect(sous('production', () => require('@/lib/plans').OFFRES_PUBLIQUES)).toBe(false);
    expect(sous('preview', () => require('@/lib/plans').OFFRES_PUBLIQUES)).toBe(true);
    expect(sous(undefined, () => require('@/lib/plans').OFFRES_PUBLIQUES)).toBe(true);
  });

  it('aucun composant client ne l’importe (VERCEL_ENV y serait vide, donc vrai)', () => {
    const fautifs: string[] = [];
    const parcourir = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== 'node_modules') parcourir(p); continue; }
        if (!/\.tsx?$/.test(e.name)) continue;
        const src = fs.readFileSync(p, 'utf8');
        if (/^\s*['"]use client['"]/.test(src) && /import[^;]*OFFRES_PUBLIQUES[^;]*from/.test(src)) fautifs.push(p);
      }
    };
    ['app', 'components', 'lib'].forEach((d) => parcourir(path.join(process.cwd(), d)));
    expect(fautifs).toEqual([]);
  });
});

describe('landing : section Tarifs', () => {
  async function landing(env: string | undefined) {
    return sous(env, () => {
      const Page = require('@/app/landing/page').default;
      return Page({ searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>;
    }).then(rendre);
  }

  it('production : la section d’avant, inchangée (deux cartes, aucun Coach+)', async () => {
    const html = await landing('production');
    const { plans } = require('@/data/landing');
    expect(html).not.toContain('Coach+');
    expect(html).not.toContain('data-plan=');
    expect(html).toContain(`${plans.coach.monthly} €`);
    expect(html).toContain(`${plans.box.monthly} €`);
  });

  it('preview : trois cartes Coach, Coach+, Box', async () => {
    const html = await landing('preview');
    expect(plansDeLaPage(html)).toEqual(['coach', 'coach_plus', 'box']);
    expect(html).toContain('/ mois TTC');
  });
});

describe('/pricing', () => {
  function pricing(env: string | undefined) {
    return sous(env, () => {
      const { LanguageProvider } = require('@/components/language-provider');
      return rendre(React.createElement(LanguageProvider, null, React.createElement(require('@/app/pricing/page').default)));
    });
  }

  it('production : l’ancienne page publique', () => {
    const html = pricing('production');
    expect(html).not.toContain('Coach+');
    expect(html).not.toContain('data-plan=');
    expect(html).toContain('Plan Complet');
  });

  it('preview : trois plans, sans le plan unique', () => {
    const html = pricing('preview');
    expect(plansDeLaPage(html)).toEqual(['coach', 'coach_plus', 'box']);
    expect(html).toContain('Trois plans.');
    expect(html).not.toContain('Plan Complet');
  });
});

describe('cartes : prix lus dans lib/plans.ts', () => {
  const carte = (html: string, id: string) => html.split(`data-plan="${id}"`)[1].split('</article>')[0];

  it.each([false, true])('annuel=%s : chaque carte montre le prix du plan', (annual) => {
    const { PLAN_IDS, monthlyDisplayEuros } = require('@/lib/plans');
    const { PlanCards } = require('@/components/landing-gym/plan-cards');
    const html = rendre(React.createElement(PlanCards, { locale: 'fr', annual }));
    for (const id of PLAN_IDS) {
      expect(carte(html, id)).toContain(`${monthlyDisplayEuros(id, annual ? 'annual' : 'monthly')} €`);
    }
    expect(html.includes('Facturé annuellement')).toBe(annual);
  });

  it('les montants attendus : 29 / 39 / 69 €, en annuel 23 / 31 / 55 €', () => {
    const { monthlyDisplayEuros } = require('@/lib/plans');
    expect(['coach', 'coach_plus', 'box'].map((p) => monthlyDisplayEuros(p, 'monthly'))).toEqual([29, 39, 69]);
    expect(['coach', 'coach_plus', 'box'].map((p) => monthlyDisplayEuros(p, 'annual'))).toEqual([23, 31, 55]);
  });

  it('un prix changé dans lib/plans.ts change la carte (aucun montant en dur)', () => {
    const html = sous('preview', () => {
      const plans = require('@/lib/plans');
      plans.PLANS.coach_plus.priceCents.monthly = 4700;
      const { PlanCards } = require('@/components/landing-gym/plan-cards');
      return rendre(React.createElement(PlanCards, { locale: 'en', annual: false }));
    });
    expect(carte(html, 'coach_plus')).toContain('47 €');
    expect(carte(html, 'coach_plus')).not.toContain('39 €');
  });
});
