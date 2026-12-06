// #482 lot 7d : plan choisi rappelé pendant la création (tunnel, étapes 1 à 3,
// et « Créer ma box »), et « espace coach » au lieu de « box » pour Coach et
// Coach+. Derrière OFFRES_PUBLIQUES : en production, rien ne change.
// Textes attendus repris des maquettes (Figma 296:4346, 4460, 4558, 4610).

// Le tunnel est un composant client à étapes, et Jest n'a pas de DOM : on le
// rend côté serveur en forçant l'étape (et la langue) par un useState simulé.
const force: { step?: string; lang?: string; result?: unknown; existe?: boolean; direct?: Map<unknown, unknown[]> } = {};
let nulls = 0;
let faux = 0;
jest.mock('react', () => {
  const vrai = jest.requireActual(require('path').join(process.cwd(), 'node_modules', 'react', 'index.js'));
  return {
    ...vrai,
    cache: (fn: unknown) => fn,
    useState: (init: unknown) => {
      // Appel direct du composant (hors rendu) : chaque setter note ses valeurs.
      if (force.direct) { const vus: unknown[] = []; const set = (v: unknown) => vus.push(v); force.direct.set(set, vus); return [init, set]; }
      if (init === 'account') { nulls = 0; faux = 0; if (force.step) return [force.step, () => {}]; }
      // Tunnel : le 1er useState(false) est « un compte existe déjà avec cet e-mail ».
      if (init === false && ++faux === 1 && force.existe) return [true, () => {}];
      if (init === 'fr' && force.lang) return [force.lang, () => {}];
      // Tunnel : le 4e useState(null) est le résultat de create-box (logo, aperçu, erreur, résultat).
      if (init === null && ++nulls === 4 && force.result) return [force.result, () => {}];
      return vrai.useState(init);
    },
  };
});
let planParam: string | null = null;
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(planParam === null ? '' : `plan=${planParam}`),
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }),
  usePathname: () => '/',
  redirect: (u: string) => { throw new Error(`REDIRECT ${u}`); },
}));
jest.mock('@/lib/supabase/server', () => ({
  getServerUser: async () => ({ id: 'u1', email: 'athlete.a@exemple.test' }),
  createClient: async () => ({}),
  getAdminBoxes: async () => [],
}));
jest.mock('@/components/landing/public-chrome.css', () => ({}));
jest.mock('@/app/landing/landing.css', () => ({}));

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PLANS, TRIAL_DAYS, estEspaceCoach, textePlan, type PlanId } from '@/lib/plans';
import { translations } from '@/lib/translations';

(globalThis as unknown as { React: typeof React }).React = React;

const ENV_AVANT = process.env.VERCEL_ENV;
afterEach(() => {
  if (ENV_AVANT === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = ENV_AVANT;
  force.step = force.lang = force.result = undefined;
  force.existe = undefined;
  force.direct = undefined;
  planParam = null;
});

const texte = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const prix = (p: PlanId) => PLANS[p].priceCents.monthly / 100;

// [?plan=, plan attendu, vocabulaire coach ?]
const CAS: [string | null, PlanId, boolean][] = [
  ['coach', 'coach', true],
  ['coach_plus', 'coach_plus', true],
  ['box', 'box', false],
  [null, 'box', false],
  ['gold', 'box', false],
];

const ESPACE = {
  etape1: ['Espace'],
  etape2: ['Créer ton espace coach', 'Logo de ton espace', 'Nom de ton espace *', 'Date de lancement', 'Espace :', 'Créer mon espace — Essai gratuit'],
  etape3: ['Espace créé avec succès !', "Partage ce code à tes athlètes pour qu'ils rejoignent ton espace dans l'app mobile."],
};
const BOX = {
  etape1: ['Box'],
  etape2: ['Créer ta box', 'Logo de la box', 'Nom de la box *', "Date d'ouverture de la salle", 'Box :', 'Créer ma box — Essai gratuit'],
  etape3: ['Box créée avec succès !', "Partage ce code à tes adhérents pour qu'ils rejoignent ta box dans l'app mobile."],
};

function tunnel(env: string, plan: string | null, step: 'account' | 'box' | 'done', lang?: 'en', existe?: boolean) {
  process.env.VERCEL_ENV = env;
  planParam = plan;
  force.step = step;
  force.existe = existe;
  force.lang = lang;
  if (step === 'done') force.result = { box_id: 'b', invite_code: 'AB12CD', trial_days: TRIAL_DAYS };
  let html = '';
  jest.isolateModules(() => {
    const { LanguageProvider } = require('@/components/language-provider');
    const { OFFRES_PUBLIQUES } = require('@/lib/plans');
    const OnboardingPage = require('@/app/pricing/onboarding/OnboardingPage').default;
    html = renderToStaticMarkup(
      React.createElement(LanguageProvider, null, React.createElement(OnboardingPage, { offres: OFFRES_PUBLIQUES })),
    );
  });
  return texte(html);
}

const COMPTE_COACH = 'Un compte existe déjà avec cet e-mail. Connecte-toi, puis crée ton espace coach depuis ton compte.';
const COMPTE_BOX = 'Un compte existe déjà avec cet e-mail. Connecte-toi, puis crée ta box depuis ton compte.';

const progression = (t: string) => t.match(/Compte (\S+) Terminé/)?.[1];

describe('lib/plans : textes du plan lus dans PLANS et TRIAL_DAYS', () => {
  it.each(['coach', 'coach_plus', 'box'] as PlanId[])('%s', (p) => {
    const fr = translations.fr.funnel.onboarding.planChoisi;
    const en = translations.en.funnel.onboarding.planChoisi;
    expect(textePlan(fr.price, p)).toBe(`${PLANS[p].label} · ${prix(p)} € / mois TTC`);
    expect(textePlan(fr.trial, p)).toBe(`Essai gratuit de ${TRIAL_DAYS} jours, sans carte bancaire.`);
    expect(textePlan(fr.doneValue, p)).toBe(`${PLANS[p].label} · ${prix(p)} € / mois TTC après l’essai`);
    expect(textePlan(en.price, p)).toBe(`${PLANS[p].label} · €${prix(p)} / month incl. tax`);
    expect(textePlan(en.trial, p)).toBe(`${TRIAL_DAYS}-day free trial, no card required.`);
  });

  it('espace coach : Coach et Coach+ seulement', () => {
    expect(([...(['coach', 'coach_plus', 'box'] as PlanId[]), null, undefined]).map((p) => estEspaceCoach(p))).toEqual([true, true, false, false, false]);
  });
});

describe('/pricing/onboarding avec les offres (preview)', () => {
  it.each(CAS)('?plan=%p : étape 1, bandeau %s et progression', (param, plan, coach) => {
    const t = tunnel('preview', param, 'account');
    expect(t).toContain(`Plan choisi ${PLANS[plan].label} · ${prix(plan)} € / mois TTC Essai gratuit de ${TRIAL_DAYS} jours, sans carte bancaire. Changer de plan`);
    expect(progression(t)).toBe((coach ? ESPACE : BOX).etape1[0]);
    expect(t).toContain('Créer un compte');
  });

  it.each(CAS)('?plan=%p : étape 2, bandeau %s et vocabulaire', (param, plan, coach) => {
    const t = tunnel('preview', param, 'box');
    expect(t).toContain(`Plan choisi ${PLANS[plan].label} · ${prix(plan)} € / mois TTC`);
    for (const s of (coach ? ESPACE : BOX).etape2) expect(t).toContain(s);
    for (const s of (coach ? BOX : ESPACE).etape2) expect(t).not.toContain(s);
  });

  it.each(CAS)('?plan=%p : étape 3, ligne du plan %s, pas de bandeau', (param, plan, coach) => {
    const t = tunnel('preview', param, 'done');
    expect(t).not.toContain('Plan choisi');
    expect(t).toContain(`Plan : ${PLANS[plan].label} · ${prix(plan)} € / mois TTC après l’essai`);
    for (const s of (coach ? ESPACE : BOX).etape3) expect(t).toContain(s);
    for (const s of (coach ? BOX : ESPACE).etape3) expect(t).not.toContain(s);
  });

  it.each(CAS)('?plan=%p : compte existant à l’étape 1, message %s', (param, _plan, coach) => {
    const t = tunnel('preview', param, 'account', undefined, true);
    expect(t).toContain(coach ? COMPTE_COACH : COMPTE_BOX);
    expect(t).not.toContain(coach ? COMPTE_BOX : COMPTE_COACH);
  });

  it('« Changer de plan » mène à /pricing', () => {
    process.env.VERCEL_ENV = 'preview';
    let html = '';
    jest.isolateModules(() => {
      const { PlanChoisi } = require('@/components/offres/PlanChoisi');
      html = renderToStaticMarkup(React.createElement(PlanChoisi, { plan: 'coach', textes: translations.fr.funnel.onboarding.planChoisi }));
    });
    expect(html).toMatch(/<a [^>]*href="\/pricing"[^>]*>Changer de plan<\/a>/);
  });

  it('anglais : bandeau, progression et étape 2 en anglais', () => {
    const t1 = tunnel('preview', 'coach_plus', 'account', 'en');
    expect(t1).toContain('Chosen plan Coach+ · €39 / month incl. tax 14-day free trial, no card required. Change plan');
    expect(t1).toMatch(/Account Space Done/);
    const t2 = tunnel('preview', 'coach', 'box', 'en');
    for (const s of ['Create your coach space', 'Your space name *', 'Launch date', 'Space:', 'Create my space — free trial']) expect(t2).toContain(s);
    const t3 = tunnel('preview', 'coach', 'done', 'en');
    expect(t3).toContain('Space created successfully!');
    expect(t3).toContain('Plan: Coach · €29 / month incl. tax after the trial');
    expect(tunnel('preview', 'coach_plus', 'account', 'en', true)).toContain('An account already exists with this email. Sign in, then create your coach space from your account.');
    expect(tunnel('preview', 'box', 'account', 'en', true)).toContain('An account already exists with this email. Sign in, then create your gym from your account.');
    const tb = tunnel('preview', 'box', 'box', 'en');
    expect(tb).toContain('Create your gym');
    expect(tb).not.toContain('Space');
  });
});

describe('/pricing/onboarding en production : rien ne change', () => {
  it.each(CAS)('?plan=%p : ni bandeau ni ligne de plan, textes « box »', (param) => {
    const t1 = tunnel('production', param, 'account');
    const t2 = tunnel('production', param, 'box');
    const t3 = tunnel('production', param, 'done');
    for (const t of [t1, t2, t3]) {
      expect(t).not.toContain('Plan choisi');
      expect(t).not.toContain('Plan :');
      expect(t).not.toMatch(/espace/i);
    }
    expect(progression(t1)).toBe('Box');
    expect(tunnel('production', param, 'account', undefined, true)).toContain(COMPTE_BOX);
    for (const s of BOX.etape2) expect(t2).toContain(s);
    for (const s of BOX.etape3) expect(t3).toContain(s);
  });
});

describe('/compte/creer-ma-box', () => {
  async function page(env: string, plan: string | null) {
    process.env.VERCEL_ENV = env;
    let Page: (p: unknown) => Promise<React.ReactElement> = async () => React.createElement('div');
    jest.isolateModules(() => { Page = require('@/app/compte/creer-ma-box/page').default; });
    const el = await Page({ searchParams: Promise.resolve(plan === null ? {} : { plan }) });
    return texte(renderToStaticMarkup(el));
  }

  const COACH = ['Créer mon espace coach', 'Ouvre ton espace coach, depuis ce compte.', 'L’espace sera rattaché à ce compte, qui en deviendra le gérant.', 'Nom de ton espace *', 'Date de lancement'];
  const BOX_PAGE = ['Créer ma box', "Ouvre l'espace gérant de ta salle, depuis ce compte.", 'La box sera rattachée à ce compte, qui en deviendra le gérant.', 'Nom de la box *', "Date d'ouverture"];

  it.each(CAS)('preview, ?plan=%p : bandeau %s et vocabulaire', async (param, plan, coach) => {
    const t = await page('preview', param);
    expect(t).toContain(`Plan choisi ${PLANS[plan].label} · ${prix(plan)} € / mois TTC Essai gratuit de ${TRIAL_DAYS} jours, sans carte bancaire. Changer de plan`);
    for (const s of coach ? COACH : BOX_PAGE) expect(t).toContain(s);
    for (const s of coach ? BOX_PAGE : COACH) expect(t).not.toContain(s);
  });

  it.each(CAS)('production, ?plan=%p : ni bandeau, ni « espace coach »', async (param) => {
    const t = await page('production', param);
    expect(t).not.toContain('Plan choisi');
    for (const s of BOX_PAGE) expect(t).toContain(s);
    expect(t).not.toContain('espace coach');
  });
});

describe('/compte/creer-ma-box : nom requis', () => {
  // Le composant est appelé directement (useState simulé) ; « Créer » sans nom.
  function erreur(espaceCoach: boolean): unknown[] {
    force.direct = new Map();
    let Form: (p: unknown) => React.ReactElement = () => React.createElement('div');
    jest.isolateModules(() => { Form = require('@/app/compte/creer-ma-box/CreateBoxForm').default; });
    const bouton = (el: any): any => {
      if (!el || typeof el !== 'object') return null;
      if (el.props?.['data-testid'] === 'box-creer') return el;
      for (const k of ([] as any[]).concat(el.props?.children ?? [])) { const b = bouton(k); if (b) return b; }
      return null;
    };
    bouton(Form({ email: 'a@b.c', plan: espaceCoach ? 'coach' : 'box', espaceCoach })).props.onClick();
    return [...force.direct.values()].flat().filter((v) => typeof v === 'string');
  }

  it('coach et coach_plus : « Le nom de l’espace est requis. »', () => {
    expect(erreur(true)).toEqual(['Le nom de l’espace est requis.']);
  });

  it('box : « Le nom de la box est requis. »', () => {
    expect(erreur(false)).toEqual(['Le nom de la box est requis.']);
  });

  it.each(CAS)('la page passe le bon vocabulaire au formulaire (?plan=%p)', async (param, _plan, coach) => {
    process.env.VERCEL_ENV = 'preview';
    let Page: (p: unknown) => Promise<React.ReactElement> = async () => React.createElement('div');
    let Form: unknown;
    jest.isolateModules(() => {
      Page = require('@/app/compte/creer-ma-box/page').default;
      Form = require('@/app/compte/creer-ma-box/CreateBoxForm').default;
    });
    const trouve = (el: any): any => {
      if (!el || typeof el !== 'object') return null;
      if (el.type === Form) return el;
      for (const k of ([] as any[]).concat(el.props?.children ?? [])) { const f = trouve(k); if (f) return f; }
      return null;
    };
    const el = await Page({ searchParams: Promise.resolve(param === null ? {} : { plan: param }) });
    expect(trouve(el).props.espaceCoach).toBe(coach);
  });
});
