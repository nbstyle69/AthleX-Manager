// Page de paiement d'une box (#482, lot 5 PR 2) : les textes sont ceux des
// cartes de tarifs validées dans Figma (cadre 272:13081), à la lettre.

import { translations } from '@/lib/translations';
import { PLAN_IDS } from '@/lib/plans';

const fr = translations.fr.funnel.boxCheckout;
const en = translations.en.funnel.boxCheckout;

describe('textes de la page de paiement d’une box', () => {
  it('nom, accroche et liste de chaque plan : ceux de la maquette', () => {
    expect(fr.plans).toEqual({
      coach: {
        name: 'Coach',
        tagline: 'Pour les coachs indépendants.',
        features: ['Jusqu’à 30 athlètes', 'App mobile pour tes athlètes', 'Whiteboard et éditeur de WOD', 'Planning et réservations', 'Vente de programmes en ligne'],
      },
      coach_plus: {
        name: 'Coach+',
        tagline: 'Pour les coachs qui développent leur activité.',
        features: ['Tout le plan Coach', 'Jusqu’à 70 athlètes', 'Jusqu’à 3 coachs', 'Abonnements de coaching mensuels', 'Tournoi classique et annuaire AthleX'],
      },
      box: {
        name: 'Box',
        tagline: 'Pour les box Functional et Hybrid. Tout compris.',
        features: ['Tout le plan Coach+', 'Membres et coachs illimités', 'Abonnements de salle et comptoir', 'Tous les formats de tournoi', 'Programmation automatique, activée par AthleX'],
      },
    });
  });

  it('mentions de prix et réassurance : celles de la maquette', () => {
    expect(fr.monthly).toBe('Mensuel');
    expect(fr.annual).toBe('Annuel');
    expect(fr.annualDiscount).toBe('−20 %');
    expect(fr.perMonth).toBe('/ mois TTC');
    expect(fr.annualBilled).toBe('Facturé annuellement');
    expect(fr.reassurance).toBe('Prix TTC · Paiements sécurisés par Stripe · 14 jours d’essai sans carte bancaire · Annulable à tout moment');
  });

  it('plus aucune mention de 30 jours ni de l’offre Fondateur sur cette page et dans l’onboarding', () => {
    const textes = JSON.stringify([fr, en, translations.fr.funnel.onboarding, translations.en.funnel.onboarding]);
    expect(textes).not.toMatch(/30 jours|30-day|30 days|Fondateur|Founder/);
  });

  it('la version anglaise couvre les mêmes plans, avec autant de lignes', () => {
    for (const id of PLAN_IDS) {
      expect(en.plans[id].features).toHaveLength(fr.plans[id].features.length);
      expect(en.plans[id].name).toBe(fr.plans[id].name);
    }
  });
});
