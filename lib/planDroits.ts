/**
 * Droits et usage du plan d'une box (#482, lot 5 PR 4), tels que
 * `public.get_box_plan_droits` les rend. Ce module ne décide rien : la base
 * garde chaque écriture. Il sert à ne pas proposer ce qu'elle refuserait
 * (menus, choix grisés, bandeaux).
 *
 * Sans dépendance sur `next/*` : lisible par le serveur et par les écrans.
 */
import { PLANS, isPlanId, type PlanId } from '@/lib/plans';

export interface PlanDroits {
  /** null = sans limite. */
  max_athletes: number | null;
  /** Gérant principal compris ; null = sans limite. */
  max_coachs: number | null;
  cogerants: boolean;
  formules: string[];
  comptoir: boolean;
  formats_tournoi: string[];
  annuaire: boolean;
  codes_promo: boolean;
}

export interface BoxPlan {
  plan: PlanId;
  droits: PlanDroits;
  usage: { athletes: number; coachs: number };
}

const entier = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const liste = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Réponse de `get_box_plan_droits` → `BoxPlan`, ou null si elle n'est pas lisible. */
export function parseBoxPlan(value: unknown): BoxPlan | null {
  if (!value || typeof value !== 'object') return null;
  const o = value as Record<string, unknown>;
  const d = o.droits as Record<string, unknown> | null | undefined;
  const u = o.usage as Record<string, unknown> | null | undefined;
  if (!isPlanId(o.plan) || !d || typeof d !== 'object' || !u || typeof u !== 'object') return null;
  return {
    plan: o.plan,
    droits: {
      max_athletes: entier(d.max_athletes),
      max_coachs: entier(d.max_coachs),
      cogerants: d.cogerants === true,
      formules: liste(d.formules),
      comptoir: d.comptoir === true,
      formats_tournoi: liste(d.formats_tournoi),
      annuaire: d.annuaire === true,
      codes_promo: d.codes_promo === true,
    },
    usage: { athletes: entier(u.athletes) ?? 0, coachs: entier(u.coachs) ?? 0 },
  };
}

/** Plan sans formules (Coach) : une invitation n'a ni formule, ni mode de paiement, ni échéance à choisir. */
export function sansFormules(plan: BoxPlan | null): boolean {
  return !!plan && plan.droits.formules.length === 0;
}

/**
 * Pastille du menu et du haut de page : le nom du plan de la box (« Coach »,
 * « Coach+ », « Box »), box offerte comprise. null : la pastille garde son
 * libellé d'avant — pendant l'essai (« Essai »), sans ligne d'abonnement, ou
 * quand le plan ne se lit pas.
 */
export function pastillePlan(planTier: string | null | undefined, plan: BoxPlan | null): string | null {
  if (!plan || !planTier || planTier === 'trial') return null;
  return PLANS[plan.plan].label;
}

/** Pages réservées à un plan : entrée de menu, et plan le plus bas qui l'ouvre. */
export const PLAN_PAGES = {
  '/plans': { label: 'Formules', requis: 'coach_plus' },
  '/subscribers': { label: 'Abonnés', requis: 'coach_plus' },
  '/tournaments': { label: 'Tournois', requis: 'coach_plus' },
} as const satisfies Record<string, { label: string; requis: PlanId }>;

export type PlanPage = keyof typeof PLAN_PAGES;

/** La page est-elle incluse dans le plan ? */
export function pageIncluse(droits: PlanDroits, page: PlanPage): boolean {
  return page === '/tournaments' ? droits.formats_tournoi.length > 0 : droits.formules.length > 0;
}

/** Entrées de menu à masquer pour ce plan. Plan illisible : rien n'est masqué. */
export function pagesMasquees(plan: BoxPlan | null): PlanPage[] {
  if (!plan) return [];
  return (Object.keys(PLAN_PAGES) as PlanPage[]).filter((p) => !pageIncluse(plan.droits, p));
}

/** Page non incluse dans le plan : plan actuel et plan requis ; null si elle est incluse (ou le plan illisible). */
export function refusDePage(plan: BoxPlan | null, page: PlanPage): { plan: PlanId; requis: PlanId } | null {
  if (!plan || pageIncluse(plan.droits, page)) return null;
  return { plan: plan.plan, requis: PLAN_PAGES[page].requis };
}

/** Part de la limite à partir de laquelle le bandeau « tu approches » s'affiche. */
export const SEUIL_ALERTE = 0.8;

export type NiveauLimite = 'libre' | 'proche' | 'atteinte';

export function niveauLimite(usage: number, limite: number | null): NiveauLimite {
  if (limite === null) return 'libre';
  if (usage >= limite) return 'atteinte';
  return usage >= limite * SEUIL_ALERTE ? 'proche' : 'libre';
}

/** Plan suivant, celui que le bandeau propose ; null au plan Box. */
export function planSuivant(plan: PlanId): PlanId | null {
  return plan === 'coach' ? 'coach_plus' : plan === 'coach_plus' ? 'box' : null;
}

/** Limite d'athlètes par plan, recopiée de `internal.plan_droits` : la base ne rend que les droits du plan en cours, le bandeau cite ceux du suivant. */
const MAX_ATHLETES: Record<PlanId, number | null> = { coach: 30, coach_plus: 70, box: null };

export interface BandeauLimite {
  niveau: 'proche' | 'atteinte';
  title: string;
  body: string;
  /** Libellé du bouton, qui ouvre « Changer de plan ». */
  action: string;
}

/**
 * Bandeau des athlètes : à 80 % de la limite, puis limite atteinte. Les
 * textes du plan Coach sont ceux des maquettes (281:12342, 281:12783).
 */
export function bandeauAthletes(plan: BoxPlan | null): BandeauLimite | null {
  if (!plan) return null;
  const limite = plan.droits.max_athletes;
  const niveau = niveauLimite(plan.usage.athletes, limite);
  const suivant = planSuivant(plan.plan);
  if (niveau === 'libre' || limite === null || !suivant) return null;
  const actuel = PLANS[plan.plan].label;
  const cible = PLANS[suivant].label;
  const max = MAX_ATHLETES[suivant];
  if (niveau === 'proche') {
    return {
      niveau,
      title: 'Tu approches de la limite de ton plan',
      body: `Ta box compte ${plan.usage.athletes} athlètes actifs sur les ${limite} du plan ${actuel}. `
        + (max === null ? `Le plan ${cible} n’a pas de limite d’athlètes.` : `Le plan ${cible} va jusqu’à ${max} athlètes.`),
      action: `Voir ${cible}`,
    };
  }
  return {
    niveau,
    title: `Limite du plan ${actuel} atteinte`,
    body: `Ta box compte ${plan.usage.athletes} athlètes actifs, la limite de ton plan. `
      + (max === null ? `Passe à ${cible} pour en inviter sans limite.` : `Passe à ${cible} pour en inviter jusqu’à ${max}.`)
      + ' Aucun athlète déjà inscrit n’est retiré.',
    action: `Passer à ${cible}`,
  };
}

/** Un coach de plus est-il possible ? (le gérant principal compte pour un) */
export function coachPossible(plan: BoxPlan | null): boolean {
  return !plan || niveauLimite(plan.usage.coachs, plan.droits.max_coachs) !== 'atteinte';
}

const pluriel = (n: number, un: string, plusieurs: string) => `${n} ${n > 1 ? plusieurs : un}`;

/** Ligne d'usage du bandeau du plan : « 25 athlètes actifs sur 30 · 1 coach sur 1 ». */
export function ligneUsage(plan: BoxPlan): string {
  const { athletes, coachs } = plan.usage;
  const { max_athletes, max_coachs } = plan.droits;
  const a = pluriel(athletes, 'athlète actif', 'athlètes actifs') + (max_athletes === null ? '' : ` sur ${max_athletes}`);
  const c = pluriel(coachs, 'coach', 'coachs') + (max_coachs === null ? '' : ` sur ${max_coachs}`);
  return `${a} · ${c}`;
}
