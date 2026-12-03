/**
 * Remise sur l'abonnement AthleX d'une box (#482, lot 5 PR 6) — logique serveur,
 * sans dépendance sur `next/*`. Les routes `/api/admin/boxes/[id]/discount` et
 * `/api/create-checkout` s'en servent. Réservé au super-admin : la garde est
 * dans la route, et la base la refait (`REMISE_AUTEUR_REFUSE`).
 *
 * Ordre d'une pose, toujours le même :
 *   1. `poser_remise_box` — la ligne est RÉSERVÉE en base avant tout appel Stripe ;
 *   2. le bon (coupon) est créé sur le compte de la plateforme ;
 *   3. si la box a un abonnement Stripe, le bon y est appliqué (il REMPLACE les
 *      remises de l'abonnement : jamais deux remises) ;
 *   4. `attacher_bon_remise_box` — la ligne porte le bon : la remise est posée.
 * Un échec après 1 laisse une ligne sans bon : « réservée, pas encore
 * appliquée ». « Réessayer » rejoue 2 à 4 avec les mêmes clés d'idempotence,
 * donc sans second bon ni seconde remise.
 *
 * Box sans abonnement Stripe (essai) : 2 et 4 seulement ; `create-checkout`
 * applique le bon à la souscription.
 *
 * Descente de plan programmée (PR 3) : l'échéancier Stripe porte ses propres
 * remises par phase et les repose à la bascule. Toute pose et tout retrait
 * réalignent donc ses phases sur les remises de l'abonnement.
 *
 * Les clés d'idempotence sont dérivées de la box, du pourcentage, de la durée
 * et du rang de la remise — jamais de l'heure.
 */
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { PLANS, planFromDatabase, type BillingPeriod, type PlanId } from '@/lib/plans';
import { SCHEDULE_MARK, periodOfSubscription } from '@/lib/boxPlanChange';
import type { DiscountDuration, DiscountField, DiscountInput } from '@/lib/boxDiscount';

export interface Deps {
  supabase: SupabaseClient;
  stripe: Stripe;
}

/** Marque de NOS bons (métadonnée du coupon) : la box et la ligne du journal. */
export const COUPON_BOX_KEY = 'athlex_box_id';
export const COUPON_REMISE_KEY = 'athlex_remise_id';

export function discountKey(...parts: (string | number | null | undefined)[]): string {
  return ['box-remise', ...parts.map((p) => (p === null || p === undefined || p === '' ? 'aucun' : p))].join(':');
}

/** Une ligne du journal, telle que la base la rend (`internal.remise_en_jsonb`). */
interface Ligne {
  id: string;
  rang: number;
  percent_off: number;
  duration: DiscountDuration;
  duration_months: number | null;
  stripe_coupon_id: string | null;
  created_by: string;
  created_at: string;
  removed_by: string | null;
  removed_at: string | null;
}

/**
 * - `reservee` : ligne en base, pas encore de bon — Stripe n'a pas suivi ;
 * - `a_la_souscription` : bon créé, la box n'a pas d'abonnement Stripe ;
 * - `appliquee` : l'abonnement Stripe porte le bon ;
 * - `terminee` : l'abonnement existe et ne porte plus le bon (consommé ou échu).
 */
export type DiscountEtat = 'reservee' | 'a_la_souscription' | 'appliquee' | 'terminee';

export interface DiscountLine {
  rang: number;
  percent_off: number;
  duration: DiscountDuration;
  duration_months: number | null;
  created_at: string;
  /** Pseudo de l'auteur (super-admin) ; null si le profil ne se lit plus. */
  auteur: string | null;
  removed_at: string | null;
  retire_par: string | null;
}

export interface BoxDiscountState {
  plan: PlanId;
  period: BillingPeriod;
  /** Prix du plan par période, hors remise, en centimes. */
  prix_cents: number;
  /** `stripe` : abonnement Stripe vivant ; `aucun` : essai ou pas d'abonnement ; `offert` : box offerte. */
  abonnement: 'stripe' | 'aucun' | 'offert';
  remise: (DiscountLine & { etat: DiscountEtat; fin: string | null }) | null;
  /** Remises retirées, la plus récente d'abord. */
  historique: DiscountLine[];
}

type SubLike = Stripe.Subscription;
type DiscountLike = Stripe.Discount;

interface Contexte {
  boxExiste: boolean;
  plan: PlanId;
  manuel: boolean;
  sub: SubLike | null;
  active: Ligne | null;
  historique: Ligne[];
}

const SUB_TERMINE = ['canceled', 'incomplete_expired'];

/** Les remises portées par l'abonnement (objets développés seulement). */
function remisesDe(sub: SubLike | null): DiscountLike[] {
  return (sub?.discounts ?? []).filter((d): d is DiscountLike => !!d && typeof d === 'object');
}

function bonDe(d: DiscountLike): { id: string | null; metadata: Record<string, string> } {
  const c = d.source?.coupon;
  if (!c) return { id: null, metadata: {} };
  return typeof c === 'string' ? { id: c, metadata: {} } : { id: c.id, metadata: (c.metadata ?? {}) as Record<string, string> };
}

/** La remise de l'abonnement qui vient de NOTRE ligne : par le bon, sinon par sa marque. */
function remiseDeLaLigne(sub: SubLike | null, ligne: Ligne): DiscountLike | null {
  return remisesDe(sub).find((d) => {
    const bon = bonDe(d);
    return (!!ligne.stripe_coupon_id && bon.id === ligne.stripe_coupon_id) || bon.metadata[COUPON_REMISE_KEY] === ligne.id;
  }) ?? null;
}

export function etatDeLaRemise(ligne: { stripe_coupon_id: string | null }, aUnAbonnement: boolean, portee: boolean): DiscountEtat {
  if (!ligne.stripe_coupon_id) return 'reservee';
  if (!aUnAbonnement) return 'a_la_souscription';
  return portee ? 'appliquee' : 'terminee';
}

async function lireContexte({ supabase, stripe }: Deps, boxId: string): Promise<Contexte> {
  const { data: box, error: boxErr } = await supabase.from('boxes').select('id').eq('id', boxId).maybeSingle();
  if (boxErr) throw new Error(`boxes.select: ${boxErr.message}`);
  // Box inconnue : rien d'autre n'est lu, Stripe n'est pas appelé.
  if (!box) return { boxExiste: false, plan: planFromDatabase(null), manuel: false, sub: null, active: null, historique: [] };

  const { data: row, error } = await supabase.from('box_subscriptions')
    .select('plan, billing_source, stripe_subscription_id')
    .eq('box_id', boxId)
    .maybeSingle();
  if (error) throw new Error(`box_subscriptions.select: ${error.message}`);
  const r = row as { plan?: unknown; billing_source?: string | null; stripe_subscription_id?: string | null } | null;
  const manuel = r?.billing_source === 'manual';

  const { data: journal, error: jErr } = await supabase.rpc('get_remise_box', { p_box_id: boxId });
  if (jErr) throw new Error(`get_remise_box: ${jErr.message}`);
  const j = (journal ?? {}) as { active?: Ligne | null; historique?: Ligne[] | null };

  let sub: SubLike | null = null;
  if (!manuel && r?.stripe_subscription_id) {
    const s = await stripe.subscriptions.retrieve(r.stripe_subscription_id, { expand: ['discounts.source.coupon'] });
    if (!SUB_TERMINE.includes(s.status)) sub = s;
  }
  return {
    boxExiste: true, plan: planFromDatabase(r?.plan), manuel, sub,
    active: j.active ?? null,
    historique: (j.historique ?? []).filter((l) => !!l.removed_at),
  };
}

async function pseudos(supabase: SupabaseClient, ids: string[]): Promise<Record<string, string>> {
  const uniques = Array.from(new Set(ids.filter(Boolean)));
  if (uniques.length === 0) return {};
  const { data } = await supabase.from('profiles').select('id, username').in('id', uniques);
  const out: Record<string, string> = {};
  for (const p of (data ?? []) as Array<{ id: string; username: string | null }>) if (p.username) out[p.id] = p.username;
  return out;
}

async function etatPublic(deps: Deps, ctx: Contexte): Promise<BoxDiscountState> {
  const noms = await pseudos(deps.supabase, [ctx.active, ...ctx.historique].flatMap((l) => (l ? [l.created_by, l.removed_by ?? ''] : [])));
  const ligne = (l: Ligne): DiscountLine => ({
    rang: l.rang, percent_off: l.percent_off, duration: l.duration, duration_months: l.duration_months,
    created_at: l.created_at, auteur: noms[l.created_by] ?? null,
    removed_at: l.removed_at, retire_par: l.removed_by ? noms[l.removed_by] ?? null : null,
  });
  const period: BillingPeriod = ctx.sub ? periodOfSubscription(ctx.sub) : 'monthly';
  const portee = ctx.active ? remiseDeLaLigne(ctx.sub, ctx.active) : null;
  return {
    plan: ctx.plan,
    period,
    prix_cents: ctx.sub?.items?.data?.[0]?.price?.unit_amount ?? PLANS[ctx.plan].priceCents[period],
    abonnement: ctx.manuel ? 'offert' : ctx.sub ? 'stripe' : 'aucun',
    remise: ctx.active ? {
      ...ligne(ctx.active),
      etat: etatDeLaRemise(ctx.active, !!ctx.sub, !!portee),
      fin: ctx.active.stripe_coupon_id && portee?.end ? new Date(portee.end * 1000).toISOString() : null,
    } : null,
    historique: ctx.historique.map(ligne),
  };
}

/** L'état de la remise d'une box : journal de la base, puis Stripe. Rien n'est écrit. Null : box inconnue. */
export async function readBoxDiscount(deps: Deps, boxId: string): Promise<BoxDiscountState | null> {
  const ctx = await lireContexte(deps, boxId);
  return ctx.boxExiste ? etatPublic(deps, ctx) : null;
}

export type DiscountCode =
  | 'BOX_INTROUVABLE' | 'BOX_OFFERTE' | 'REMISE_DEJA_ACTIVE' | 'REMISE_INVALIDE' | 'REMISE_AUTEUR_REFUSE'
  | 'REMISE_ABSENTE' | 'REMISE_RESERVEE' | 'RIEN_A_REESSAYER';

export const DISCOUNT_MESSAGES: Record<DiscountCode, string> = {
  BOX_INTROUVABLE: 'Box introuvable.',
  BOX_OFFERTE: 'Cette box est offerte : elle n’a pas d’abonnement Stripe, donc pas de remise à poser.',
  REMISE_DEJA_ACTIVE: 'Cette box a déjà une remise. Modifie-la ou retire-la.',
  REMISE_INVALIDE: 'Cette remise n’est pas valide.',
  REMISE_AUTEUR_REFUSE: 'Réservé aux super administrateurs.',
  REMISE_ABSENTE: 'Cette box n’a pas de remise.',
  REMISE_RESERVEE: 'Remise réservée, pas encore appliquée chez Stripe. Réessaie depuis la fiche de la box.',
  RIEN_A_REESSAYER: 'Cette remise est déjà appliquée : rien à réessayer.',
};

const STATUTS: Record<DiscountCode, number> = {
  BOX_INTROUVABLE: 404, BOX_OFFERTE: 409, REMISE_DEJA_ACTIVE: 409, REMISE_INVALIDE: 400, REMISE_AUTEUR_REFUSE: 403,
  REMISE_ABSENTE: 409, REMISE_RESERVEE: 502, RIEN_A_REESSAYER: 409,
};

export type DiscountResult =
  | { ok: true; state: BoxDiscountState }
  | { ok: false; status: number; code: DiscountCode; message: string; field?: DiscountField };

const refuse = (code: DiscountCode): DiscountResult => ({ ok: false, status: STATUTS[code], code, message: DISCOUNT_MESSAGES[code] });

/** Refus de la base (`CODE: message`) → code connu, ou null. */
function codeDeLaBase(error: { message?: string | null } | null): DiscountCode | null {
  const code = (error?.message ?? '').split(':')[0];
  return (['BOX_INTROUVABLE', 'REMISE_DEJA_ACTIVE', 'REMISE_INVALIDE', 'REMISE_AUTEUR_REFUSE'] as DiscountCode[]).find((c) => c === code) ?? null;
}

/** Journal serveur, sans donnée personnelle : identifiants techniques et codes seulement. */
function journal(etape: string, champs: Record<string, unknown>) {
  console.error('box-remise', JSON.stringify({ etape, ...champs }));
}

const ECHEANCIER_VIVANT = ['not_started', 'active'];
const idDe = (v: unknown): string | null => (typeof v === 'string' ? v : (v as { id?: string } | null)?.id ?? null);

/**
 * Descente programmée : les phases en cours et à venir de NOTRE échéancier
 * reprennent exactement les remises de l'abonnement (par leur identifiant : la
 * remise continue, elle n'est pas reposée). Sans cela, la bascule reposerait
 * la remise d'avant, ou en garderait une retirée.
 * Rien à faire sans échéancier vivant, ou si les phases sont déjà alignées.
 */
async function alignerEcheancier(stripe: Stripe, boxId: string, sub: SubLike, cle: string): Promise<void> {
  const scheduleId = idDe(sub.schedule);
  if (!scheduleId) return;
  const s = await stripe.subscriptionSchedules.retrieve(scheduleId);
  if (!ECHEANCIER_VIVANT.includes(s.status)) return;
  if (!(s.metadata?.[SCHEDULE_MARK] === '1' && s.metadata?.box_id === boxId)) {
    // Échéancier posé à la main chez Stripe : il n'est pas réécrit d'ici.
    journal('echeancier_etranger', { box_id: boxId });
    return;
  }
  const voulues = (sub.discounts ?? []).map(idDe).filter((id): id is string => !!id);
  const debut = s.current_phase?.start_date ?? 0;
  const phases = s.phases.filter((ph) => ph.start_date >= debut);
  const alignee = (ph: Stripe.SubscriptionSchedule.Phase) => {
    const portees = (ph.discounts ?? []).map((d) => idDe(d.discount));
    return portees.length === voulues.length && portees.every((id, i) => id === voulues[i]);
  };
  if (phases.every(alignee)) return;
  await stripe.subscriptionSchedules.update(
    scheduleId,
    {
      proration_behavior: 'none',
      phases: phases.map((ph) => ({
        start_date: ph.start_date,
        end_date: ph.end_date,
        items: ph.items.map((i) => ({ price: idDe(i.price)!, quantity: i.quantity ?? 1 })),
        proration_behavior: 'none' as const,
        discounts: voulues.length > 0 ? voulues.map((discount) => ({ discount })) : ('' as const),
      })),
    },
    { idempotencyKey: cle },
  );
}

/** Étapes 2 à 4 : le bon, son application à l'abonnement, puis l'attache en base. Rejouable. */
async function appliquer({ supabase, stripe }: Deps, boxId: string, ligne: Ligne, sub: SubLike | null): Promise<void> {
  const bon = await stripe.coupons.create(
    {
      percent_off: ligne.percent_off,
      duration: ligne.duration,
      ...(ligne.duration === 'repeating' ? { duration_in_months: ligne.duration_months ?? undefined } : {}),
      name: `Remise AthleX ${ligne.percent_off} %`,
      metadata: { [COUPON_BOX_KEY]: boxId, [COUPON_REMISE_KEY]: ligne.id, rang: String(ligne.rang) },
    },
    { idempotencyKey: discountKey('bon', boxId, ligne.percent_off, ligne.duration, ligne.duration_months, ligne.rang) },
  );

  // L'état est relu chez Stripe : un abonnement qui porte déjà ce bon n'est pas retouché.
  let courant = sub;
  if (sub && !remisesDe(sub).some((d) => bonDe(d).id === bon.id)) {
    courant = await stripe.subscriptions.update(
      sub.id,
      { discounts: [{ coupon: bon.id }], expand: ['discounts.source.coupon'] },
      { idempotencyKey: discountKey('pose', sub.id, boxId, ligne.percent_off, ligne.duration, ligne.duration_months, ligne.rang) },
    );
  }
  if (courant) await alignerEcheancier(stripe, boxId, courant, discountKey('phases-pose', boxId, ligne.rang));

  const { error } = await supabase.rpc('attacher_bon_remise_box', { p_remise_id: ligne.id, p_stripe_coupon_id: bon.id });
  if (error) throw new Error(`attacher_bon_remise_box: ${error.message}`);
}

/** Retire de l'abonnement les remises venues de NOS bons pour cette box ; les autres restent. */
async function retirerChezStripe({ stripe }: Deps, boxId: string, ligne: Ligne, sub: SubLike | null): Promise<void> {
  if (!sub) return;
  const toutes = remisesDe(sub);
  const gardees = toutes.filter((d) => {
    const bon = bonDe(d);
    return !(bon.metadata[COUPON_BOX_KEY] === boxId || (!!ligne.stripe_coupon_id && bon.id === ligne.stripe_coupon_id));
  });
  let courant = sub;
  if (gardees.length !== toutes.length) {
    courant = await stripe.subscriptions.update(
      sub.id,
      { discounts: gardees.length > 0 ? gardees.map((d) => ({ discount: d.id })) : '', expand: ['discounts.source.coupon'] },
      { idempotencyKey: discountKey('retrait', sub.id, boxId, ligne.rang) },
    );
  }
  await alignerEcheancier(stripe, boxId, courant, discountKey('phases-retrait', boxId, ligne.rang));
}

async function clore(deps: Deps, boxId: string, auteur: string): Promise<DiscountResult | null> {
  const { error } = await deps.supabase.rpc('retirer_remise_box', { p_box_id: boxId, p_auteur: auteur });
  if (!error) return null;
  const code = codeDeLaBase(error);
  if (!code) throw new Error(`retirer_remise_box: ${error.message}`);
  return refuse(code);
}

/**
 * Pose une remise. Une remise TERMINÉE chez Stripe est d'abord close en base
 * (`retirer_remise_box`) ; une remise encore vivante est refusée, sauf
 * `remplacer` (« Modifier » : retirer puis poser, deux lignes au journal).
 */
export async function poserRemise(deps: Deps, boxId: string, input: DiscountInput, auteur: string, remplacer = false): Promise<DiscountResult> {
  const ctx = await lireContexte(deps, boxId);
  if (!ctx.boxExiste) return refuse('BOX_INTROUVABLE');
  if (ctx.manuel) return refuse('BOX_OFFERTE');

  let sub = ctx.sub;
  if (ctx.active) {
    const terminee = etatDeLaRemise(ctx.active, !!sub, !!remiseDeLaLigne(sub, ctx.active)) === 'terminee';
    if (!terminee && !remplacer) return refuse('REMISE_DEJA_ACTIVE');
    // Stripe d'abord : si le retrait échoue là-bas, la ligne reste et rien n'a changé.
    if (!terminee) {
      await retirerChezStripe(deps, boxId, ctx.active, sub);
      if (sub) sub = await deps.stripe.subscriptions.retrieve(sub.id, { expand: ['discounts.source.coupon'] });
    }
    const refus = await clore(deps, boxId, auteur);
    if (refus) return refus;
  }

  // 1. Réservation en base, AVANT tout appel Stripe de pose.
  const { data, error } = await deps.supabase.rpc('poser_remise_box', {
    p_box_id: boxId, p_percent_off: input.percent_off, p_duration: input.duration,
    p_duration_months: input.duration_months, p_auteur: auteur,
  });
  if (error) {
    const code = codeDeLaBase(error);
    if (!code) throw new Error(`poser_remise_box: ${error.message}`);
    return refuse(code);
  }
  const ligne = data as Ligne;

  try {
    await appliquer(deps, boxId, ligne, sub);
  } catch (err: any) {
    journal('pose_echouee', { box_id: boxId, rang: ligne.rang, type: err?.type ?? null, code: err?.code ?? null, status: err?.statusCode ?? null });
    return refuse('REMISE_RESERVEE');
  }
  return { ok: true, state: (await readBoxDiscount(deps, boxId))! };
}

/** « Réessayer » : rejoue le bon, l'application et l'attache d'une remise réservée. */
export async function reessayerRemise(deps: Deps, boxId: string): Promise<DiscountResult> {
  const ctx = await lireContexte(deps, boxId);
  if (!ctx.boxExiste) return refuse('BOX_INTROUVABLE');
  if (!ctx.active) return refuse('REMISE_ABSENTE');
  if (ctx.active.stripe_coupon_id) return refuse('RIEN_A_REESSAYER');
  try {
    await appliquer(deps, boxId, ctx.active, ctx.sub);
  } catch (err: any) {
    journal('reessai_echoue', { box_id: boxId, rang: ctx.active.rang, type: err?.type ?? null, code: err?.code ?? null, status: err?.statusCode ?? null });
    return refuse('REMISE_RESERVEE');
  }
  return { ok: true, state: (await readBoxDiscount(deps, boxId))! };
}

/** Retire la remise : Stripe d'abord, puis la ligne est close en base. */
export async function retirerRemise(deps: Deps, boxId: string, auteur: string): Promise<DiscountResult> {
  const ctx = await lireContexte(deps, boxId);
  if (!ctx.boxExiste) return refuse('BOX_INTROUVABLE');
  if (!ctx.active) return refuse('REMISE_ABSENTE');
  await retirerChezStripe(deps, boxId, ctx.active, ctx.sub);
  const refus = await clore(deps, boxId, auteur);
  if (refus) return refus;
  return { ok: true, state: (await readBoxDiscount(deps, boxId))! };
}

/**
 * Souscription (`create-checkout`) : le bon de la remise active de la box, ou
 * null. Une remise seulement réservée (sans bon) ne s'applique pas ici :
 * « Réessayer » la posera sur l'abonnement une fois créé.
 */
export async function activeDiscountCoupon(supabase: SupabaseClient, boxId: string): Promise<string | null> {
  const { data, error } = await supabase.rpc('get_remise_box', { p_box_id: boxId });
  if (error) throw new Error(`get_remise_box: ${error.message}`);
  return ((data ?? {}) as { active?: { stripe_coupon_id?: string | null } | null }).active?.stripe_coupon_id ?? null;
}
