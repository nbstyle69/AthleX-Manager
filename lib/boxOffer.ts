/**
 * Offrir une box, ou cesser de l'offrir, depuis /admin (#482) — `super_admin`
 * seul (garde dans la route).
 *
 * Offrir : la box garde son plan et ne paie plus d'abonnement AthleX
 * (`billing_source = 'manual'`). Refusé tant qu'un abonnement Stripe vit
 * (l'état lu CHEZ STRIPE fait foi, pas la ligne), pour une box archivée ou en
 * archivage programmé, et pour une box supplémentaire de son propriétaire
 * (elle dépend de l'option Multi). Les sessions Checkout de souscription encore
 * ouvertes sont expirées (#501), puis la remise éventuelle est retirée.
 *
 * Ne plus offrir : la box repasse en essai de `TRIAL_DAYS` jours, sur son plan.
 *
 * Chaque bascule est UNE écriture conditionnée à l'état lu : deux appels
 * concurrents ne peuvent pas se croiser. Journal côté serveur, sans donnée
 * personnelle : box, auteur, action, plan.
 */
import { TRIAL_DAYS, planFromDatabase, type PlanId } from '@/lib/plans';
import { refusalFor } from '@/lib/boxEntryGuard';
import { retirerRemise, type Deps } from '@/lib/boxDiscountServer';

export type OfferAction = 'offrir' | 'ne_plus_offrir';

export type OfferCode =
  | 'BOX_INTROUVABLE' | 'ABONNEMENT_ABSENT' | 'BOX_ARCHIVEE' | 'BOX_ARCHIVAGE_PROGRAMME' | 'BOX_SUPPLEMENTAIRE'
  | 'ABONNEMENT_EN_COURS' | 'ABONNEMENT_IMPAYE' | 'DEJA_OFFERTE' | 'PAS_OFFERTE' | 'PAIEMENT_EN_COURS';

export const OFFER_MESSAGES: Record<OfferCode, string> = {
  BOX_INTROUVABLE: 'Box introuvable.',
  ABONNEMENT_ABSENT: 'Cette box n’a pas de ligne d’abonnement AthleX. Contacte le support technique.',
  BOX_ARCHIVEE: 'Cette box est archivée. Désarchive-la d’abord.',
  BOX_ARCHIVAGE_PROGRAMME: 'L’archivage de cette box est programmé. Annule-le d’abord.',
  BOX_SUPPLEMENTAIRE: 'Cette box est une box supplémentaire de son propriétaire : elle dépend de l’option Multi et ne peut pas être offerte ici.',
  ABONNEMENT_EN_COURS: 'Cette box a un abonnement Stripe en cours. Arrête-le d’abord, puis offre la box.',
  ABONNEMENT_IMPAYE: 'Cette box a un abonnement Stripe en impayé. Arrête-le d’abord, puis offre la box.',
  DEJA_OFFERTE: 'Cette box est déjà offerte.',
  PAS_OFFERTE: 'Cette box n’est pas offerte.',
  PAIEMENT_EN_COURS: 'Un paiement est en cours pour cette box. Réessaie dans un instant.',
};

/** Refus côté gérant : la souscription d'une box offerte est fermée (`create-checkout`). */
export const BOX_OFFERTE_SOUSCRIPTION = 'L’abonnement de ta box est géré par AthleX. Écris-nous pour le modifier.';

export type OfferResult =
  | { ok: true; offerte: boolean; plan: PlanId; trial_ends_at: string | null; remise_retiree: boolean }
  | { ok: false; status: number; code: OfferCode; message: string };

const refuse = (code: OfferCode, status = 409): OfferResult => ({ ok: false, status, code, message: OFFER_MESSAGES[code] });

/** Statuts Stripe d'un abonnement mort : tout autre statut est vivant. */
const SUB_TERMINE = ['canceled', 'incomplete_expired'];
const SUB_IMPAYE = ['past_due', 'unpaid'];

export async function changeBoxOffer(deps: Deps, boxId: string, action: OfferAction, auteur: string, now: Date = new Date()): Promise<OfferResult> {
  const { supabase, stripe } = deps;
  const { data: boxRow, error: boxErr } = await supabase.from('boxes')
    .select('id, owner_id, archived_at, archive_scheduled_at').eq('id', boxId).maybeSingle();
  if (boxErr) throw new Error(`boxes.select: ${boxErr.message}`);
  const box = boxRow as { owner_id: string; archived_at: string | null; archive_scheduled_at: string | null } | null;
  if (!box) return refuse('BOX_INTROUVABLE', 404);

  const { data: row, error } = await supabase.from('box_subscriptions')
    .select('plan, billing_source, stripe_subscription_id, stripe_customer_id').eq('box_id', boxId).maybeSingle();
  if (error) throw new Error(`box_subscriptions.select: ${error.message}`);
  const sub = row as { plan?: unknown; billing_source?: string | null; stripe_subscription_id?: string | null; stripe_customer_id?: string | null } | null;
  // La box existe mais n'a pas de ligne d'abonnement (#513) : ce n'est pas une box introuvable.
  if (!sub) return refuse('ABONNEMENT_ABSENT');
  const plan = planFromDatabase(sub.plan);
  const offerte = sub.billing_source === 'manual';

  if (action === 'offrir' && offerte) return refuse('DEJA_OFFERTE');
  if (action === 'ne_plus_offrir' && !offerte) return refuse('PAS_OFFERTE');
  const ferme = refusalFor(box, 'abonnement_box');
  if (ferme) return refuse(ferme.code);

  if (action === 'ne_plus_offrir') {
    const trialEndsAt = new Date(now.getTime() + TRIAL_DAYS * 86_400_000).toISOString();
    const { data, error: wErr } = await supabase.from('box_subscriptions')
      .update({ billing_source: 'stripe', status: 'trialing', plan_tier: 'trial', trial_ends_at: trialEndsAt, current_period_end: null })
      .eq('box_id', boxId).eq('billing_source', 'manual').select('box_id');
    if (wErr) throw new Error(`box_subscriptions.update: ${wErr.message}`);
    if (!data?.length) return refuse('PAS_OFFERTE');
    console.info('box-offerte', JSON.stringify({ box_id: boxId, auteur, action, plan }));
    return { ok: true, offerte: false, plan, trial_ends_at: trialEndsAt, remise_retiree: false };
  }

  // Box supplémentaire : seule la première box du propriétaire porte un abonnement de box.
  const { data: owned, error: ownErr } = await supabase.from('boxes')
    .select('id').eq('owner_id', box.owner_id).order('created_at', { ascending: true }).limit(1);
  if (ownErr) throw new Error(`boxes.owner: ${ownErr.message}`);
  if ((owned?.[0] as { id: string } | undefined)?.id !== boxId) return refuse('BOX_SUPPLEMENTAIRE');

  // L'abonnement lu chez Stripe fait foi : la ligne peut être en retard d'un webhook.
  const subId = sub.stripe_subscription_id ?? null;
  if (subId) {
    const s = await stripe.subscriptions.retrieve(subId);
    if (SUB_IMPAYE.includes(s.status)) return refuse('ABONNEMENT_IMPAYE');
    if (!SUB_TERMINE.includes(s.status)) return refuse('ABONNEMENT_EN_COURS');
  }

  // Sessions Checkout de souscription encore ouvertes (#501) : expirées, pour
  // qu'aucun paiement n'arrive sur une box offerte. Une session qui se termine
  // pendant ce temps ne s'expire plus : l'offre est refusée.
  if (sub.stripe_customer_id) {
    const ouvertes = await stripe.checkout.sessions.list({ customer: sub.stripe_customer_id, status: 'open', limit: 100 });
    for (const session of ouvertes.data.filter((x) => x.metadata?.box_id === boxId)) {
      try {
        await stripe.checkout.sessions.expire(session.id, {}, { idempotencyKey: `box-offre:expire:${session.id}` });
      } catch {
        const relue = await stripe.checkout.sessions.retrieve(session.id);
        if (relue.status !== 'expired') return refuse('PAIEMENT_EN_COURS');
      }
    }
  }

  // Remise : l'abonnement est mort, il n'y a rien à retirer chez Stripe ; la ligne est close avec l'auteur.
  const remise = await retirerRemise(deps, boxId, auteur);
  if (!remise.ok && remise.code !== 'REMISE_ABSENTE') throw new Error(`retrait de la remise: ${remise.code}`);

  // Conditionnée à la ligne lue : pas offerte, et le même abonnement (mort) qu'à la lecture.
  const ecriture = supabase.from('box_subscriptions')
    .update({ billing_source: 'manual', status: 'active', plan_tier: 'complete', trial_ends_at: null, current_period_end: null, stripe_subscription_id: null })
    .eq('box_id', boxId).eq('billing_source', 'stripe');
  const { data, error: wErr } = await (subId ? ecriture.eq('stripe_subscription_id', subId) : ecriture.is('stripe_subscription_id', null)).select('box_id');
  if (wErr) throw new Error(`box_subscriptions.update: ${wErr.message}`);
  if (!data?.length) return refuse('DEJA_OFFERTE');
  console.info('box-offerte', JSON.stringify({ box_id: boxId, auteur, action, plan, remise_retiree: remise.ok }));
  return { ok: true, offerte: true, plan, trial_ends_at: null, remise_retiree: remise.ok };
}
