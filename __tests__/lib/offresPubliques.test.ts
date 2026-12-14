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

  it('lien sous les cartes : « Voir les tarifs » en preview, l’ancien libellé en production', async () => {
    const lien = (html: string) => html.split('id="tarifs"')[1].split('</section>')[0].match(/<a class="text-link" href="\/pricing">([^<]*)</)?.[1];
    expect(lien(await landing('preview'))).toBe('Voir les tarifs');
    expect(lien(await landing('production'))).toBe('Comparer toutes les fonctionnalités');
  });

  it('FAQ de l’accueil : inchangée en production, réécrite en preview', async () => {
    const { translations, FAQ_ESSAI } = require('@/data/landing');
    const avant = translations.fr.faq.entries[FAQ_ESSAI].answer;
    const prod = await landing('production');
    expect(prod).toContain(avant.replace(/’/g, '’'));
    expect(prod).not.toContain(translations.fr.offres.faqTrialAnswer);
    const preview = await landing('preview');
    expect(preview).toContain(translations.fr.offres.faqTrialAnswer);
    expect(preview).not.toContain(avant);
  });
});

describe('textes faux avec trois plans (accueil, /coachs)', () => {
  const { translations, faqEntries, coachsStats, FAQ_ESSAI, FAQ_MULTI, STAT_ESSAI } = require('@/data/landing');

  it('les indices visent bien les textes du plan Box et du plan Multi', () => {
    expect(translations.fr.faq.entries[FAQ_ESSAI].answer).toMatch(/plan Box/);
    expect(translations.en.faq.entries[FAQ_ESSAI].answer).toMatch(/Box plan/);
    expect(translations.fr.faq.entries[FAQ_MULTI].answer).toMatch(/plan Multi/);
    expect(translations.en.faq.entries[FAQ_MULTI].answer).toMatch(/Multi plan/);
    expect(translations.fr.coachs.stats[STAT_ESSAI].label).toMatch(/plan Box/);
    expect(translations.en.coachs.stats[STAT_ESSAI].label).toMatch(/Box plan/);
  });

  it.each(['fr', 'en'])('%s, production : FAQ et chiffres identiques à avant', (l) => {
    const t = translations[l];
    expect(faqEntries(l, false)).toEqual(t.faq.entries.map((e: object, i: number) => ({ ...e, i })));
    expect(coachsStats(l, false)).toEqual(t.coachs.stats);
  });

  it.each(['fr', 'en'])('%s, offres : plus de plan Box ni de plan Multi', (l) => {
    const faq = faqEntries(l, true);
    expect(faq.map((e: { i: number }) => e.i)).not.toContain(FAQ_MULTI);
    expect(faq).toHaveLength(translations[l].faq.entries.length - 1);
    const textes = JSON.stringify([faq, coachsStats(l, true)]);
    expect(textes).not.toMatch(/plan Box|Box plan|Multi/);
    expect(faq.find((e: { i: number }) => e.i === FAQ_ESSAI).answer).toBe(translations[l].offres.faqTrialAnswer);
    expect(coachsStats(l, true)[STAT_ESSAI].label).toBe(translations[l].offres.trialStat);
  });

  it('/coachs : chiffre d’avant en production, trois plans en preview', async () => {
    const page = (env: string) => sous(env, () => {
      const Page = require('@/app/coachs/page').default;
      return Page({ searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>;
    }).then(rendre);
    expect(await page('production')).toContain(translations.fr.coachs.stats[STAT_ESSAI].label);
    const preview = await page('preview');
    expect(preview).toContain(translations.fr.offres.trialStat);
    expect(preview).not.toContain(translations.fr.coachs.stats[STAT_ESSAI].label);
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

  it('FAQ en tutoiement', () => {
    const { translations } = require('@/data/landing');
    expect(JSON.stringify(translations.fr.offres.page.faq)).not.toMatch(/\b(vous|votre|vos)\b/i);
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

  it.each(['fr', 'en'])('%s : la carte Box n’annonce plus la programmation automatique', (locale) => {
    const { PlanCards } = require('@/components/landing-gym/plan-cards');
    const html = rendre(React.createElement(PlanCards, { locale, annual: false }));
    expect(html).not.toMatch(/programmation automatique|automatic programming/i);
    expect(carte(html, 'box').match(/<li>/g)).toHaveLength(4);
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
