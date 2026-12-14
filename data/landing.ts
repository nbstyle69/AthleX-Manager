export type Locale = "fr" | "en";

// Prix affichés (€ / mois). Les montants facturés vivent dans Stripe
// (STRIPE_PRICE_MONTHLY_ID / STRIPE_PRICE_ANNUAL_ID) : garder ces chiffres alignés.
export const plans = {
  coach: { monthly: 39, annual: 32 },
  box: { monthly: 79, annual: 62 },
};

// Pages détaillées : /athletes (lot 2) et /coachs (lot 3).
export const athletesHref = "/athletes";
export const coachsHref = "/coachs";

// Lien interne qui garde la langue : ?lang=en sur les pages de la landing,
// et /landing devant une ancre de l'accueil quand on n'y est pas.
export function pageHref(target: string, locale: Locale, onHome: boolean) {
  const q = locale === "en" ? "?lang=en" : "";
  if (target.startsWith("#")) return onHome ? target : `/landing${q}${target}`;
  if (["/landing", "/athletes", "/coachs"].includes(target)) return target + q;
  return target;
}

// Questions affichées sur l'accueil (indices dans faq.entries) ; « Voir toutes
// les questions » déplie les autres.
export const homeFaq = [0, 1, 2, 4, 5];

// Trois offres affichées (OFFRES_PUBLIQUES, lib/plans.ts) : la FAQ de l’accueil
// et un chiffre de /coachs citent encore l’essai du plan Box et le plan Multi.
// Sans offres (production), les textes d’avant, inchangés.
export const FAQ_ESSAI = 0; // « carte bancaire » : réponse réécrite
export const FAQ_MULTI = 3; // « plusieurs boxs » : ne parle que du plan Multi, retirée
export const STAT_ESSAI = 1; // « 14 j d’essai du plan Box »

type Translations = (typeof translations)["fr"];

export function faqEntries(locale: Locale, offres: boolean) {
  const t: Translations = translations[locale];
  return t.faq.entries
    .map((item, i) => ({
      ...item,
      answer: offres && i === FAQ_ESSAI ? t.offres.faqTrialAnswer : item.answer,
      i,
    }))
    .filter(({ i }) => !offres || i !== FAQ_MULTI);
}

export function coachsStats(locale: Locale, offres: boolean) {
  const t: Translations = translations[locale];
  return t.coachs.stats.map((stat, i) =>
    offres && i === STAT_ESSAI ? { ...stat, label: t.offres.trialStat } : stat,
  );
}

export const translations = {
  fr: {
    meta: {
      title: "AthleX — Ta box. Ton entraînement. Une seule plateforme.",
      description:
        "La plateforme Functional, Hybrid et Musculation pour ta box : l’app pour t’entraîner, la console pour la piloter. Découvre AthleX et AthleX Manager.",
    },
    nav: {
      athletes: "Athlètes",
      coachs: "Box & coachs",
      pricing: "Tarifs",
      faq: "FAQ",
      find: "Trouver une box",
      ranking: "Classement",
      login: "Connexion",
      trial: "Essai gratuit",
      menu: "Ouvrir le menu",
      close: "Fermer le menu",
      main: "Navigation principale",
      language: "Langue",
      skip: "Aller au contenu",
    },
    common: {
      create: "Créer ma box",
      signup: "Créer mon compte athlète",
      trial: "Essai gratuit 14 jours",
      download: "Télécharger sur",
      available: "Disponible sur",
      appStore: "App Store",
      playStore: "Google Play",
    },
    hero: {
      eyebrow: "FUNCTIONAL · HYBRID · MUSCULATION",
      title: "Une plateforme unique conçue pour tous.",
      subtitle:
        "L’app pour t’entraîner, la console pour la piloter. Programmation, tournois, réservations et abonnements au même endroit.",
      create: "Créer ma box — essai 14 jours",
      athlete: "Je suis athlète",
      reassurance: [
        "Sans carte bancaire",
        "Annulable à tout moment",
        "Données protégées",
      ],
    },
    audience: {
      label: "Pour qui ?",
      title: "Un espace pour chacun.",
      copy: "Tu t’entraînes ou tu fais tourner une salle : chacun a son espace, connecté à l’autre.",
      athlete: {
        title: "Je m’entraîne",
        tagline: "Entraîne-toi. Compète. Progresse.",
        features: [
          "WOD et séances générés : Functional, Hybrid, Musculation",
          "Minuteur, scores, records et 1RM suivis",
          "Tournois de box et classement ELO",
          "Badges et défis entre amis",
        ],
        more: "Tout sur l’espace Athlètes",
      },
      pro: {
        title: "Je gère une box ou je coache",
        tagline: "Gère. Anime. Développe.",
        features: [
          "Programmation automatique et whiteboard",
          "Planning, créneaux et réservations",
          "Abonnements de salle encaissés par Stripe ou au comptoir",
          "Tournois, annonces et notifications à tes membres",
        ],
        more: "Tout sur l’espace Box & coachs",
      },
    },
    steps: {
      label: "Pour les box",
      title: "Ta box en ligne en 3 étapes.",
      items: [
        {
          title: "Crée ta box",
          copy: "Nom, logo, horaires et formules. L’essai de 14 jours démarre sans carte.",
        },
        {
          title: "Invite tes membres",
          copy: "Code à 6 caractères, lien, QR code ou import CSV.",
        },
        {
          title: "Programme et anime",
          copy: "WOD générés, whiteboard, tournois et classements, annonces.",
        },
      ],
    },
    pricing: {
      label: "Tarifs",
      title: "Le bon plan. Pour ton terrain.",
      copy: "Des tarifs transparents. Change de formule ou annule quand tu veux.",
      billing: "Période de facturation",
      monthly: "Mensuel",
      annually: "Annuel",
      discount: "jusqu’à −21 %",
      perMonth: "/ mois",
      annualNote: "Facturé annuellement",
      popular: "Populaire",
      coachDescription: "Pour les coachs indépendants.",
      boxDescription: "Pour les box Functional et Hybrid. Tout compris.",
      coachFeatures: [
        "Jusqu’à 20 athlètes",
        "App mobile pour tes athlètes",
        "Planning et réservations",
        "Vente de programmes en ligne",
      ],
      boxFeatures: [
        "Membres illimités",
        "Multi-coachs et rôles",
        "Programmation automatique",
        "Abonnements de salle automatiques",
      ],
      start: "Commencer",
      reassurance:
        "Paiements sécurisés par Stripe · Sans carte bancaire · Annulable à tout moment",
      compare: "Comparer toutes les fonctionnalités",
    },
    // Les trois offres (#482 lot 7), affichées hors production
    // (OFFRES_PUBLIQUES, lib/plans.ts). Prix et noms viennent de lib/plans.ts.
    offres: {
      discount: "−20 %",
      perMonth: "/ mois TTC",
      descriptions: {
        coach: "Pour les coachs indépendants.",
        coach_plus: "Pour les coachs qui développent leur activité.",
        box: "Pour les box Functional et Hybrid. Tout compris.",
      },
      features: {
        coach: [
          "Jusqu’à 30 athlètes",
          "App mobile pour tes athlètes",
          "Whiteboard et éditeur de WOD",
          "Planning et réservations",
          "Vente de programmes en ligne",
        ],
        coach_plus: [
          "Tout le plan Coach",
          "Jusqu’à 70 athlètes",
          "Jusqu’à 3 coachs",
          "Abonnements de coaching mensuels",
          "Tournoi classique et annuaire AthleX",
        ],
        box: [
          "Tout le plan Coach+",
          "Membres et coachs illimités",
          "Abonnements de salle et comptoir",
          "Tous les formats de tournoi",
        ],
      },
      reassurance:
        "Prix TTC · Paiements sécurisés par Stripe · 14 jours d’essai sans carte bancaire · Annulable à tout moment",
      seePricing: "Voir les tarifs",
      // Choix du compte à l’inscription (/signup/choix, lot 7b).
      signup: {
        subtitle: "Quel compte veux-tu créer ?",
        athleteTitle: "Je m’entraîne",
        athleteDesc: "Compte athlète gratuit : séances, records, tournois, et ta box si tu en as une.",
        coachTitle: "Je suis coach",
        coachDesc: "Plans Coach et Coach+ : programme tes athlètes et vends tes programmes. 14 jours d’essai.",
        boxTitle: "J’ai une box",
        boxDesc: "Plan Box : membres, abonnements de salle, planning et tournois. 14 jours d’essai.",
      },
      // Textes faux avec trois plans, remplacés quand les offres s’affichent
      // (faqEntries, coachsStats).
      faqTrialAnswer:
        "Non. L’essai gratuit de 14 jours, sur les trois plans, ne demande aucune carte. Tu ne paies que si tu décides de continuer.",
      trialStat: "d’essai gratuit sur les trois plans, sans carte bancaire",
      page: {
        badge: "Tarifs",
        titleLine1: "Trois plans.",
        titleLine2: "Un seul essai.",
        subtitle:
          "Coach, Coach+ ou Box : 14 jours d’essai sans carte bancaire. Prix TTC, sans engagement.",
        faqTitle: "Questions fréquentes",
        faq: [
          {
            question: "Ai-je besoin d'une carte bancaire pour l'essai ?",
            answer:
              "Non. L'essai gratuit commence immédiatement à la création de ta box, sans carte requise.",
          },
          {
            question: "Que se passe-t-il à la fin de l'essai ?",
            answer:
              "AthleX Manager est verrouillé. Tes données restent disponibles si tu reprends un abonnement.",
          },
          {
            question: "Puis-je annuler à tout moment ?",
            answer:
              "Oui, sans engagement. Tu peux résilier depuis ton espace de facturation en un clic.",
          },
          {
            question: "Y a-t-il des frais cachés ?",
            answer:
              "Non. Trois plans, des prix TTC. Pas de frais d’installation, pas de coût par membre.",
          },
        ],
        rights: "© 2026 AthleX. Tous droits réservés.",
      },
    },
    faq: {
      label: "FAQ",
      title: "Avant de passer la porte.",
      more: "Voir toutes les questions",
      entries: [
        {
          question: "Ai-je besoin d’une carte bancaire pour commencer ?",
          answer:
            "Non. L’essai gratuit de 14 jours du plan Box ne demande aucune carte. Tu ne paies que si tu décides de continuer.",
        },
        {
          question: "Mes athlètes doivent-ils payer l’application ?",
          answer:
            "Non. L’application est gratuite pour tes athlètes, sur l’App Store et Google Play.",
        },
        {
          question: "Comment sont gérés les paiements des abonnements ?",
          answer:
            "Les paiements de tes membres arrivent directement sur ton compte connecté ; AthleX ne fait qu’orchestrer les abonnements et les accès.",
        },
        {
          question: "Puis-je gérer plusieurs boxs avec un seul compte ?",
          answer:
            "Oui. Le plan Multi permet de gérer plusieurs boxs depuis un seul compte owner, avec un tarif de base + 29 €/box supplémentaire.",
        },
        {
          question: "Puis-je changer de formule ou annuler à tout moment ?",
          answer:
            "Oui. Tu peux passer d’un plan à l’autre ou résilier quand tu veux, sans engagement de durée.",
        },
        {
          question: "Mes données sont-elles en sécurité ?",
          answer:
            "Oui. Hébergement en Europe, chiffrement en transit, isolation stricte des données de chaque box et conformité RGPD.",
        },
        {
          question: "Comment sont construits les WODs générés ?",
          answer:
            "Chaque séance suit des règles de programmation précises : volume adapté, équilibre des mouvements, pas de répétition d’une séance à l’autre. La génération n’utilise pas d’IA : le résultat est cohérent et reproductible.",
        },
      ],
    },
    exit: {
      title: "Prêt à passer au niveau supérieur ?",
      copy: "Ton prochain chapitre commence ici. Quel que soit ton terrain.",
    },
    athletes: {
      meta: {
        title: "AthleX pour les athlètes — Entraîne-toi. Compète. Progresse.",
        description:
          "Séances Functional, Hybrid et Musculation générées pour toi, minuteur, records, tournois, classement ELO et badges : l’app AthleX pour les athlètes, sur iOS et Android.",
      },
      breadcrumb: { home: "Accueil", current: "Athlètes", label: "Fil d’Ariane" },
      eyebrow: "Pour les athlètes",
      title: "Entraîne-toi. Compète. Progresse.",
      subtitle:
        "Ta séance du jour, ton minuteur, tes records et tes tournois dans une seule app. Seul ou avec ta box.",
      find: "Trouver une box",
      reassurance: ["iOS et Android", "Functional · Hybrid · Musculation"],
      stats: [
        { value: "3", label: "disciplines : Functional, Hybrid et Musculation" },
        { value: "187", label: "badges à débloquer" },
        {
          value: "4",
          label: "formats de tournoi : classique, élimination simple, double élimination, ligue avec divisions",
        },
      ],
      features: [
        {
          label: "01 · Séances",
          title: "Ta séance du jour, générée pour toi.",
          copy: "Choisis ta discipline, ton temps et ton matériel : AthleX compose un WOD ou une séance de musculation.",
          points: [
            "Functional, Hybrid et Musculation",
            "WOD express quand tu es pressé",
            "« Après ma classe » pour compléter ta séance de box",
          ],
        },
        {
          label: "02 · Minuteur et records",
          title: "Chronomètre. Saisis. Progresse.",
          copy: "Le minuteur suit le format de ta séance. Ton score rejoint ton historique et tes records se mettent à jour.",
          points: [
            "For Time, AMRAP, EMOM, Tabata",
            "Séries de musculation et 1RM recalculé",
            "Records de gymnastique en répétitions",
          ],
        },
        {
          label: "03 · Tournois et ELO",
          title: "Affronte ta box. Grimpe au classement.",
          copy: "Inscris-toi aux tournois de ta box, enchaîne les WOD et fais monter ton ELO.",
          points: [
            "Classique, élimination simple, double élimination, ligue avec divisions",
            "Classement ELO de ta box et global",
            "Résultats validés par ton coach",
          ],
        },
        {
          label: "04 · Badges et amis",
          title: "Chaque répétition compte.",
          copy: "Tes répétitions débloquent des badges de mouvement. Ajoute tes amis et compare vos progrès.",
          points: [
            "187 badges à débloquer",
            "Amis et profils",
            "« Partager ma performance » en image",
          ],
        },
        {
          label: "05 · Ta box",
          title: "Ta box dans ta poche.",
          copy: "Réserve ton créneau, consulte le whiteboard du jour, lis les annonces et suis ton abonnement.",
          points: [
            "Réservation des cours",
            "Whiteboard et classement de la séance",
            "Annonces et notifications de ta box",
          ],
        },
      ],
      exit: {
        title: "Prêt à t’entraîner ?",
        copy: "Crée ton compte, puis rejoins ta box avec son code.",
        other: "Tu gères une box ou tu coaches ? Découvre l’espace Box & coachs",
      },
    },
    coachs: {
      meta: {
        title: "AthleX pour les box et les coachs — Gère. Anime. Développe.",
        description:
          "Programmation Functional, Hybrid et Musculation, planning et réservations, abonnements Stripe ou au comptoir, tournois et notifications : AthleX Manager pour les box et les coachs. Essai gratuit de 14 jours.",
      },
      breadcrumb: { home: "Accueil", current: "Box & coachs", label: "Fil d’Ariane" },
      eyebrow: "Pour les box et les coachs",
      title: "Gère. Anime. Développe.",
      subtitle:
        "Programmation, planning, membres, abonnements et tournois dans une seule console. Et une app pour tes membres.",
      pricing: "Voir les tarifs",
      reassurance: ["Sans carte bancaire", "Annulable à tout moment"],
      stats: [
        { value: "3", label: "pistes de programmation : Functional, Hybrid et Musculation" },
        { value: "14 j", label: "d’essai gratuit du plan Box, sans carte bancaire" },
        { value: "Stripe", label: "carte et prélèvement SEPA, ou paiement au comptoir" },
      ],
      features: [
        {
          label: "01 · Programmation",
          title: "Ta programmation, prête chaque semaine.",
          copy: "Le générateur prépare tes WOD par piste. Tu ajustes dans l’éditeur et tu publies sur le whiteboard.",
          points: [
            "Pistes Functional, Hybrid et Musculation",
            "Éditeur : mouvements, texte libre, blocs Musculation et Cardio",
            "Import d’une programmation en PDF",
          ],
        },
        {
          label: "02 · Planning",
          title: "Ton planning, tes réservations.",
          copy: "Définis tes horaires et tes créneaux types. Tes membres réservent depuis l’app.",
          points: [
            "Horaires et créneaux types",
            "Places restantes affichées sur chaque créneau",
            "Réservation suspendue après le délai d’impayé",
          ],
        },
        {
          label: "03 · Membres et abonnements",
          title: "Tes abonnements, encaissés pour toi.",
          copy: "Invite tes membres, attribue une formule et laisse Stripe prélever sur ton compte. Le comptoir reste possible.",
          points: [
            "Invitations par lien, QR code, e-mail ou CSV",
            "Carte et prélèvement SEPA sur ton compte Stripe",
            "Paiement au comptoir et suivi des impayés",
          ],
        },
        {
          label: "04 · Animation",
          title: "Fais vivre ta communauté.",
          copy: "Lance un tournoi de box, publie une annonce, envoie une notification à tes membres.",
          points: [
            "Tournois : classique, élimination simple, double élimination, ligue avec divisions",
            "Annonces et notifications push",
            "Classement ELO de ta box",
          ],
        },
        {
          label: "05 · Pilotage",
          title: "Tes chiffres, en un coup d’œil.",
          copy: "Le dashboard résume ta box : membres actifs, réservations, encaissements à suivre.",
          points: [
            "Dashboard et statistiques",
            "Multi-coachs et rôles",
            "Page publique de ta box dans l’annuaire",
          ],
        },
      ],
      exit: {
        title: "Prêt à lancer ta box ?",
        copy: "14 jours d’essai, sans carte bancaire. Annulable à tout moment.",
        other: "Tu t’entraînes ? Découvre l’espace Athlètes",
      },
    },
    footer: {
      description:
        "La plateforme tout-en-un pour les box Functional, Hybrid et Musculation.",
      product: "Produit",
      discover: "Découvrir",
      legalTitle: "Légal",
      privacy: "Confidentialité",
      terms: "CGU",
      legal: "Mentions légales",
      copyright: "© 2026 AthleX — NBS Innovation. Tous droits réservés.",
    },
    // Textes alternatifs des captures (maquettes, données fictives).
    screens: {
      appAccueil: "Écran d’accueil de l’app AthleX : ELO, actu de la box, semaine",
      appMinuteur: "Minuteur de l’app AthleX en cours : format For Time, mouvement suivant",
      appWod: "Écran « Ton WOD » de l’app AthleX : séance générée, mouvements et durée estimée",
      appBracket: "Tournoi dans l’app AthleX : bracket à élimination directe",
      appBadges: "Profil dans l’app AthleX : ELO, niveau et badges obtenus",
      appReservation: "Réservation dans l’app AthleX : créneaux du jour et places restantes",
      appAnnonces: "Annonces de la box dans l’app AthleX",
      managerDashboard: "Dashboard d’AthleX Manager : tournois actifs, membres, scores en attente, code d’invitation",
      managerWhiteboard: "Whiteboard d’AthleX Manager : WOD de la semaine par piste",
      managerHoraires: "Horaires et créneaux dans AthleX Manager : grille hebdomadaire des cours",
      managerAbonnes: "Abonnés dans AthleX Manager : abonnements actifs, impayés et demandes de résiliation",
      managerTournoi: "Tournoi dans AthleX Manager : bracket à élimination simple",
    },
  },
  en: {
    meta: {
      title: "AthleX — Your gym. Your training. One platform.",
      description:
        "The Functional, Hybrid and Strength platform for your gym: the app to train, the console to run it. Discover AthleX and AthleX Manager.",
    },
    nav: {
      athletes: "Athletes",
      coachs: "Gyms & coaches",
      pricing: "Pricing",
      faq: "FAQ",
      find: "Find a gym",
      ranking: "Leaderboard",
      login: "Log in",
      trial: "Free trial",
      menu: "Open menu",
      close: "Close menu",
      main: "Main navigation",
      language: "Language",
      skip: "Skip to content",
    },
    common: {
      create: "Create my gym",
      signup: "Create my athlete account",
      trial: "14-day free trial",
      download: "Download on the",
      available: "Get it on",
      appStore: "App Store",
      playStore: "Google Play",
    },
    hero: {
      eyebrow: "FUNCTIONAL · HYBRID · STRENGTH",
      title: "One platform built for everyone.",
      subtitle:
        "The app to train, the console to run it. Programming, tournaments, bookings and memberships in one place.",
      create: "Create my gym — 14-day trial",
      athlete: "I’m an athlete",
      reassurance: ["No credit card", "Cancel anytime", "Protected data"],
    },
    audience: {
      label: "Who is it for?",
      title: "A space for everyone.",
      copy: "Whether you train or run a gym, each side has its own space, connected to the other.",
      athlete: {
        title: "I train",
        tagline: "Train. Compete. Progress.",
        features: [
          "Generated WODs and sessions: Functional, Hybrid, Strength",
          "Timer, scores, records and 1RM tracking",
          "Gym tournaments and ELO leaderboard",
          "Badges and challenges with friends",
        ],
        more: "All about the Athletes space",
      },
      pro: {
        title: "I run a gym or coach",
        tagline: "Manage. Connect. Grow.",
        features: [
          "Automatic programming and whiteboard",
          "Schedule, time slots and bookings",
          "Gym memberships collected through Stripe or at the front desk",
          "Tournaments, announcements and notifications for your members",
        ],
        more: "All about the Gyms & coaches space",
      },
    },
    steps: {
      label: "For gyms",
      title: "Your gym online in 3 steps.",
      items: [
        {
          title: "Create your gym",
          copy: "Name, logo, opening hours and plans. The 14-day trial starts with no card.",
        },
        {
          title: "Invite your members",
          copy: "6-character code, link, QR code or CSV import.",
        },
        {
          title: "Program and engage",
          copy: "Generated WODs, whiteboard, tournaments and leaderboards, announcements.",
        },
      ],
    },
    pricing: {
      label: "Pricing",
      title: "The right plan. For your gym.",
      copy: "Transparent pricing. Switch plans or cancel whenever you want.",
      billing: "Billing period",
      monthly: "Monthly",
      annually: "Annual",
      discount: "up to −21%",
      perMonth: "/ month",
      annualNote: "Billed annually",
      popular: "Popular",
      coachDescription: "For independent coaches.",
      boxDescription: "For Functional and Hybrid gyms. Everything included.",
      coachFeatures: [
        "Up to 20 athletes",
        "Mobile app for your athletes",
        "Schedule and bookings",
        "Online program sales",
      ],
      boxFeatures: [
        "Unlimited members",
        "Multiple coaches and roles",
        "Automatic programming",
        "Automatic gym memberships",
      ],
      start: "Get started",
      reassurance: "Secure payments by Stripe · No credit card · Cancel anytime",
      compare: "Compare all features",
    },
    offres: {
      discount: "−20%",
      perMonth: "/ month incl. VAT",
      descriptions: {
        coach: "For independent coaches.",
        coach_plus: "For coaches growing their business.",
        box: "For Functional and Hybrid gyms. Everything included.",
      },
      features: {
        coach: [
          "Up to 30 athletes",
          "Mobile app for your athletes",
          "Whiteboard and WOD editor",
          "Schedule and bookings",
          "Online program sales",
        ],
        coach_plus: [
          "Everything in Coach",
          "Up to 70 athletes",
          "Up to 3 coaches",
          "Monthly coaching memberships",
          "Classic tournament and AthleX directory",
        ],
        box: [
          "Everything in Coach+",
          "Unlimited members and coaches",
          "Gym memberships and front desk",
          "Every tournament format",
        ],
      },
      reassurance:
        "Prices incl. VAT · Secure payments by Stripe · 14-day trial with no credit card · Cancel anytime",
      seePricing: "See pricing",
      signup: {
        subtitle: "Which account do you want to create?",
        athleteTitle: "I train",
        athleteDesc: "Free athlete account: sessions, records, tournaments, and your gym if you have one.",
        coachTitle: "I’m a coach",
        coachDesc: "Coach and Coach+ plans: program your athletes and sell your programs. 14-day trial.",
        boxTitle: "I own a gym",
        boxDesc: "Box plan: members, gym memberships, schedule and tournaments. 14-day trial.",
      },
      faqTrialAnswer:
        "No. The 14-day free trial, on all three plans, requires no card. You only pay if you decide to continue.",
      trialStat: "free trial on all three plans, no credit card",
      page: {
        badge: "Pricing",
        titleLine1: "Three plans.",
        titleLine2: "One trial.",
        subtitle:
          "Coach, Coach+ or Box: a 14-day trial with no credit card. Prices incl. VAT, no commitment.",
        faqTitle: "Frequently asked questions",
        faq: [
          {
            question: "Do I need a credit card for the trial?",
            answer:
              "No. The free trial starts as soon as you create your gym, with no card required.",
          },
          {
            question: "What happens when the trial ends?",
            answer:
              "AthleX Manager is locked. Your data stays available if you subscribe again.",
          },
          {
            question: "Can I cancel anytime?",
            answer:
              "Yes, with no commitment. You can cancel from your billing area in one click.",
          },
          {
            question: "Are there any hidden fees?",
            answer:
              "No. Three plans, prices incl. VAT. No setup fee, no per-member cost.",
          },
        ],
        rights: "© 2026 AthleX. All rights reserved.",
      },
    },
    faq: {
      label: "FAQ",
      title: "Before you step inside.",
      more: "See all questions",
      entries: [
        {
          question: "Do I need a credit card to get started?",
          answer:
            "No. The Box plan’s 14-day free trial requires no card. You only pay if you decide to continue.",
        },
        {
          question: "Do my athletes have to pay for the app?",
          answer:
            "No. The app is free for your athletes, on the App Store and Google Play.",
        },
        {
          question: "How are membership payments handled?",
          answer:
            "Your members’ payments go directly to your connected account; AthleX simply manages memberships and access.",
        },
        {
          question: "Can I manage several gyms with one account?",
          answer:
            "Yes. The Multi plan lets you manage multiple gyms from one owner account, with a base price plus €29 per additional gym.",
        },
        {
          question: "Can I change plans or cancel anytime?",
          answer:
            "Yes. You can switch plans or cancel whenever you want, with no minimum commitment.",
        },
        {
          question: "Is my data safe?",
          answer:
            "Yes. European hosting, encryption in transit, strict data isolation for each gym and GDPR compliance.",
        },
        {
          question: "How are generated WODs built?",
          answer:
            "Every session follows precise programming rules: adapted volume, balanced movements and no repetition from one session to the next. Generation does not use AI: the result is consistent and reproducible.",
        },
      ],
    },
    exit: {
      title: "Ready to reach the next level?",
      copy: "Your next chapter starts here. Whatever your training ground.",
    },
    athletes: {
      meta: {
        title: "AthleX for athletes — Train. Compete. Progress.",
        description:
          "Functional, Hybrid and Strength sessions generated for you, timer, records, tournaments, ELO leaderboard and badges: the AthleX app for athletes, on iOS and Android.",
      },
      breadcrumb: { home: "Home", current: "Athletes", label: "Breadcrumb" },
      eyebrow: "For athletes",
      title: "Train. Compete. Progress.",
      subtitle:
        "Your workout of the day, your timer, your records and your tournaments in one app. On your own or with your gym.",
      find: "Find a gym",
      reassurance: ["iOS and Android", "Functional · Hybrid · Strength"],
      stats: [
        { value: "3", label: "disciplines: Functional, Hybrid and Strength" },
        { value: "187", label: "badges to unlock" },
        {
          value: "4",
          label: "tournament formats: classic, single elimination, double elimination, league with divisions",
        },
      ],
      features: [
        {
          label: "01 · Workouts",
          title: "Your workout of the day, built for you.",
          copy: "Pick your discipline, your time and your equipment: AthleX builds a WOD or a strength session.",
          points: [
            "Functional, Hybrid and Strength",
            "Express WOD when you’re short on time",
            "“After my class” to round off your gym session",
          ],
        },
        {
          label: "02 · Timer and records",
          title: "Time it. Log it. Progress.",
          copy: "The timer follows your session’s format. Your score joins your history and your records update.",
          points: [
            "For Time, AMRAP, EMOM, Tabata",
            "Strength sets and recalculated 1RM",
            "Gymnastics records in reps",
          ],
        },
        {
          label: "03 · Tournaments and ELO",
          title: "Take on your gym. Climb the leaderboard.",
          copy: "Sign up for your gym’s tournaments, chain the WODs and push your ELO up.",
          points: [
            "Classic, single elimination, double elimination, league with divisions",
            "ELO leaderboard for your gym and worldwide",
            "Results validated by your coach",
          ],
        },
        {
          label: "04 · Badges and friends",
          title: "Every rep counts.",
          copy: "Your reps unlock movement badges. Add your friends and compare your progress.",
          points: [
            "187 badges to unlock",
            "Friends and profiles",
            "“Share my performance” as an image",
          ],
        },
        {
          label: "05 · Your gym",
          title: "Your gym in your pocket.",
          copy: "Book your class, check today’s whiteboard, read the announcements and follow your membership.",
          points: [
            "Class booking",
            "Whiteboard and session leaderboard",
            "Announcements and notifications from your gym",
          ],
        },
      ],
      exit: {
        title: "Ready to train?",
        copy: "Create your account, then join your gym with its code.",
        other: "Run a gym or coach? Discover the Gyms & coaches space",
      },
    },
    coachs: {
      meta: {
        title: "AthleX for gyms and coaches — Manage. Connect. Grow.",
        description:
          "Functional, Hybrid and Strength programming, schedule and bookings, memberships through Stripe or at the front desk, tournaments and notifications: AthleX Manager for gyms and coaches. 14-day free trial.",
      },
      breadcrumb: { home: "Home", current: "Gyms & coaches", label: "Breadcrumb" },
      eyebrow: "For gyms and coaches",
      title: "Manage. Connect. Grow.",
      subtitle:
        "Programming, schedule, members, memberships and tournaments in one console. And an app for your members.",
      pricing: "See pricing",
      reassurance: ["No credit card", "Cancel anytime"],
      stats: [
        { value: "3", label: "programming tracks: Functional, Hybrid and Strength" },
        { value: "14 days", label: "free trial of the Box plan, no credit card" },
        { value: "Stripe", label: "card and SEPA Direct Debit, or payment at the front desk" },
      ],
      features: [
        {
          label: "01 · Programming",
          title: "Your programming, ready every week.",
          copy: "The generator prepares your WODs by track. You fine-tune them in the editor and publish to the whiteboard.",
          points: [
            "Functional, Hybrid and Strength tracks",
            "Editor: movements, free text, Strength and Cardio blocks",
            "Import a program from a PDF",
          ],
        },
        {
          label: "02 · Schedule",
          title: "Your schedule, your bookings.",
          copy: "Set your opening hours and template time slots. Your members book from the app.",
          points: [
            "Opening hours and template time slots",
            "Spots left shown on every class",
            "Booking suspended after the overdue grace period",
          ],
        },
        {
          label: "03 · Members and memberships",
          title: "Your memberships, collected for you.",
          copy: "Invite your members, assign a plan and let Stripe collect into your account. The front desk is still an option.",
          points: [
            "Invitations by link, QR code, email or CSV",
            "Card and SEPA Direct Debit on your Stripe account",
            "Front-desk payment and overdue tracking",
          ],
        },
        {
          label: "04 · Engagement",
          title: "Bring your community to life.",
          copy: "Run a gym tournament, post an announcement, send a notification to your members.",
          points: [
            "Tournaments: classic, single elimination, double elimination, league with divisions",
            "Announcements and push notifications",
            "Your gym’s ELO leaderboard",
          ],
        },
        {
          label: "05 · Insights",
          title: "Your numbers at a glance.",
          copy: "The dashboard sums up your gym: active members, bookings, payments to follow up.",
          points: [
            "Dashboard and statistics",
            "Multiple coaches and roles",
            "Your gym’s public page in the directory",
          ],
        },
      ],
      exit: {
        title: "Ready to launch your gym?",
        copy: "14-day trial, no credit card. Cancel anytime.",
        other: "Do you train? Discover the Athletes space",
      },
    },
    footer: {
      description:
        "The all-in-one platform for Functional, Hybrid and Strength gyms.",
      product: "Product",
      discover: "Discover",
      legalTitle: "Legal",
      privacy: "Privacy",
      terms: "Terms",
      legal: "Legal notice",
      copyright: "© 2026 AthleX — NBS Innovation. All rights reserved.",
    },
    // Alt text for the screenshots (mockups, fictional data).
    screens: {
      appAccueil: "AthleX app home screen: ELO, gym news, week",
      appMinuteur: "AthleX app timer running: For Time format, next movement",
      appWod: "“Your WOD” screen in the AthleX app: generated session, movements and estimated time",
      appBracket: "Tournament in the AthleX app: single elimination bracket",
      appBadges: "Profile in the AthleX app: ELO, level and earned badges",
      appReservation: "Booking in the AthleX app: classes of the day and spots left",
      appAnnonces: "Gym announcements in the AthleX app",
      managerDashboard: "AthleX Manager dashboard: active tournaments, members, pending scores, invite code",
      managerWhiteboard: "AthleX Manager whiteboard: the week’s WODs by track",
      managerHoraires: "Opening hours and classes in AthleX Manager: weekly schedule grid",
      managerAbonnes: "Subscribers in AthleX Manager: active subscriptions, overdue payments and cancellation requests",
      managerTournoi: "Tournament in AthleX Manager: single elimination bracket",
    },
  },
};
export type LandingCopy = typeof translations.fr;
