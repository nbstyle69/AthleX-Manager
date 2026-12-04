/**
 * Arrêt et reprise des abonnements en ligne des adhérents d'une box, décidés
 * par l'arrêt de son abonnement AthleX (nbstyle69/AthleX-Manager#501, règle
 * de Nab du 04/12/2026) :
 * - à la confirmation de l'arrêt de la box (fin de période comme immédiat),
 *   chaque abonnement en ligne d'adhérent, sur le compte connecté de la box,
 *   s'arrête à la fin de sa période en cours ; un adhérent en impayé est
 *   arrêté tout de suite. Ni remboursement, ni prorata, ni facture finale ;
 * - les adhérents au comptoir (sans abonnement Stripe) ne sont pas touchés ;
 * - AthleX ne prévient pas les adhérents : ni e-mail ni notification. C'est
 *   pourquoi `stopBoxMember` (qui envoie les deux) n'est pas réutilisé : on
 *   reprend son appel Stripe (`stopSubscription`, qui relâche aussi le
 *   changement de formule programmé) et ses écritures en base ;
 * - annuler un arrêt programmé de la box reprend les abonnements arrêtés par
 *   CET arrêt (journal : `box_stop_id`), et seulement ceux dont on PROUVE
 *   qu'ils sont restés dans l'état laissé par cet arrêt (`preuveDeReprise`) :
 *   un adhérent qui a résilié ensuite n'est jamais repris, le doute vaut
 *   non-reprise ; engagement et changement de formule ne sont pas rétablis.
 *
 * Chaque adhérent est traité à part : un échec n'arrête pas les autres. Il est
 * journalisé sans donnée personnelle et compté ; un second passage le reprend
 * sans doublon (clés d'idempotence dérivées de l'arrêt de la box et de
 * l'abonnement de l'adhérent ; index d'unicité du journal, 20270174).
 */
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ATHLEX_ARRET_KEY, stopSubscription, type StopMode } from '@/lib/stripe/stopSubscription';

/** Statuts d'un abonnement d'adhérent encore vivant (vocabulaire de `box_members`). */
const VIVANTS = ['active', 'trialing', 'past_due', 'unpaid'];
const IMPAYES = ['past_due', 'unpaid'];

export interface AdherentsResult {
  traites: number;
  echecs: number;
  /** Reprise seulement : abonnements sautés faute de preuve (résiliés ensuite, ou doute). */
  non_repris?: number;
}

/** Marque de notre arrêt sur l'abonnement de l'adhérent (métadonnée `athlex_arret`). */
export const marqueArret = (arretId: string) => `box:${arretId}`;

interface Adhesion {
  id: string;
  member_id: string;
  stripe_subscription_id: string;
  subscription_status: string | null;
  subscription_cancel_at_period_end: boolean | null;
}

/** Clé d'idempotence d'un geste sur l'abonnement d'un adhérent : l'arrêt de la box et l'abonnement, jamais l'heure. */
export const adherentKey = (arretId: string, subscriptionId: string, geste: StopMode | 'reprise') =>
  `box-stop:${arretId}:adherent:${subscriptionId}:${geste}`;

function journal(etape: string, champs: Record<string, unknown>) {
  console.error('admin-box-stop error', JSON.stringify({ etape, ...champs }));
}

/**
 * Les abonnements en ligne encore à arrêter : vivants, pas déjà en voie
 * d'arrêt (un arrêt demandé par l'adhérent, le gérant ou un passage
 * précédent). Les adhérents au comptoir n'ont pas d'abonnement Stripe.
 */
export async function adherentsAArreter(supabase: SupabaseClient, boxId: string): Promise<Adhesion[]> {
  const { data, error } = await supabase.from('box_members')
    .select('id, member_id, stripe_subscription_id, subscription_status, subscription_cancel_at_period_end')
    .eq('box_id', boxId)
    .not('stripe_subscription_id', 'is', null)
    .in('subscription_status', VIVANTS);
  if (error) throw new Error(`box_members.select: ${error.message}`);
  return ((data ?? []) as Adhesion[]).filter((a) => !a.subscription_cancel_at_period_end);
}

export const modeAdherent = (a: Pick<Adhesion, 'subscription_status'>): StopMode =>
  (IMPAYES.includes(a.subscription_status ?? '') ? 'now' : 'period_end');

/** Arrête les abonnements en ligne des adhérents, pour l'arrêt de box `arretId`. */
export async function arreterAdherents(
  supabase: SupabaseClient,
  box: { id: string; stripe_account_id: string | null },
  arretId: string,
  auteur: string,
): Promise<AdherentsResult> {
  const cibles = await adherentsAArreter(supabase, box.id);
  let traites = 0;
  let echecs = 0;
  for (const a of cibles) {
    const mode = modeAdherent(a);
    try {
      if (!box.stripe_account_id) throw Object.assign(new Error('compte connecté absent'), { code: 'COMPTE_ABSENT' });
      await stopSubscription({
        stripeAccount: box.stripe_account_id,
        subscriptionId: a.stripe_subscription_id,
        mode,
        idempotencyKey: adherentKey(arretId, a.stripe_subscription_id, mode),
        source: marqueArret(arretId),
      });
      // Écritures en base : celles du webhook correspondant (comme `stopBoxMember`).
      const maj = mode === 'period_end'
        ? { subscription_cancel_at_period_end: true, commitment_end_date: null }
        : {
          subscription_status: 'cancelled', plan_id: null, subscription_cancel_at_period_end: false,
          commitment_end_date: null, subscription_paused: false, pause_started_at: null, pause_resumes_at: null,
        };
      const { error: e1 } = await supabase.from('box_members').update(maj).eq('id', a.id);
      if (e1) throw Object.assign(new Error(e1.message), { code: 'BOX_MEMBERS' });
      if (mode === 'now') {
        const { error: e2 } = await supabase.from('box_members').update({ status: 'inactive' }).eq('id', a.id).eq('status', 'active');
        if (e2) throw Object.assign(new Error(e2.message), { code: 'BOX_MEMBERS' });
      }
      // Journal : un arrêt fait par AthleX, relié à l'arrêt de la box. Déjà journalisé (rejeu) : rien de plus.
      const { error: e3 } = await supabase.from('box_member_subscription_actions').insert({
        box_id: box.id, box_member_id: a.id, member_id: a.member_id, action: 'stop', mode,
        stripe_subscription_id: a.stripe_subscription_id, refund_cents: 0, actor_id: auteur, box_stop_id: arretId,
      });
      if (e3 && e3.code !== '23505') throw Object.assign(new Error(e3.message), { code: 'JOURNAL' });
      traites += 1;
    } catch (err) {
      echecs += 1;
      journal('adherent_arret', { box_id: box.id, arret: arretId, mode, code: (err as { code?: string })?.code ?? null });
    }
  }
  return { traites, echecs };
}

interface ArretAdherent { box_member_id: string; member_id: string; stripe_subscription_id: string; created_at: string }

/**
 * Les abonnements arrêtés par l'arrêt de box `arretId` (fin de période), pas
 * encore repris, et qu'aucun arrêt du gérant n'a suivis depuis.
 */
export async function adherentsAReprendre(supabase: SupabaseClient, boxId: string, arretId: string): Promise<ArretAdherent[]> {
  const { data, error } = await supabase.from('box_member_subscription_actions')
    .select('box_member_id, member_id, stripe_subscription_id, action, mode, box_stop_id, created_at')
    .eq('box_id', boxId);
  if (error) throw new Error(`box_member_subscription_actions.select: ${error.message}`);
  const lignes = (data ?? []) as Array<ArretAdherent & { action: string; mode: string; box_stop_id: string | null }>;
  const arretes = lignes.filter((l) => l.action === 'stop' && l.mode === 'period_end' && l.box_stop_id === arretId && l.stripe_subscription_id);
  return arretes.filter((s) => !lignes.some((l) => l.stripe_subscription_id === s.stripe_subscription_id && (
    (l.action === 'reprise' && l.box_stop_id === arretId)
    // Un arrêt décidé ensuite par le gérant (sans arrêt de box) n'est jamais défait.
    || (l.action === 'stop' && l.box_stop_id === null && l.created_at > s.created_at))));
}

/** Changements d'annulation repérés dans un événement Stripe. */
const CHAMPS_ANNULATION = ['cancel_at_period_end', 'cancel_at', 'canceled_at', 'cancellation_details', 'ended_at'];

export type Preuve = 'reprendre' | 'deja_repris' | 'doute';

/**
 * Peut-on reprendre cet abonnement ? Seulement si l'on PROUVE qu'il est resté
 * dans l'état laissé par notre arrêt. Le doute vaut non-reprise :
 *  1. notre événement d'arrêt (clé d'idempotence de l'arrêt) est encore lisible
 *     chez Stripe — les événements ne se lisent que 30 jours ;
 *  2. depuis, aucun changement n'est venu d'une requête qui n'est pas la nôtre
 *     (résiliation de l'adhérent, du gérant, tableau de bord Stripe…), ni aucun
 *     changement d'annulation que nous n'avons pas fait ;
 *  3. l'abonnement porte toujours notre marque (`athlex_arret = box:<arrêt>`) :
 *     tout arrêt postérieur fait par notre code l'écrase, y compris la
 *     résiliation de l'adhérent quand l'abonnement était déjà en fin de
 *     période (cas où Stripe ne produit aucun événement) ;
 *  4. il est vivant et toujours en fin de période (ou déjà repris par nous).
 */
export async function preuveDeReprise(
  stripe: Stripe, stripeAccount: string, subscriptionId: string, arretId: string, arreteLe: string,
): Promise<Preuve> {
  const cleArret = adherentKey(arretId, subscriptionId, 'period_end');
  const cleReprise = adherentKey(arretId, subscriptionId, 'reprise');
  const depuis = Math.floor(Date.parse(arreteLe) / 1000) - 600;
  const evenements = (await stripe.events.list(
    { types: ['customer.subscription.updated', 'customer.subscription.deleted'], created: { gte: depuis }, limit: 100 },
    { stripeAccount },
  ).autoPagingToArray({ limit: 10000 }))
    .filter((e) => (e.data.object as { id?: string }).id === subscriptionId)
    .sort((a, b) => a.created - b.created);
  const i = evenements.findIndex((e) => e.request?.idempotency_key === cleArret);
  if (i < 0) return 'doute';
  const apres = evenements.slice(i + 1);
  for (const e of apres) {
    const cle = e.request?.idempotency_key ?? null;
    if (cle === cleArret || cle === cleReprise) continue;
    const avant = (e.data.previous_attributes ?? {}) as Record<string, unknown>;
    if (e.request?.id || e.type === 'customer.subscription.deleted' || CHAMPS_ANNULATION.some((k) => k in avant)) return 'doute';
  }
  const sub = await stripe.subscriptions.retrieve(subscriptionId, {}, { stripeAccount });
  if (!['active', 'trialing'].includes(sub.status)) return 'doute';
  const repris = apres.some((e) => e.request?.idempotency_key === cleReprise);
  // Déjà repris par nous (Stripe fait, base en panne au passage précédent) : notre marque a été retirée.
  if (repris) return !sub.cancel_at_period_end && !sub.metadata?.[ATHLEX_ARRET_KEY] ? 'deja_repris' : 'doute';
  return sub.cancel_at_period_end && sub.metadata?.[ATHLEX_ARRET_KEY] === marqueArret(arretId) ? 'reprendre' : 'doute';
}

/**
 * Côté base, l'adhésion est-elle toujours celle que notre arrêt a laissée ?
 * Doute si l'adhérent a quitté la box ou supprimé son compte (l'adhésion a
 * disparu, l'abonnement Stripe peut vivre encore), si elle n'est plus active,
 * a changé d'abonnement, ou si l'adhérent a
 * demandé une résiliation après notre arrêt (`membership_cancellation_requests`,
 * qui ne touche pas Stripe tant que le gérant n'a pas tranché).
 */
export async function adhesionInchangee(supabase: SupabaseClient, boxId: string, a: ArretAdherent): Promise<{ finDePeriode: boolean } | null> {
  const { data: bm, error } = await supabase.from('box_members')
    .select('id, box_id, member_id, status, stripe_subscription_id, subscription_cancel_at_period_end')
    .eq('id', a.box_member_id).maybeSingle();
  if (error) throw Object.assign(new Error(error.message), { code: 'BOX_MEMBERS' });
  const m = bm as { box_id: string; member_id: string; status: string | null; stripe_subscription_id: string | null; subscription_cancel_at_period_end: boolean | null } | null;
  if (!m || m.box_id !== boxId || m.member_id !== a.member_id || m.status !== 'active'
      || m.stripe_subscription_id !== a.stripe_subscription_id) return null;
  const { data: demandes, error: e2 } = await supabase.from('membership_cancellation_requests')
    .select('created_at').eq('box_id', boxId).eq('member_id', a.member_id);
  if (e2) throw Object.assign(new Error(e2.message), { code: 'DEMANDES' });
  if (((demandes ?? []) as Array<{ created_at: string }>).some((d) => d.created_at >= a.created_at)) return null;
  return { finDePeriode: m.subscription_cancel_at_period_end === true };
}

/** Par arrêt de la box : abonnements d'adhérents arrêtés et repris (historique de la carte). */
export async function comptesParArret(supabase: SupabaseClient, boxId: string): Promise<Record<string, { arretes: number; repris: number }>> {
  const { data, error } = await supabase.from('box_member_subscription_actions')
    .select('action, box_stop_id').eq('box_id', boxId);
  if (error) throw new Error(`box_member_subscription_actions.select: ${error.message}`);
  const out: Record<string, { arretes: number; repris: number }> = {};
  for (const l of (data ?? []) as Array<{ action: string; box_stop_id: string | null }>) {
    if (!l.box_stop_id) continue;
    const c = (out[l.box_stop_id] ??= { arretes: 0, repris: 0 });
    if (l.action === 'stop') c.arretes += 1; else if (l.action === 'reprise') c.repris += 1;
  }
  return out;
}

/** Reprend les abonnements des adhérents arrêtés par l'arrêt de box `arretId`. */
export async function reprendreAdherents(
  { supabase, stripe }: { supabase: SupabaseClient; stripe: Stripe },
  box: { id: string; stripe_account_id: string | null },
  arretId: string,
  auteur: string,
): Promise<AdherentsResult> {
  const cibles = await adherentsAReprendre(supabase, box.id, arretId);
  let traites = 0;
  let echecs = 0;
  let nonRepris = 0;
  for (const a of cibles) {
    try {
      if (!box.stripe_account_id) throw Object.assign(new Error('compte connecté absent'), { code: 'COMPTE_ABSENT' });
      const adhesion = await adhesionInchangee(supabase, box.id, a);
      let preuve = adhesion
        ? await preuveDeReprise(stripe, box.stripe_account_id, a.stripe_subscription_id, arretId, a.created_at)
        : 'doute';
      // À reprendre, la base doit aussi le voir en fin de période ; déjà repris chez Stripe par nous, le webhook a pu l'effacer.
      if (preuve === 'reprendre' && !adhesion?.finDePeriode) preuve = 'doute';
      if (preuve === 'doute') {
        // Résilié ensuite, ou impossible à prouver : jamais repris. Compté, sans donnée personnelle.
        nonRepris += 1;
        journal('adherent_non_repris', { box_id: box.id, arret: arretId });
        continue;
      }
      if (preuve === 'reprendre') {
        await stripe.subscriptions.update(
          a.stripe_subscription_id,
          // La marque de notre arrêt est retirée : l'abonnement n'est plus « arrêté par la box ».
          { cancel_at_period_end: false, metadata: { [ATHLEX_ARRET_KEY]: '' } },
          { stripeAccount: box.stripe_account_id, idempotencyKey: adherentKey(arretId, a.stripe_subscription_id, 'reprise') },
        );
      }
      const { error: e1 } = await supabase.from('box_members')
        .update({ subscription_cancel_at_period_end: false }).eq('id', a.box_member_id);
      if (e1) throw Object.assign(new Error(e1.message), { code: 'BOX_MEMBERS' });
      const { error: e2 } = await supabase.from('box_member_subscription_actions').insert({
        box_id: box.id, box_member_id: a.box_member_id, member_id: a.member_id, action: 'reprise', mode: 'period_end',
        stripe_subscription_id: a.stripe_subscription_id, refund_cents: 0, actor_id: auteur, box_stop_id: arretId,
      });
      if (e2 && e2.code !== '23505') throw Object.assign(new Error(e2.message), { code: 'JOURNAL' });
      traites += 1;
    } catch (err) {
      echecs += 1;
      journal('adherent_reprise', { box_id: box.id, arret: arretId, code: (err as { code?: string })?.code ?? null });
    }
  }
  return { traites, echecs, non_repris: nonRepris };
}
