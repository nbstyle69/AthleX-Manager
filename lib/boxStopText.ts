/**
 * Textes de la carte « Abonnement AthleX » (#501), sans React : la carte et
 * les tests s'en servent. Textes validés dans le plan de #501.
 */
import { parisDate } from '@/lib/datetime';
import { PLANS } from '@/lib/plans';
import type { BoxStopState, StopHistoryLine, StopMode } from '@/lib/boxStop';
import { countOf } from '@/lib/plural';

const jourCourt = (iso: string) => parisDate(iso, { day: 'numeric', month: 'short', year: 'numeric' });
export const jourLong = (iso: string) => parisDate(iso, { day: 'numeric', month: 'long', year: 'numeric' });

const MODE_LABELS: Record<StopMode, string> = { period_end: 'Fin de période', now: 'Immédiat' };

/** « Fin de période, le 3 janv. 2027 — posé le 3 déc. 2026 par X, gérant prévenu ; annulé le … par Y, gérant prévenu ». */
export function stopHistoryLine(l: StopHistoryLine): string {
  const par = (qui: string | null) => (qui ? ` par ${qui}` : '');
  const prevenu = (oui: boolean) => (oui ? 'gérant prévenu' : 'gérant non prévenu');
  return `${MODE_LABELS[l.mode]}, le ${jourCourt(l.effective_at)} — posé le ${jourCourt(l.created_at)}${par(l.auteur)}, `
    + (l.applique ? prevenu(l.gerant_prevenu) : 'non fait chez Stripe')
    + (l.canceled_at ? ` ; annulé le ${jourCourt(l.canceled_at)}${par(l.annule_par)}, ${prevenu(l.annulation_prevenue)}` : '')
    + (l.adherents ? adherentsDeLArret(l) : '');
}

/** « ; adhérents : 3 arrêtés » puis, après annulation, « 2 repris, 1 non repris ». Aucun nom. */
function adherentsDeLArret(l: StopHistoryLine): string {
  const a = l.adherents!;
  const base = ` ; adhérents : ${a.arretes} ${a.arretes <= 1 ? 'arrêté' : 'arrêtés'}`;
  return l.canceled_at ? `${base}, ${a.repris} repris, ${Math.max(0, a.arretes - a.repris)} non repris` : base;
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

/** Les adhérents dans la fenêtre d'arrêt (#501) : des nombres, aucun nom. */
export function adherentsAArreterText(a: BoxStopState['adherents']): string {
  if (a.a_arreter === 0) return 'Aucun abonnement d’adhérent en ligne à arrêter. Les adhérents au comptoir ne sont pas touchés.';
  const n = a.a_arreter;
  return `${countOf(n, 'abonnement d’adhérent en ligne sera arrêté', 'abonnements d’adhérents en ligne seront arrêtés')} à la fin de ${n <= 1 ? 'sa' : 'leur'} période`
    + (a.impayes > 0 ? ` (${a.impayes} en impayé : tout de suite)` : '')
    + '. Les adhérents au comptoir ne sont pas touchés.';
}

/** Les adhérents dans la fenêtre d'annulation : ceux arrêtés par cet arrêt, qui reprennent. */
export function adherentsAReprendreText(a: BoxStopState['adherents']): string | null {
  if (a.a_reprendre === 0) return null;
  return `${countOf(a.a_reprendre, 'abonnement d’adhérent arrêté avec la box reprendra', 'abonnements d’adhérents arrêtés avec la box reprendront')}. Engagement et changement de formule ne sont pas rétablis.`;
}

/** Ce qui reste à arrêter pour le dernier arrêt fait (un second clic les reprend). */
export function adherentsRestantsText(a: BoxStopState['adherents']): string | null {
  if (!a.restants) return null;
  return `${countOf(a.restants.nombre, 'abonnement d’adhérent en ligne reste à arrêter', 'abonnements d’adhérents en ligne restent à arrêter')}.`;
}

/** Ce que dit la fenêtre d'arrêt, selon le mode choisi et la case. */
export function stopDialogLines(s: BoxStopState, mode: StopMode, prevenir: boolean): string[] {
  return [
    s.descente ? `Sa descente vers ${PLANS[s.descente].label} est annulée.` : null,
    mode === 'now' && s.remise_percent ? `Sa remise de ${s.remise_percent} % est retirée.` : null,
    adherentsAArreterText(s.adherents),
    prevenir ? 'Le gérant est prévenu par e-mail.' : null,
  ].filter((x): x is string => !!x);
}

/** Message après un geste réussi. */
export function stopSuccessText(r: {
  mode: StopMode | 'annulation'; effective_at: string | null; email: string; adherents?: { traites: number; echecs: number; non_repris?: number };
}): string {
  const base = r.mode === 'annulation' ? 'Arrêt annulé : l’abonnement continue.'
    : r.mode === 'now' ? 'Abonnement arrêté.'
      : `Arrêt programmé le ${r.effective_at ? jourLong(r.effective_at) : '…'}.`;
  const a = r.adherents;
  const adherents = a
    ? ` Abonnements d’adhérents : ${a.traites} ${r.mode === 'annulation' ? 'repris' : a.traites <= 1 ? 'arrêté' : 'arrêtés'}${r.mode === 'annulation' ? `, ${a.non_repris ?? 0} non repris` : ''}, ${a.echecs} en échec.`
    : '';
  return `${base}${adherents}${r.email === 'non_parti' ? ' L’e-mail au gérant n’est pas parti.' : ''}`;
}
