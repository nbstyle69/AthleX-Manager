// Refus de plan rendus par la base (#482) : reconnus et traduits.

import {
  blocageEnClair, descenteRefusFromError, descenteRefuseeMessage, parseDescenteRefus, planRefusCode, planRefusMessage,
} from '@/lib/planRefus';

const REFUS = { code: 'PLAN_DESCENTE', plan_actuel: 'box', plan_cible: 'coach', blocages: [
  { code: 'athletes', compte: 42, limite: 30 }, { code: 'coachs', compte: 2, limite: 1 }, { code: 'formules', compte: 3, types: ['subscription'] },
], message: 'technique' };

describe('planRefusCode', () => {
  it('reconnaît PLAN_DESCENTE et PLAN_LIMITE (23514 + préfixe du message)', () => {
    expect(planRefusCode({ code: '23514', message: 'PLAN_DESCENTE: x' })).toBe('PLAN_DESCENTE');
    expect(planRefusCode({ code: '23514', message: 'PLAN_LIMITE: x' })).toBe('PLAN_LIMITE');
  });
  it('rien d’autre n’est un refus de plan', () => {
    expect(planRefusCode(null)).toBeNull();
    expect(planRefusCode({ code: '23514', message: 'violates check constraint' })).toBeNull();
    expect(planRefusCode({ code: '42501', message: 'PLAN_DESCENTE: x' })).toBeNull();
    expect(planRefusCode({ code: '23514', message: 'erreur PLAN_DESCENTE: x' })).toBeNull();
    expect(planRefusCode({ code: '23514' })).toBeNull();
  });
});

describe('parseDescenteRefus', () => {
  it('objet ou texte JSON : plan visé et blocages connus seulement', () => {
    const attendu = { code: 'PLAN_DESCENTE', plan_cible: 'coach', blocages: REFUS.blocages };
    expect(parseDescenteRefus(REFUS)).toEqual(attendu);
    expect(parseDescenteRefus(JSON.stringify(REFUS))).toEqual(attendu);
    expect(parseDescenteRefus({ ...REFUS, blocages: [{ code: 'inconnu', compte: 1 }, { code: 'athletes', compte: 'x' }, null, REFUS.blocages[0]] })!.blocages).toEqual([REFUS.blocages[0]]);
  });
  it('NULL de la base (pas de blocage), texte illisible, autre code, plan inconnu : null', () => {
    expect(parseDescenteRefus(null)).toBeNull();
    expect(parseDescenteRefus('pas du json')).toBeNull();
    expect(parseDescenteRefus({ ...REFUS, code: 'PLAN_LIMITE' })).toBeNull();
    expect(parseDescenteRefus({ ...REFUS, plan_cible: 'complete' })).toBeNull();
    expect(parseDescenteRefus({ ...REFUS, blocages: 'x' })).toBeNull();
  });
  it('porté par le DETAIL d’une erreur d’écriture', () => {
    expect(descenteRefusFromError({ code: '23514', message: 'PLAN_DESCENTE: x', details: JSON.stringify(REFUS) })!.blocages).toHaveLength(3);
    expect(descenteRefusFromError({ code: '23514', message: 'PLAN_LIMITE: x', details: JSON.stringify(REFUS) })).toBeNull();
    expect(descenteRefusFromError({ code: '23514', message: 'PLAN_DESCENTE: x' })).toBeNull();
  });
});

describe('messages en clair', () => {
  it('chaque blocage, singulier et pluriel', () => {
    expect(blocageEnClair({ code: 'athletes', compte: 42, limite: 30 })).toBe('42 athlètes actifs (30 au plus)');
    expect(blocageEnClair({ code: 'athletes', compte: 1 })).toBe('1 athlète actif');
    expect(blocageEnClair({ code: 'coachs', compte: 2, limite: 1 })).toBe('2 coachs (1 au plus)');
    expect(blocageEnClair({ code: 'cogerants', compte: 1 })).toBe('1 co-gérant');
    expect(blocageEnClair({ code: 'cogerants', compte: 2, limite: 0 })).toBe('2 co-gérants');
    expect(blocageEnClair({ code: 'formules', compte: 3 })).toBe('3 formules actives');
    expect(blocageEnClair({ code: 'tournois', compte: 1 })).toBe('1 tournoi en cours');
  });
  it('bandeau de la maquette (282:1657) : titre au plan visé, liste rendue par la base', () => {
    expect(descenteRefuseeMessage(parseDescenteRefus(REFUS)!)).toEqual({
      title: 'Tu ne peux pas descendre au plan Coach pour l’instant',
      body: 'Ta box dépasse ce plan : 42 athlètes actifs (30 au plus), 2 coachs (1 au plus), 3 formules actives. Règle ces points, puis réessaie.',
    });
    expect(descenteRefuseeMessage({ code: 'PLAN_DESCENTE', plan_cible: 'coach_plus', blocages: [] })).toEqual({
      title: 'Tu ne peux pas descendre au plan Coach+ pour l’instant',
      body: 'Ta box dépasse ce plan. Règle ces points, puis réessaie.',
    });
  });
  it('message de repli, jamais le texte technique', () => {
    expect(planRefusMessage('PLAN_DESCENTE')).toBe('Ta box dépasse le plan visé : le changement n’a pas été fait.');
    expect(planRefusMessage('PLAN_LIMITE')).toBe('Ce changement n’est pas inclus dans le plan de ta box.');
  });
});

// ── PR 4 : refus de limite (PLAN_LIMITE) traduits depuis le DETAIL et le HINT ──
import { limiteRefuseeMessage, parseLimiteRefus, planRefusEnClair } from '@/lib/planRefus';
import { reactivationErrorBox } from '@/lib/memberReactivation';
import { roleErrorMessage } from '@/lib/memberRoles';

const limite = (o: Record<string, unknown>) => ({
  code: 'PLAN_LIMITE', contexte: 'athlete', valeur: null, plan: 'coach', plan_requis: 'coach_plus', limite: 30, usage: 30,
  message: 'Plan Coach : technique', ...o,
});
const erreur = (detail: unknown, hint: string | null = 'coach_plus') => ({
  code: '23514', message: 'PLAN_LIMITE: Plan Coach : technique', details: detail === null ? null : JSON.stringify(detail), hint,
});

describe('parseLimiteRefus', () => {
  it('objet ou texte JSON', () => {
    const attendu = { code: 'PLAN_LIMITE', contexte: 'athlete', valeur: null, plan: 'coach', plan_requis: 'coach_plus', limite: 30, usage: 30 };
    expect(parseLimiteRefus(limite({}))).toEqual(attendu);
    expect(parseLimiteRefus(JSON.stringify(limite({})))).toEqual(attendu);
  });
  it('contexte ou plan inconnu, autre code : null', () => {
    expect(parseLimiteRefus(limite({ contexte: 'piscine' }))).toBeNull();
    expect(parseLimiteRefus(limite({ plan_requis: 'gold' }))).toBeNull();
    expect(parseLimiteRefus(limite({ code: 'PLAN_DESCENTE' }))).toBeNull();
    expect(parseLimiteRefus('pas du json')).toBeNull();
  });
});

describe('limiteRefuseeMessage : un message clair par contexte', () => {
  const cas: Array<[Record<string, unknown>, string]> = [
    [{}, 'Ta box compte 30 athlètes actifs, la limite du plan Coach. Passe au plan Coach+ depuis Réglages.'],
    [{ plan: 'coach_plus', plan_requis: 'box', limite: 70, usage: 70 }, 'Ta box compte 70 athlètes actifs, la limite du plan Coach+. Passe au plan Box depuis Réglages.'],
    [{ contexte: 'coach', limite: 1, usage: 1 }, 'Ta box compte 1 coach, gérant compris, la limite du plan Coach. Passe au plan Coach+ depuis Réglages.'],
    [{ contexte: 'coach', plan: 'coach_plus', plan_requis: 'box', limite: 3, usage: 3 }, 'Ta box compte 3 coachs, gérant compris, la limite du plan Coach+. Passe au plan Box depuis Réglages.'],
    [{ contexte: 'cogerant', plan_requis: 'box', limite: null, usage: null }, 'Les co-gérants sont réservés au plan Box. Passe au plan Box depuis Réglages.'],
    [{ contexte: 'formule', valeur: 'subscription', limite: null, usage: null }, 'Les formules d’abonnement ne sont pas incluses dans le plan Coach. Passe au plan Coach+ depuis Réglages.'],
    [{ contexte: 'formule', valeur: 'drop_in', plan: 'coach_plus', plan_requis: 'box' }, 'Les formules Drop-in, Carnet et Essai sont réservées au plan Box. Passe au plan Box depuis Réglages.'],
    [{ contexte: 'comptoir', plan: 'coach_plus', plan_requis: 'box' }, 'Les ventes au comptoir sont réservées au plan Box. Passe au plan Box depuis Réglages.'],
    [{ contexte: 'tournoi', valeur: 'simple' }, 'Les tournois ne sont pas inclus dans le plan Coach. Passe au plan Coach+ depuis Réglages.'],
    [{ contexte: 'tournoi', valeur: 'bracket', plan: 'coach_plus', plan_requis: 'box' }, 'Ce format de tournoi est réservé au plan Box. Passe au plan Box depuis Réglages.'],
    [{ contexte: 'code_promo', plan: 'coach_plus', plan_requis: 'box' }, 'Les codes promo sont réservés au plan Box. Passe au plan Box depuis Réglages.'],
    [{ contexte: 'annuaire' }, 'L’annuaire AthleX n’est pas inclus dans le plan Coach. Passe au plan Coach+ depuis Réglages.'],
  ];
  it.each(cas)('%j', (o, attendu) => {
    expect(limiteRefuseeMessage(parseLimiteRefus(limite(o))!)).toBe(attendu);
  });
});

describe('planRefusEnClair', () => {
  it('PLAN_LIMITE : le DETAIL donne le message, jamais le texte technique', () => {
    const m = planRefusEnClair(erreur(limite({})));
    expect(m).toBe('Ta box compte 30 athlètes actifs, la limite du plan Coach. Passe au plan Coach+ depuis Réglages.');
    expect(m).not.toContain('technique');
    expect(m).not.toContain('PLAN_LIMITE');
  });
  it('DETAIL absent ou illisible : le HINT nomme le plan requis', () => {
    expect(planRefusEnClair(erreur(null, 'box'))).toBe('Ce n’est pas inclus dans le plan de ta box. Passe au plan Box depuis Réglages.');
    expect(planRefusEnClair({ ...erreur(null), details: '{cassé' })).toBe('Ce n’est pas inclus dans le plan de ta box. Passe au plan Coach+ depuis Réglages.');
  });
  it('ni DETAIL ni HINT : message générique', () => {
    expect(planRefusEnClair(erreur(null, null))).toBe(planRefusMessage('PLAN_LIMITE'));
  });
  it('PLAN_DESCENTE : la liste des blocages', () => {
    expect(planRefusEnClair({ code: '23514', message: 'PLAN_DESCENTE: x', details: JSON.stringify(REFUS) }))
      .toBe('Tu ne peux pas descendre au plan Coach pour l’instant. Ta box dépasse ce plan : 42 athlètes actifs (30 au plus), 2 coachs (1 au plus), 3 formules actives. Règle ces points, puis réessaie.');
    expect(planRefusEnClair({ code: '23514', message: 'PLAN_DESCENTE: x' })).toBe(planRefusMessage('PLAN_DESCENTE'));
  });
  it('toute autre erreur : null, l’appelant garde son message', () => {
    expect(planRefusEnClair(null)).toBeNull();
    expect(planRefusEnClair({ code: '23505', message: 'duplicate key' })).toBeNull();
    expect(planRefusEnClair({ code: '42501', message: 'PLAN_LIMITE: x' })).toBeNull();
  });
});

describe('points d’écriture qui passent par planRefusEnClair', () => {
  it('rôle refusé par le plan (page Membres)', () => {
    expect(roleErrorMessage(erreur(limite({ contexte: 'coach', limite: 1, usage: 1 }))))
      .toBe('Ta box compte 1 coach, gérant compris, la limite du plan Coach. Passe au plan Coach+ depuis Réglages.');
    expect(roleErrorMessage({ code: '42501' })).toBe('Seul le gérant principal de la box peut nommer ou retirer un co-gérant.');
  });
  it('réactivation refusée par la limite d’athlètes', () => {
    expect(reactivationErrorBox(erreur(limite({})))).toEqual({
      kind: 'info', title: 'Réactivation impossible',
      body: 'Ta box compte 30 athlètes actifs, la limite du plan Coach. Passe au plan Coach+ depuis Réglages.',
    });
  });
  const fs = require('fs') as typeof import('fs');
  const lire = (p: string) => fs.readFileSync(p, 'utf8');
  it.each([
    'app/(dashboard)/invitations/page.tsx',
    'components/invitations/CsvImport.tsx',
    'components/plans/MembershipPlansSection.tsx',
    'components/tournaments/TournamentForm.tsx',
    'components/programs/AthleteProgramsWorkspace.tsx',
    'lib/comptoir/cashPayment.ts',
    'lib/memberRoles.ts',
    'lib/memberReactivation.ts',
    'app/api/promo-codes/route.ts',
  ])('%s traduit le refus', (p) => {
    expect(lire(p)).toContain('planRefusEnClair(');
  });
  it('Formules : l’enregistrement ET l’activation traduisent le refus', () => {
    const s = lire('components/plans/MembershipPlansSection.tsx');
    expect(s).toMatch(/function planWriteMessage[\s\S]{0,300}?const plan = planRefusEnClair\(error\);/);
    expect(s).toContain('body: planRefusEnClair(error) ??');
  });
});
