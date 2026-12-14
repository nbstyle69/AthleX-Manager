/**
 * Choix de rôle proposés sur la page Membres.
 *
 * Règle produit (29/09/2026) : seul le gérant principal (`boxes.owner_id`)
 * donne ou retire le rôle co-gérant — un co-gérant nommé a accès à l'argent.
 * Un co-gérant garde la gestion des autres rôles (membre, coach). La garde
 * en base (athlex-app) refuse l'écriture ; l'écran ne propose pas ce que la
 * base refuserait.
 */
import { coachPossible, type BoxPlan } from '@/lib/planDroits';
import { PLANS } from '@/lib/plans';
import { planRefusEnClair } from '@/lib/planRefus';

export type MemberRole = 'member' | 'coach' | 'owner';

/**
 * Rôles que le plan de la box ne permet pas de donner à ce membre (#482), avec
 * la raison affichée sur le choix grisé. La base refuse de toute façon.
 */
export function rolesHorsPlan(plan: BoxPlan | null, memberRole: MemberRole): Partial<Record<MemberRole, string>> {
  if (!plan) return {};
  const hors: Partial<Record<MemberRole, string>> = {};
  if (memberRole !== 'coach' && !coachPossible(plan)) {
    hors.coach = `Limite du plan ${PLANS[plan.plan].label} atteinte : ${plan.usage.coachs} coach${plan.usage.coachs > 1 ? 's' : ''}, gérant compris.`;
  }
  if (memberRole !== 'owner' && !plan.droits.cogerants) hors.owner = 'Les co-gérants sont réservés au plan Box.';
  return hors;
}

export function roleChoices(isPrimaryOwner: boolean, memberRole: MemberRole): MemberRole[] {
  if (isPrimaryOwner) return ['member', 'coach', 'owner'];
  // Retirer le rôle à un co-gérant existant est aussi réservé au gérant principal.
  return memberRole === 'owner' ? [] : ['member', 'coach'];
}

export const CO_OWNER_RESERVED =
  'Seul le gérant principal de la box peut nommer ou retirer un co-gérant.';

/** Message d'un refus d'écriture du rôle ; le refus de la garde (42501) est nommé. */
export function roleErrorMessage(error: { code?: string; message?: string }): string {
  if (error.code === '42501') return CO_OWNER_RESERVED;
  // Refus du plan de la box (limite de coachs, co-gérant) : traduit depuis le détail de la base.
  const plan = planRefusEnClair(error);
  if (plan) return plan;
  return error.message || 'Le rôle n’a pas été modifié.';
}
