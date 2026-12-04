/**
 * Arrêter l'abonnement AthleX d'une box depuis /admin (nbstyle69/AthleX-Manager#501)
 * — `super_admin` seul (garde dans la route).
 *
 * Deux modes : à la fin de la période payée (`cancel_at_period_end`), ou tout
 * de suite, sans prorata ni facture finale. Seul un arrêt programmé par AthleX
 * s'annule.
 *
 * Ordre imposé, pour chaque geste :
 *   1. l'état est lu en base PUIS chez Stripe (Stripe fait foi) ;
 *   2. l'arrêt est réservé au journal (`poser_arret_abonnement_box`) ;
 *   3. l'appel Stripe, avec une clé d'idempotence dérivée de l'id de l'arrêt ;
 *   4. l'arrêt est confirmé (`confirmer_arret_abonnement_box`).
 * L'état final de `box_subscriptions` est écrit par le webhook de la
 * plateforme, jamais ici.
 *
 * E-mail au gérant, si demandé : l'envoi est réservé en base
 * (`reserver_notification_arret_box`) AVANT l'appel à Resend ; une réservation
 * refusée n'envoie rien. Un oubli vaut mieux qu'un double envoi.
 *
 * Journaux serveur sans donnée personnelle : box, auteur, mode, étape.
 */
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { planFromDatabase, isPlanId, type PlanId } from '@/lib/plans';
import { SCHEDULE_MARK, releaseOurSchedule } from '@/lib/boxPlanChange';
import { retirerRemise } from '@/lib/boxDiscountServer';
import { bonjour, fullDate, memberFirstName, sendMemberEmail } from '@/lib/members/stopMembership';
import { ATHLEX_CONTACT_EMAIL, SITE_URL } from '@/lib/site-url';
import { adherentsAArreter, adherentsAReprendre, arreterAdherents, comptesParArret, modeAdherent, reprendreAdherents, type AdherentsResult } from '@/lib/boxStopMembers';

export interface Deps {
  supabase: SupabaseClient;
  stripe: Stripe;
}

export type StopMode = 'period_end' | 'now';

export type StopCode =
  | 'BOX_INTROUVABLE' | 'BOX_OFFERTE' | 'SANS_ABONNEMENT' | 'DEJA_ARRETE' | 'DEJA_PROGRAMME'
  | 'IMPAYE_IMMEDIAT' | 'BOX_ARCHIVEE' | 'BOX_ARCHIVAGE_PROGRAMME' | 'ECHEANCIER_ETRANGER' | 'AUCUN_ARRET';

/** Textes validés (plan de #501). `{date}` est remplacé. */
export const STOP_MESSAGES: Record<StopCode, string> = {
  BOX_INTROUVABLE: 'Box introuvable.',
  BOX_OFFERTE: 'Cette box est offerte : elle n’a pas d’abonnement à arrêter.',
  SANS_ABONNEMENT: 'Cette box n’a pas d’abonnement Stripe à arrêter.',
  DEJA_ARRETE: 'Cet abonnement est déjà arrêté.',
  DEJA_PROGRAMME: 'L’arrêt de cet abonnement est déjà programmé le {date}.',
  IMPAYE_IMMEDIAT: 'Cet abonnement est en impayé : il ne peut être arrêté qu’immédiatement.',
  BOX_ARCHIVEE: 'Cette box est archivée : son abonnement est déjà arrêté.',
  BOX_ARCHIVAGE_PROGRAMME: 'L’archivage de cette box est programmé : son abonnement s’arrête avec lui.',
  ECHEANCIER_ETRANGER: 'Cet abonnement suit un échéancier Stripe qui n’est pas le nôtre. Règle-le dans Stripe.',
  AUCUN_ARRET: 'Aucun arrêt programmé par AthleX à annuler.',
};

/** Une ligne du journal, telle que la base la rend (`internal.arret_en_jsonb`). */
export interface ArretLigne {
  id: string;
  box_id: string;
  rang: number;
  stripe_subscription_id: string;
  mode: StopMode;
  effective_at: string;
  created_by: string;
  created_at: string;
  applied_at: string | null;
  notified_at: string | null;
  canceled_by: string | null;
  canceled_at: string | null;
  canceled_notified_at: string | null;
}

export interface StopHistoryLine {
  rang: number;
  mode: StopMode;
  effective_at: string;
  created_at: string;
  auteur: string | null;
  applique: boolean;
  gerant_prevenu: boolean;
  canceled_at: string | null;
  annule_par: string | null;
  annulation_prevenue: boolean;
  /** Abonnements d'adhérents arrêtés par cet arrêt, et repris à son annulation (#501). */
  adherents: { arretes: number; repris: number } | null;
}

export interface BoxStopState {
  abonnement: 'stripe' | 'aucun' | 'offert';
  plan: PlanId;
  /** Statut chez Stripe ; null sans abonnement vivant. */
  status: string | null;
  /** Fin de la période payée (ou de l'essai) ; null sans abonnement vivant. */
  period_end: string | null;
  impaye: boolean;
  /** Arrêt en voie chez Stripe : par AthleX (journal) ou par le gérant. */
  programme: { par: 'athlex' | 'gerant'; at: string; auteur: string | null } | null;
  /** Notre descente programmée, abandonnée par un arrêt en fin de période. */
  descente: PlanId | null;
  echeancier_etranger: boolean;
  remise_percent: number | null;
  archive: 'archivee' | 'programmee' | null;
  historique: StopHistoryLine[];
  /**
   * Adhérents (#501), en nombres seulement : abonnements en ligne qu'un arrêt
   * arrêterait maintenant (dont les impayés, tout de suite) ; ceux qui restent
   * à arrêter pour le dernier arrêt fait (un second clic les reprend) ; ceux
   * qu'annuler l'arrêt programmé reprendrait.
   */
  adherents: { a_arreter: number; impayes: number; restants: { mode: StopMode; nombre: number } | null; a_reprendre: number };
}

export type StopResult =
  | { ok: true; mode: StopMode | 'annulation'; effective_at: string | null; email: 'envoye' | 'non_parti' | 'non_demande'; adherents: AdherentsResult }
  | { ok: false; status: number; code: StopCode; message: string };

const SUB_TERMINE = ['canceled', 'incomplete_expired'];
const SUB_IMPAYE = ['past_due', 'unpaid'];
const SCHEDULE_VIVANT = ['not_started', 'active'];

const refuse = (code: StopCode, date: string | null = null, status = 409): StopResult =>
  ({ ok: false, status, code, message: STOP_MESSAGES[code].replace('{date}', date ? fullDate(date) : '') });

/** Clé d'idempotence d'un geste Stripe : dérivée de l'id de l'arrêt, jamais de l'heure. */
export const stopKey = (arretId: string, geste: StopMode | 'annulation') => `box-stop:${arretId}:${geste}`;

function journal(etape: string, champs: Record<string, unknown>) {
  console.error('admin-box-stop error', JSON.stringify({ etape, ...champs }));
}

const iso = (epoch: number | null | undefined) => (epoch ? new Date(epoch * 1000).toISOString() : null);

function periodEnd(sub: Stripe.Subscription): string | null {
  const s = sub as unknown as { current_period_end?: number; items?: { data?: Array<{ current_period_end?: number }> } };
  return iso(s.current_period_end ?? s.items?.data?.[0]?.current_period_end ?? null);
}

interface Contexte {
  box: { id: string; name: string; slug: string | null; owner_id: string | null; archived_at: string | null; archive_scheduled_at: string | null; stripe_account_id: string | null };
  plan: PlanId;
  offerte: boolean;
  sub: Stripe.Subscription | null;
  /** Échéancier vivant de l'abonnement : le nôtre (avec son plan visé) ou un autre. */
  schedule: { id: string; ours: boolean; cible: PlanId | null } | null;
  programme: ArretLigne | null;
  historique: ArretLigne[];
}

/** Box, ligne d'abonnement, journal, puis Stripe. Rien n'est écrit. Null : box inconnue. */
async function lireContexte({ supabase, stripe }: Deps, boxId: string): Promise<Contexte | null> {
  const { data: boxRow, error: boxErr } = await supabase.from('boxes')
    .select('id, name, slug, owner_id, archived_at, archive_scheduled_at, stripe_account_id').eq('id', boxId).maybeSingle();
  if (boxErr) throw new Error(`boxes.select: ${boxErr.message}`);
  if (!boxRow) return null;

  const { data: row, error } = await supabase.from('box_subscriptions')
    .select('plan, billing_source, stripe_subscription_id').eq('box_id', boxId).maybeSingle();
  if (error) throw new Error(`box_subscriptions.select: ${error.message}`);
  const r = row as { plan?: unknown; billing_source?: string | null; stripe_subscription_id?: string | null } | null;

  const { data: j, error: jErr } = await supabase.rpc('get_arret_abonnement_box', { p_box_id: boxId });
  if (jErr) throw new Error(`get_arret_abonnement_box: ${jErr.message}`);
  const lu = (j ?? {}) as { programme?: ArretLigne | null; historique?: ArretLigne[] | null };

  const offerte = r?.billing_source === 'manual';
  let sub: Stripe.Subscription | null = null;
  let schedule: Contexte['schedule'] = null;
  if (!offerte && r?.stripe_subscription_id) {
    const s = await stripe.subscriptions.retrieve(r.stripe_subscription_id);
    if (!SUB_TERMINE.includes(s.status)) {
      sub = s;
      const sid = typeof s.schedule === 'string' ? s.schedule : s.schedule?.id ?? null;
      if (sid) {
        const sch = await stripe.subscriptionSchedules.retrieve(sid);
        if (SCHEDULE_VIVANT.includes(sch.status)) {
          const ours = sch.metadata?.[SCHEDULE_MARK] === '1' && sch.metadata?.box_id === boxId;
          const cible = sch.metadata?.plan_cible;
          schedule = { id: sch.id, ours, cible: isPlanId(cible) ? cible : null };
        }
      }
    }
  }
  return {
    box: boxRow as Contexte['box'],
    plan: planFromDatabase(r?.plan),
    offerte,
    sub,
    schedule,
    programme: lu.programme ?? null,
    historique: lu.historique ?? [],
  };
}

/** Notre arrêt programmé, s'il porte sur l'abonnement en cours. */
const notreArret = (ctx: Contexte) =>
  (ctx.programme && ctx.sub && ctx.programme.stripe_subscription_id === ctx.sub.id ? ctx.programme : null);

const enVoieDArret = (sub: Stripe.Subscription) => !!sub.cancel_at_period_end || !!sub.cancel_at;

/**
 * Le dernier arrêt fait et non annulé, s'il est toujours en vigueur : en fin de
 * période, notre arrêt de l'abonnement en cours ; immédiat, plus d'abonnement
 * vivant. C'est sur lui qu'un second clic reprend les adhérents en échec.
 */
function dernierArretEnVigueur(c: Contexte): ArretLigne | null {
  const d = [...c.historique].sort((a, b) => b.rang - a.rang).find((l) => !!l.applied_at && !l.canceled_at) ?? null;
  if (!d) return null;
  if (d.mode === 'now') return c.sub ? null : d;
  return c.sub && enVoieDArret(c.sub) && notreArret(c)?.id === d.id ? d : null;
}

async function pseudos(supabase: SupabaseClient, ids: string[]): Promise<Record<string, string>> {
  const uniques = Array.from(new Set(ids.filter(Boolean)));
  if (uniques.length === 0) return {};
  const { data } = await supabase.from('profiles').select('id, username').in('id', uniques);
  const out: Record<string, string> = {};
  for (const p of (data ?? []) as Array<{ id: string; username: string | null }>) if (p.username) out[p.id] = p.username;
  return out;
}

/** L'état affiché par la carte « Abonnement AthleX ». Rien n'est écrit. Null : box inconnue. */
export async function readBoxStop(deps: Deps, boxId: string): Promise<BoxStopState | null> {
  const ctx = await lireContexte(deps, boxId);
  if (!ctx) return null;
  const noms = await pseudos(deps.supabase, ctx.historique.flatMap((l) => [l.created_by, l.canceled_by ?? '']));
  const { data: remise } = await deps.supabase.rpc('get_remise_box', { p_box_id: boxId });
  const active = ((remise ?? {}) as { active?: { percent_off?: number } | null }).active ?? null;

  const sub = ctx.sub;
  const fin = sub ? periodEnd(sub) : null;
  const nous = notreArret(ctx);
  let programme: BoxStopState['programme'] = null;
  if (sub && enVoieDArret(sub)) {
    const at = iso(sub.cancel_at) ?? fin ?? '';
    programme = nous ? { par: 'athlex', at, auteur: noms[nous.created_by] ?? null } : { par: 'gerant', at, auteur: null };
  }
  const enLigne = await adherentsAArreter(deps.supabase, boxId);
  const parArret = await comptesParArret(deps.supabase, boxId);
  const dernier = dernierArretEnVigueur(ctx);
  const adherents: BoxStopState['adherents'] = {
    a_arreter: enLigne.length,
    impayes: enLigne.filter((a) => modeAdherent(a) === 'now').length,
    restants: dernier && enLigne.length > 0 ? { mode: dernier.mode, nombre: enLigne.length } : null,
    a_reprendre: nous ? (await adherentsAReprendre(deps.supabase, boxId, nous.id)).length : 0,
  };
  return {
    adherents,
    abonnement: ctx.offerte ? 'offert' : sub ? 'stripe' : 'aucun',
    plan: ctx.plan,
    status: sub?.status ?? null,
    period_end: fin,
    impaye: !!sub && SUB_IMPAYE.includes(sub.status),
    programme,
    descente: ctx.schedule?.ours ? ctx.schedule.cible : null,
    echeancier_etranger: !!ctx.schedule && !ctx.schedule.ours,
    remise_percent: active?.percent_off ?? null,
    archive: ctx.box.archived_at ? 'archivee' : ctx.box.archive_scheduled_at ? 'programmee' : null,
    historique: ctx.historique.map((l) => ({
      rang: l.rang, mode: l.mode, effective_at: l.effective_at, created_at: l.created_at,
      auteur: noms[l.created_by] ?? null, applique: !!l.applied_at, gerant_prevenu: !!l.notified_at,
      canceled_at: l.canceled_at, annule_par: l.canceled_by ? noms[l.canceled_by] ?? null : null,
      annulation_prevenue: !!l.canceled_notified_at,
      adherents: parArret[l.id] ?? null,
    })),
  };
}

/** Refus communs : box, offre, abonnement vivant. */
function refusDeBase(ctx: Contexte | null): StopResult | null {
  if (!ctx) return refuse('BOX_INTROUVABLE', null, 404);
  if (ctx.box.archived_at) return refuse('BOX_ARCHIVEE');
  if (ctx.box.archive_scheduled_at) return refuse('BOX_ARCHIVAGE_PROGRAMME');
  if (ctx.offerte) return refuse('BOX_OFFERTE');
  return null;
}

async function rpc<T>(supabase: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

/** Arrête l'abonnement AthleX d'une box. */
export async function arreterAbonnement(deps: Deps, boxId: string, mode: StopMode, auteur: string, prevenir: boolean): Promise<StopResult> {
  const { supabase, stripe } = deps;
  const ctx = await lireContexte(deps, boxId);
  const base = refusDeBase(ctx);
  if (base) return base;
  const c = ctx!;
  // Second clic sur le même arrêt, déjà fait : seuls les adhérents restants sont repris (aucun e-mail).
  const dernier = dernierArretEnVigueur(c);
  if (dernier && dernier.mode === mode) {
    const adherents = await arreterAdherents(supabase, c.box, dernier.id, auteur);
    console.info('box-stop', JSON.stringify({ box_id: boxId, auteur, mode, arret: dernier.id, reprise_adherents: adherents }));
    return { ok: true, mode, effective_at: dernier.effective_at, email: 'non_demande', adherents };
  }
  const sub = c.sub;
  if (!sub) return refuse('SANS_ABONNEMENT');

  const fin = periodEnd(sub);
  if (mode === 'period_end') {
    if (SUB_IMPAYE.includes(sub.status)) return refuse('IMPAYE_IMMEDIAT');
    if (enVoieDArret(sub)) return refuse('DEJA_PROGRAMME', iso(sub.cancel_at) ?? fin);
    if (c.schedule && !c.schedule.ours) return refuse('ECHEANCIER_ETRANGER');
    // Le gérant a rouvert l'abonnement après NOTRE arrêt : la ligne est close
    // au journal (sans e-mail) avant d'en poser une nouvelle.
    const ancien = notreArret(c);
    if (ancien) await rpc(supabase, 'annuler_arret_abonnement_box', { p_box_id: boxId, p_stripe_subscription_id: sub.id, p_auteur: auteur });
  }

  // 2. Réservation au journal.
  const effet = mode === 'now' ? new Date().toISOString() : fin;
  if (!effet) throw new Error('période de l’abonnement illisible');
  const arret = await rpc<ArretLigne>(supabase, 'poser_arret_abonnement_box', {
    p_box_id: boxId, p_stripe_subscription_id: sub.id, p_mode: mode, p_effective_at: effet, p_auteur: auteur,
  });

  // 3. Stripe. Fin de période : notre descente est abandonnée (Stripe refuse
  // de régler l'annulation d'un abonnement piloté par un échéancier).
  try {
    if (mode === 'period_end') {
      if (c.schedule?.ours) await releaseOurSchedule(stripe, c.schedule.id, `arret-${arret.id}`);
      await stripe.subscriptions.update(sub.id, { cancel_at_period_end: true }, { idempotencyKey: stopKey(arret.id, mode) });
    } else {
      await stripe.subscriptions.cancel(sub.id, { prorate: false, invoice_now: false }, { idempotencyKey: stopKey(arret.id, mode) });
    }
  } catch (err) {
    journal('stripe', { box_id: boxId, auteur, mode, arret: arret.id, code: (err as { code?: string })?.code ?? null });
    throw err;
  }

  // 4. Confirmation.
  const confirme = await rpc<ArretLigne>(supabase, 'confirmer_arret_abonnement_box', { p_arret_id: arret.id });
  // Adhérents : à la confirmation de l'arrêt de la box, chacun à part.
  const adherents = await arreterAdherents(supabase, c.box, arret.id, auteur);
  console.info('box-stop', JSON.stringify({ box_id: boxId, auteur, mode, arret: arret.id, adherents }));

  // Arrêt immédiat : la remise est close au journal (rien à retirer chez Stripe, l'abonnement est mort).
  if (mode === 'now') {
    const r = await retirerRemise(deps, boxId, auteur);
    if (!r.ok && r.code !== 'REMISE_ABSENTE') journal('remise', { box_id: boxId, code: r.code });
  }

  const email = prevenir
    ? await prevenirGerant(deps, c, arret.id, 'arret', mode === 'now'
      ? stopNowEmail({ boxName: c.box.name, firstName: '' })
      : stopPeriodEndEmail({ boxName: c.box.name, firstName: '', date: confirme.effective_at }))
    : 'non_demande';
  return { ok: true, mode, effective_at: confirme.effective_at, email, adherents };
}

/** Annule l'arrêt programmé par AthleX (fin de période) ; l'abonnement continue. */
export async function annulerArret(deps: Deps, boxId: string, auteur: string, prevenir: boolean): Promise<StopResult> {
  const { supabase, stripe } = deps;
  const ctx = await lireContexte(deps, boxId);
  const base = refusDeBase(ctx);
  if (base) return base;
  const c = ctx!;
  if (!c.sub) return c.programme ? refuse('DEJA_ARRETE') : refuse('AUCUN_ARRET');
  const nous = notreArret(c);
  if (!nous) return refuse('AUCUN_ARRET');

  // Stripe d'abord ; déjà rouvert (le gérant, ou un appel précédent) : rien à y faire.
  if (enVoieDArret(c.sub)) {
    try {
      await stripe.subscriptions.update(c.sub.id, { cancel_at_period_end: false }, { idempotencyKey: stopKey(nous.id, 'annulation') });
    } catch (err) {
      journal('stripe', { box_id: boxId, auteur, mode: 'annulation', arret: nous.id, code: (err as { code?: string })?.code ?? null });
      throw err;
    }
  }
  const ligne = await rpc<ArretLigne | null>(supabase, 'annuler_arret_abonnement_box', {
    p_box_id: boxId, p_stripe_subscription_id: c.sub.id, p_auteur: auteur,
  });
  if (!ligne) return refuse('AUCUN_ARRET');
  // Adhérents arrêtés par CET arrêt : repris, chacun à part.
  const adherents = await reprendreAdherents({ supabase, stripe }, c.box, ligne.id, auteur);
  console.info('box-stop', JSON.stringify({ box_id: boxId, auteur, mode: 'annulation', arret: ligne.id, adherents }));

  const prochain = periodEnd(c.sub);
  const email = prevenir
    ? await prevenirGerant(deps, c, ligne.id, 'annulation', stopCanceledEmail({
      boxName: c.box.name, firstName: '', date: nous.effective_at, prochain,
      nonRepris: (adherents.non_repris ?? 0) + adherents.echecs,
      pageBox: c.box.slug ? `${SITE_URL}/box/${c.box.slug}` : null,
    }))
    : 'non_demande';
  return { ok: true, mode: 'annulation', effective_at: null, email, adherents };
}

/**
 * E-mail au gérant : réservé en base AVANT Resend. Réservation refusée (déjà
 * envoyé) : rien ne part. Le prénom est lu ici ; le texte reçu en est complété.
 */
async function prevenirGerant(
  { supabase }: Deps, c: Contexte, arretId: string, objet: 'arret' | 'annulation',
  contenu: { subject: string; bodyText: string; lien?: { texte: string; url: string } },
): Promise<'envoye' | 'non_parti'> {
  if (!c.box.owner_id) return 'non_parti';
  const { data: owner } = await supabase.from('profiles').select('email, full_name, username').eq('id', c.box.owner_id).maybeSingle();
  const o = owner as { email: string | null; full_name: string | null; username: string | null } | null;
  if (!o?.email) return 'non_parti';
  const reserve = await rpc<boolean>(supabase, 'reserver_notification_arret_box', { p_arret_id: arretId, p_objet: objet });
  if (!reserve) return 'non_parti';
  const ok = await sendMemberEmail({
    to: o.email,
    subject: contenu.subject,
    bodyText: contenu.bodyText.replace(/^Bonjour,/, bonjour(memberFirstName(o))),
    boxName: c.box.name,
    replyTo: ATHLEX_CONTACT_EMAIL,
    tag: 'box-stop',
    footer: 'Message envoyé par AthleX.',
    ...(contenu.lien ? { lien: contenu.lien } : {}),
  });
  return ok ? 'envoye' : 'non_parti';
}

// ── Textes des e-mails (à valider par Nab avant le merge) ───────────────────

export function stopPeriodEndEmail(o: { boxName: string; firstName: string; date: string }) {
  const d = fullDate(o.date);
  return {
    subject: `L’abonnement AthleX de ${o.boxName} s’arrêtera le ${d}`,
    bodyText: `${bonjour(o.firstName)} l’abonnement AthleX de ${o.boxName} prendra fin le ${d}. Jusqu’à cette date, rien ne change. Aucun paiement ne sera fait ensuite.\n\n${apresArret('fin_de_periode')}\n\n${ADHERENTS_ARRETES}\n\n${QUESTION}\n\nL’équipe AthleX`,
  };
}

export function stopNowEmail(o: { boxName: string; firstName: string }) {
  return {
    subject: `L’abonnement AthleX de ${o.boxName} est arrêté`,
    bodyText: `${bonjour(o.firstName)} l’abonnement AthleX de ${o.boxName} a été arrêté aujourd’hui. Aucun paiement ne sera plus fait.\n\n${apresArret('immediat')}\n\n${ADHERENTS_ARRETES}\n\n${QUESTION}\n\nL’équipe AthleX`,
  };
}

/**
 * `nonRepris` : abonnements d'adhérents non repris (doute) ou en échec ; 0 : la
 * phrase ne paraît pas. `pageBox` : adresse de la page publique de la box ; la
 * phrase la porte en lien (« la page de ta box »), sinon texte seul.
 */
export function stopCanceledEmail(o: { boxName: string; firstName: string; date: string; prochain: string | null; nonRepris?: number; pageBox?: string | null }) {
  const n = o.nonRepris ?? 0;
  return {
    ...(n > 0 && o.pageBox ? { lien: { texte: PAGE_DE_TA_BOX, url: o.pageBox } } : {}),
    subject: `L’abonnement AthleX de ${o.boxName} continue`,
    bodyText: `${bonjour(o.firstName)} l’arrêt de l’abonnement AthleX de ${o.boxName} prévu le ${fullDate(o.date)} est annulé. Ton abonnement continue normalement${o.prochain ? `, prochain paiement le ${fullDate(o.prochain)}` : ''}.\n\n${ADHERENTS_REPRIS}${n > 0 ? ` ${adherentsNonRepris(n)}` : ''}\n\n${QUESTION}\n\nL’équipe AthleX`,
  };
}

/**
 * La réponse à ces e-mails va à `ATHLEX_CONTACT_EMAIL` (reply_to), l'adresse
 * de contact des mentions légales ; l'expéditeur est `MAIL_FROM` (noreply).
 */
const QUESTION = 'Une question ? Réponds à cet e-mail.';

/**
 * Ce que vit le gérant après l'arrêt — constat de #501 : son Manager et
 * l'espace gérant de l'app (rôle gérant) se verrouillent ; rien n'est
 * supprimé, le plan de la box est gardé.
 */
export function apresArret(quand: 'fin_de_periode' | 'immediat'): string {
  const acces = quand === 'immediat'
    ? 'L’accès au Manager et à l’espace gérant de l’app est fermé jusqu’à une nouvelle souscription.'
    : 'Après cette date, l’accès au Manager et à l’espace gérant de l’app sera fermé jusqu’à une nouvelle souscription.';
  return `${acces} Rien n’est supprimé : les données de ta box restent en place.`;
}

/**
 * Ce que vivent les adhérents — règle de Nab (04/12/2026) et constat du code :
 * à la fin de son abonnement, l'adhésion passe « inactive » (webhook du compte
 * connecté), et la réservation (`book_appointment_slot`) comme les WOD de la
 * box (`get_user_box_ids`) exigent une adhésion active ; le compte et l'app
 * restent. Les adhérents au comptoir ne sont pas touchés.
 */
export const ADHERENTS_ARRETES = 'Les abonnements en ligne de tes adhérents s’arrêtent aussi : chacun à la fin de sa période en cours, sans remboursement, et tout de suite pour ceux qui sont en impayé. À la fin de son abonnement, un adhérent garde son compte et l’app, mais n’a plus accès aux réservations ni aux WOD de ta box. Les adhérents qui paient au comptoir ne sont pas concernés. AthleX ne prévient pas tes adhérents : c’est à toi de le faire.';

/** Annulation : des abonnements n'ont pas été repris (résiliés ensuite, doute, ou échec). Aucun nom. */
export const PAGE_DE_TA_BOX = 'la page de ta box';

/**
 * Annulation : N abonnements non repris ou en échec, sans nom. Ce que vit
 * l'adhérent (constat #501) : en fin de période, un second abonnement est
 * refusé et rien ne rouvre le sien ; après la fin, il souscrit de nouveau,
 * seul et sans double paiement, depuis la page publique de la box.
 */
export function adherentsNonRepris(n: number): string {
  return n <= 1
    ? `1 abonnement d’adhérent n’a pas pu être repris automatiquement. Cet adhérent garde son accès jusqu’à la fin de sa période en cours ; ensuite, il pourra se réabonner depuis ${PAGE_DE_TA_BOX}.`
    : `${n} abonnements d’adhérents n’ont pas pu être repris automatiquement. Ces adhérents gardent leur accès jusqu’à la fin de leur période en cours ; ensuite, ils pourront se réabonner depuis ${PAGE_DE_TA_BOX}.`;
}

export const ADHERENTS_REPRIS = 'Les abonnements en ligne de tes adhérents qui avaient été arrêtés avec celui de ta box reprennent aussi. Leur engagement et les changements de formule qui étaient programmés ne sont pas rétablis. Les arrêts demandés par un adhérent ou par toi ne sont pas concernés.';
