// Droits et usage du plan d'une box (#482, lot 5 PR 4) : menus, garde des
// pages, bandeaux de limite. Textes des bandeaux : maquettes 281:12342 et 281:12783.

import {
  bandeauAthletes, coachPossible, ligneUsage, niveauLimite, pagesMasquees, parseBoxPlan, refusDePage, type BoxPlan,
} from '@/lib/planDroits';
import { rolesHorsPlan } from '@/lib/memberRoles';

const DROITS = {
  coach: { max_athletes: 30, max_coachs: 1, cogerants: false, formules: [], comptoir: false, formats_tournoi: [], annuaire: false, codes_promo: false },
  coach_plus: { max_athletes: 70, max_coachs: 3, cogerants: false, formules: ['subscription'], comptoir: false, formats_tournoi: ['simple'], annuaire: true, codes_promo: false },
  box: { max_athletes: null, max_coachs: null, cogerants: true, formules: ['subscription', 'drop_in', 'pack', 'trial'], comptoir: true, formats_tournoi: ['simple', 'bracket', 'swiss', 'league_div'], annuaire: true, codes_promo: true },
} as const;

const plan = (id: keyof typeof DROITS, athletes = 0, coachs = 1): BoxPlan =>
  parseBoxPlan({ plan: id, droits: DROITS[id], usage: { athletes, coachs } })!;

describe('parseBoxPlan', () => {
  it('lit la réponse de get_box_plan_droits', () => {
    expect(plan('coach', 25)).toEqual({ plan: 'coach', droits: { ...DROITS.coach }, usage: { athletes: 25, coachs: 1 } });
    expect(plan('box').droits.max_athletes).toBeNull();
  });
  it('réponse illisible : null (rien ne sera masqué)', () => {
    expect(parseBoxPlan(null)).toBeNull();
    expect(parseBoxPlan({ plan: 'gold', droits: {}, usage: {} })).toBeNull();
    expect(parseBoxPlan({ plan: 'coach' })).toBeNull();
  });
});

describe('menus et garde des pages', () => {
  it('Coach : ni Formules, ni Abonnés, ni Tournois', () => {
    expect(pagesMasquees(plan('coach'))).toEqual(['/plans', '/subscribers', '/tournaments']);
  });
  it('Coach+ et Box : tout', () => {
    expect(pagesMasquees(plan('coach_plus'))).toEqual([]);
    expect(pagesMasquees(plan('box'))).toEqual([]);
  });
  it('plan illisible : rien n’est masqué', () => {
    expect(pagesMasquees(null)).toEqual([]);
    expect(refusDePage(null, '/plans')).toBeNull();
  });
  it('page non incluse : plan actuel et plan requis', () => {
    for (const page of ['/plans', '/subscribers', '/tournaments'] as const) {
      expect(refusDePage(plan('coach'), page)).toEqual({ plan: 'coach', requis: 'coach_plus' });
      expect(refusDePage(plan('coach_plus'), page)).toBeNull();
      expect(refusDePage(plan('box'), page)).toBeNull();
    }
  });
  it('Tournois suit les formats, Formules et Abonnés suivent les formules', () => {
    const sansTournoi = parseBoxPlan({ plan: 'coach_plus', droits: { ...DROITS.coach_plus, formats_tournoi: [] }, usage: {} })!;
    expect(pagesMasquees(sansTournoi)).toEqual(['/tournaments']);
  });
});

describe('niveauLimite', () => {
  it('80 % de la limite, puis limite atteinte', () => {
    expect(niveauLimite(23, 30)).toBe('libre');
    expect(niveauLimite(24, 30)).toBe('proche');
    expect(niveauLimite(25, 30)).toBe('proche');
    expect(niveauLimite(29, 30)).toBe('proche');
    expect(niveauLimite(30, 30)).toBe('atteinte');
    expect(niveauLimite(31, 30)).toBe('atteinte');
    expect(niveauLimite(55, 70)).toBe('libre');
    expect(niveauLimite(56, 70)).toBe('proche');
    expect(niveauLimite(70, 70)).toBe('atteinte');
  });
  it('sans limite : toujours libre', () => {
    expect(niveauLimite(5000, null)).toBe('libre');
  });
});

describe('bandeauAthletes', () => {
  it('Coach à 25 sur 30 : textes de la maquette', () => {
    expect(bandeauAthletes(plan('coach', 25))).toEqual({
      niveau: 'proche',
      title: 'Tu approches de la limite de ton plan',
      body: 'Ta box compte 25 athlètes actifs sur les 30 du plan Coach. Le plan Coach+ va jusqu’à 70 athlètes.',
      action: 'Voir Coach+',
    });
  });
  it('Coach à 30 : limite atteinte, textes de la maquette', () => {
    expect(bandeauAthletes(plan('coach', 30))).toEqual({
      niveau: 'atteinte',
      title: 'Limite du plan Coach atteinte',
      body: 'Ta box compte 30 athlètes actifs, la limite de ton plan. Passe à Coach+ pour en inviter jusqu’à 70. Aucun athlète déjà inscrit n’est retiré.',
      action: 'Passer à Coach+',
    });
  });
  it('Coach+ à 56 puis à 70 : le plan Box, sans limite', () => {
    expect(bandeauAthletes(plan('coach_plus', 56))).toEqual({
      niveau: 'proche',
      title: 'Tu approches de la limite de ton plan',
      body: 'Ta box compte 56 athlètes actifs sur les 70 du plan Coach+. Le plan Box n’a pas de limite d’athlètes.',
      action: 'Voir Box',
    });
    expect(bandeauAthletes(plan('coach_plus', 70))).toEqual({
      niveau: 'atteinte',
      title: 'Limite du plan Coach+ atteinte',
      body: 'Ta box compte 70 athlètes actifs, la limite de ton plan. Passe à Box pour en inviter sans limite. Aucun athlète déjà inscrit n’est retiré.',
      action: 'Passer à Box',
    });
  });
  it('sous 80 %, plan Box ou plan illisible : aucun bandeau', () => {
    expect(bandeauAthletes(plan('coach', 23))).toBeNull();
    expect(bandeauAthletes(plan('coach_plus', 55))).toBeNull();
    expect(bandeauAthletes(plan('box', 900))).toBeNull();
    expect(bandeauAthletes(null)).toBeNull();
  });
});

describe('ligneUsage (bandeau du plan)', () => {
  it('maquette 281:21883', () => {
    expect(ligneUsage(plan('coach', 25, 1))).toBe('25 athlètes actifs sur 30 · 1 coach sur 1');
  });
  it('singulier, pluriel, sans limite', () => {
    expect(ligneUsage(plan('coach_plus', 1, 2))).toBe('1 athlète actif sur 70 · 2 coachs sur 3');
    expect(ligneUsage(plan('box', 120, 4))).toBe('120 athlètes actifs · 4 coachs');
  });
});

describe('coachs et co-gérants', () => {
  it('Coach : aucun coach de plus (le gérant compte pour un)', () => {
    expect(coachPossible(plan('coach', 0, 1))).toBe(false);
    expect(coachPossible(plan('coach_plus', 0, 2))).toBe(true);
    expect(coachPossible(plan('coach_plus', 0, 3))).toBe(false);
    expect(coachPossible(plan('box', 0, 40))).toBe(true);
    expect(coachPossible(null)).toBe(true);
  });
  it('rôles grisés avec leur raison', () => {
    expect(rolesHorsPlan(plan('coach', 0, 1), 'member')).toEqual({
      coach: 'Limite du plan Coach atteinte : 1 coach, gérant compris.',
      owner: 'Les co-gérants sont réservés au plan Box.',
    });
    expect(rolesHorsPlan(plan('coach_plus', 0, 3), 'member').coach).toBe('Limite du plan Coach+ atteinte : 3 coachs, gérant compris.');
    expect(rolesHorsPlan(plan('coach_plus', 0, 2), 'member')).toEqual({ owner: 'Les co-gérants sont réservés au plan Box.' });
    expect(rolesHorsPlan(plan('box', 0, 9), 'member')).toEqual({});
    expect(rolesHorsPlan(null, 'member')).toEqual({});
  });
  it('le rôle déjà tenu n’est jamais grisé (on peut le garder ou le quitter)', () => {
    expect(rolesHorsPlan(plan('coach_plus', 0, 3), 'coach').coach).toBeUndefined();
    expect(rolesHorsPlan(plan('coach', 0, 1), 'owner').owner).toBeUndefined();
  });
});
