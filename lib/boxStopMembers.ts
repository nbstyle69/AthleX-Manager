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
 *   CET arrêt (journal : `box_stop_id`), et seulement ceux-là ; engagement et
 *   changement de formule ne sont pas rétablis.
 *
 * Chaque adhérent est traité à part : un échec n'arrête pas les autres. Il est
 * journalisé sans donnée personnelle et compté ; un second passage le reprend
 * sans doublon (clés d'idempotence dérivées de l'arrêt de la box et de
 * l'abonnement de l'adhérent ; index d'unicité du journal, 20270174).
 */
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { stopSubscription, type StopMode } from '@/lib/stripe/stopSubscription';

/** Statuts d'un abonnement d'adhérent encore vivant (vocabulaire de `box_members`). */
const VIVANTS = ['active', 'trialing', 'past_due', 'unpaid'];
const IMPAYES = ['past_due', 'unpaid'];

export interface AdherentsResult { traites: number; echecs: number }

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
  for (const a of cibles) {
    try {
      if (!box.stripe_account_id) throw Object.assign(new Error('compte connecté absent'), { code: 'COMPTE_ABSENT' });
      await stripe.subscriptions.update(
        a.stripe_subscription_id,
        { cancel_at_period_end: false },
        { stripeAccount: box.stripe_account_id, idempotencyKey: adherentKey(arretId, a.stripe_subscription_id, 'reprise') },
      );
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
  return { traites, echecs };
}
