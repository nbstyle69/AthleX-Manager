/**
 * Refus de plan rendus par la base (#482) : `PLAN_LIMITE` et `PLAN_DESCENTE`,
 * ERRCODE 23514, DETAIL en jsonb. Ce module les reconnaît et les traduit en
 * message clair ; le message technique de la base n'est jamais montré.
 * Chaque écran ou route qui écrit passe par `planRefusEnClair`.
 *
 * Sans dépendance sur `next/*` ni sur Stripe : lisible par les routes, le
 * webhook et les écrans.
 */
import { PLANS, isPlanId, type PlanId } from '@/lib/plans';

export type PlanRefusCode = 'PLAN_LIMITE' | 'PLAN_DESCENTE';

/** Un blocage d'une descente, tel que `internal.refus_changement_plan` le rend. */
export interface PlanBlocage {
  code: 'athletes' | 'coachs' | 'cogerants' | 'formules' | 'tournois';
  compte: number;
  limite?: number | null;
}

export interface PlanDescenteRefus {
  code: 'PLAN_DESCENTE';
  plan_cible: PlanId;
  blocages: PlanBlocage[];
}

const BLOCAGES = ['athletes', 'coachs', 'cogerants', 'formules', 'tournois'];

/** Refus de descente rendu par `get_refus_changement_plan` (ou porté par le DETAIL d'une erreur). */
export function parseDescenteRefus(value: unknown): PlanDescenteRefus | null {
  let v = value;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { return null; }
  }
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (o.code !== 'PLAN_DESCENTE' || !isPlanId(o.plan_cible) || !Array.isArray(o.blocages)) return null;
  const blocages = o.blocages.filter((b): b is PlanBlocage =>
    !!b && typeof b === 'object' && BLOCAGES.includes((b as PlanBlocage).code) && Number.isFinite((b as PlanBlocage).compte));
  return { code: 'PLAN_DESCENTE', plan_cible: o.plan_cible, blocages };
}

interface PostgrestErrorLike { code?: string | null; message?: string | null; details?: string | null; hint?: string | null }

/** L'erreur d'une écriture est-elle un refus de plan de la base ? Lequel ? */
export function planRefusCode(error: unknown): PlanRefusCode | null {
  const e = error as PostgrestErrorLike | null | undefined;
  if (!e || e.code !== '23514' || typeof e.message !== 'string') return null;
  if (e.message.startsWith('PLAN_DESCENTE:')) return 'PLAN_DESCENTE';
  if (e.message.startsWith('PLAN_LIMITE:')) return 'PLAN_LIMITE';
  return null;
}

/** Refus de descente porté par l'erreur d'une écriture (DETAIL), ou null. */
export function descenteRefusFromError(error: unknown): PlanDescenteRefus | null {
  if (planRefusCode(error) !== 'PLAN_DESCENTE') return null;
  return parseDescenteRefus((error as PostgrestErrorLike).details ?? null);
}

const pluriel = (n: number, un: string, plusieurs: string) => `${n} ${n > 1 ? plusieurs : un}`;

/** Un blocage, en clair : « 42 athlètes actifs (30 au plus) ». */
export function blocageEnClair(b: PlanBlocage): string {
  const auPlus = typeof b.limite === 'number' && b.limite > 0 ? ` (${b.limite} au plus)` : '';
  switch (b.code) {
    case 'athletes': return `${pluriel(b.compte, 'athlète actif', 'athlètes actifs')}${auPlus}`;
    case 'coachs': return `${pluriel(b.compte, 'coach', 'coachs')}${auPlus}`;
    case 'cogerants': return pluriel(b.compte, 'co-gérant', 'co-gérants');
    case 'formules': return pluriel(b.compte, 'formule active', 'formules actives');
    case 'tournois': return pluriel(b.compte, 'tournoi en cours', 'tournois en cours');
  }
}

/** Bandeau « descente refusée » : titre et phrase, à partir de la liste rendue par la base. */
export function descenteRefuseeMessage(refus: PlanDescenteRefus): { title: string; body: string } {
  const liste = refus.blocages.map(blocageEnClair).join(', ');
  return {
    title: `Tu ne peux pas descendre au plan ${PLANS[refus.plan_cible].label} pour l’instant`,
    body: liste
      ? `Ta box dépasse ce plan : ${liste}. Règle ces points, puis réessaie.`
      : 'Ta box dépasse ce plan. Règle ces points, puis réessaie.',
  };
}

/** Message clair d'un refus PLAN_LIMITE ou PLAN_DESCENTE sans détail exploitable. */
export function planRefusMessage(code: PlanRefusCode): string {
  return code === 'PLAN_DESCENTE'
    ? 'Ta box dépasse le plan visé : le changement n’a pas été fait.'
    : 'Ce changement n’est pas inclus dans le plan de ta box.';
}

/** Un refus de limite, tel que `internal.refus_plan` le rend (DETAIL de l'erreur). */
export interface PlanLimiteRefus {
  code: 'PLAN_LIMITE';
  contexte: 'athlete' | 'coach' | 'cogerant' | 'formule' | 'comptoir' | 'tournoi' | 'code_promo' | 'annuaire';
  valeur: string | null;
  plan: PlanId;
  plan_requis: PlanId;
  limite: number | null;
  usage: number | null;
}

const CONTEXTES = ['athlete', 'coach', 'cogerant', 'formule', 'comptoir', 'tournoi', 'code_promo', 'annuaire'];
const nombre = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Refus de limite en jsonb (ou en texte) → `PlanLimiteRefus`, ou null. */
export function parseLimiteRefus(value: unknown): PlanLimiteRefus | null {
  let v = value;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { return null; }
  }
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (o.code !== 'PLAN_LIMITE' || typeof o.contexte !== 'string' || !CONTEXTES.includes(o.contexte)
    || !isPlanId(o.plan) || !isPlanId(o.plan_requis)) return null;
  return {
    code: 'PLAN_LIMITE',
    contexte: o.contexte as PlanLimiteRefus['contexte'],
    valeur: typeof o.valeur === 'string' ? o.valeur : null,
    plan: o.plan,
    plan_requis: o.plan_requis,
    limite: nombre(o.limite),
    usage: nombre(o.usage),
  };
}

/** Message clair d'un refus de limite : ce qui bloque, puis le plan qui l'ouvre. */
export function limiteRefuseeMessage(r: PlanLimiteRefus): string {
  const plan = PLANS[r.plan].label;
  const requis = PLANS[r.plan_requis].label;
  const passer = `Passe au plan ${requis} depuis Réglages.`;
  switch (r.contexte) {
    case 'athlete':
      return `Ta box compte ${r.usage ?? r.limite ?? 'déjà tous les'} athlètes actifs, la limite du plan ${plan}. ${passer}`;
    case 'coach':
      return `Ta box compte ${pluriel(r.usage ?? r.limite ?? 1, 'coach', 'coachs')}, gérant compris, la limite du plan ${plan}. ${passer}`;
    case 'cogerant': return `Les co-gérants sont réservés au plan ${requis}. ${passer}`;
    case 'formule':
      return r.valeur === 'subscription'
        ? `Les formules d’abonnement ne sont pas incluses dans le plan ${plan}. ${passer}`
        : `Les formules Drop-in, Carnet et Essai sont réservées au plan ${requis}. ${passer}`;
    case 'comptoir': return `Les ventes au comptoir sont réservées au plan ${requis}. ${passer}`;
    case 'tournoi':
      return r.plan_requis === 'coach_plus'
        ? `Les tournois ne sont pas inclus dans le plan ${plan}. ${passer}`
        : `Ce format de tournoi est réservé au plan ${requis}. ${passer}`;
    case 'code_promo': return `Les codes promo sont réservés au plan ${requis}. ${passer}`;
    case 'annuaire': return `L’annuaire AthleX n’est pas inclus dans le plan ${plan}. ${passer}`;
  }
}

/**
 * Message clair d'une erreur d'écriture si c'est un refus de plan, sinon null :
 * l'appelant garde alors son propre message. Lit le DETAIL (jsonb du refus),
 * puis le HINT (plan requis) quand le détail manque.
 */
export function planRefusEnClair(error: unknown): string | null {
  const code = planRefusCode(error);
  if (!code) return null;
  const e = error as PostgrestErrorLike;
  if (code === 'PLAN_DESCENTE') {
    const refus = parseDescenteRefus(e.details ?? null);
    if (!refus) return planRefusMessage(code);
    const { title, body } = descenteRefuseeMessage(refus);
    return `${title}. ${body}`;
  }
  const refus = parseLimiteRefus(e.details ?? null);
  if (refus) return limiteRefuseeMessage(refus);
  return isPlanId(e.hint)
    ? `Ce n’est pas inclus dans le plan de ta box. Passe au plan ${PLANS[e.hint].label} depuis Réglages.`
    : planRefusMessage(code);
}
