/**
 * Textes de la carte « Abonnement AthleX » (#501), sans React : la carte et
 * les tests s'en servent. Textes validés dans le plan de #501.
 */
import { parisDate } from '@/lib/datetime';
import { PLANS } from '@/lib/plans';
import type { BoxStopState, StopHistoryLine, StopMode } from '@/lib/boxStop';

const jourCourt = (iso: string) => parisDate(iso, { day: 'numeric', month: 'short', year: 'numeric' });
export const jourLong = (iso: string) => parisDate(iso, { day: 'numeric', month: 'long', year: 'numeric' });

const MODE_LABELS: Record<StopMode, string> = { period_end: 'Fin de période', now: 'Immédiat' };

/** « Fin de période, le 3 janv. 2027 — posé le 3 déc. 2026 par X, gérant prévenu ; annulé le … par Y, gérant prévenu ». */
export function stopHistoryLine(l: StopHistoryLine): string {
  const par = (qui: string | null) => (qui ? ` par ${qui}` : '');
  const prevenu = (oui: boolean) => (oui ? 'gérant prévenu' : 'gérant non prévenu');
  return `${MODE_LABELS[l.mode]}, le ${jourCourt(l.effective_at)} — posé le ${jourCourt(l.created_at)}${par(l.auteur)}, `
    + (l.applique ? prevenu(l.gerant_prevenu) : 'non fait chez Stripe')
    + (l.canceled_at ? ` ; annulé le ${jourCourt(l.canceled_at)}${par(l.annule_par)}, ${prevenu(l.annulation_prevenue)}` : '');
}

/** La phrase d'état de la carte (textes validés, plan de #501). */
export function stopStateText(s: BoxStopState): string {
  const plan = PLANS[s.plan].label;
  if (s.abonnement === 'offert') return 'Cette box est offerte : elle n’a pas d’abonnement à arrêter.';
  if (s.abonnement === 'aucun') return 'Cette box n’a pas d’abonnement Stripe à arrêter.';
  if (s.programme?.par === 'athlex') return `Arrêt programmé le ${jourLong(s.programme.at)}${s.programme.auteur ? ` par ${s.programme.auteur}` : ''}.`;
  if (s.programme?.par === 'gerant') return `Résiliation programmée par le gérant le ${jourLong(s.programme.at)}.`;
  if (s.impaye) return `Abonnement ${plan} en impayé.`;
  return `Abonnement ${plan}${s.period_end ? `, prochaine échéance le ${jourLong(s.period_end)}` : ''}.`;
}

/** Ce que dit la fenêtre d'arrêt, selon le mode choisi et la case. */
export function stopDialogLines(s: BoxStopState, mode: StopMode, prevenir: boolean): string[] {
  return [
    s.descente ? `Sa descente vers ${PLANS[s.descente].label} est annulée.` : null,
    mode === 'now' && s.remise_percent ? `Sa remise de ${s.remise_percent} % est retirée.` : null,
    prevenir ? 'Le gérant est prévenu par e-mail.' : null,
  ].filter((x): x is string => !!x);
}

/** Message après un geste réussi. */
export function stopSuccessText(r: { mode: StopMode | 'annulation'; effective_at: string | null; email: string }): string {
  const base = r.mode === 'annulation' ? 'Arrêt annulé : l’abonnement continue.'
    : r.mode === 'now' ? 'Abonnement arrêté.'
      : `Arrêt programmé le ${r.effective_at ? jourLong(r.effective_at) : '…'}.`;
  return r.email === 'non_parti' ? `${base} L’e-mail au gérant n’est pas parti.` : base;
}
