/**
 * Arrêt par l'adhérent lui-même de ses abonnements de salle en ligne, quand il
 * quitte sa box ou supprime son compte (nbstyle69/athlex-app#673, PR 3).
 *
 * Règle (Nab) : fin de la période payée, sans remboursement ni prorata ;
 * l'adhésion n'est jamais effacée ici (le webhook la passe en `inactive` à la
 * fin réelle de l'abonnement). Le changement de formule programmé est annulé.
 *
 * Journal `box_member_subscription_actions` (migration 20270175, en prod) :
 *   1. la ligne « adherent » est RÉSERVÉE avant tout appel Stripe (unicité :
 *      un seul arrêt « adherent » par abonnement) ;
 *   2. `applied_at` se pose une fois, après l'arrêt relu chez Stripe — la BASE
 *      dépose alors la notification « member_left » au gérant : ce module
 *      n'écrit jamais `box_manager_notifications` ;
 *   3. `email_claimed_at` réserve l'e-mail avant l'envoi, `notified_at` dit
 *      qu'il est parti. Aucun double appel, aucun double envoi.
 * Rien n'écrit `box_members` ni ne supprime quoi que ce soit.
 *
 * Logique pure : les accès (base, Stripe, e-mail, journal) sont fournis par la
 * route, et remplacés dans les tests par des faux qui appliquent les mêmes
 * règles (unicité, écritures conditionnelles).
 */

export type Raison = 'leave_box' | 'delete_account';

export interface Adhesion {
  id: string;
  box_id: string;
  member_id: string;
  stripe_subscription_id: string | null;
  stripe_schedule_id: string | null;
}

export interface LigneJournal {
  id: string;
  applied_at: string | null;
  email_claimed_at: string | null;
  notified_at: string | null;
}

export interface BoxPaiement {
  name: string | null;
  stripe_account_id: string | null;
  contact_email: string | null;
}

export interface Profil {
  email: string | null;
  username: string | null;
  full_name: string | null;
}

/** Ce qu'on lit d'un abonnement Stripe (compte connecté de la box). */
export interface AbonnementStripe {
  id: string;
  status: string;
  cancel_at_period_end: boolean;
  cancel_at: number | null;
  current_period_end: number | null;
  schedule: string | null;
}

export interface Echeancier {
  status: string;
  metadata: Record<string, string> | null;
}

/** Accès à la base, par la clé serveur. Seule la table du journal est écrite. */
export interface Depot {
  /** Adhésions de CET utilisateur (toujours filtrées sur member_id) ; une box donnée, ou toutes. */
  adhesions(userId: string, boxId?: string): Promise<Adhesion[]>;
  boxPaiement(boxId: string): Promise<BoxPaiement | null>;
  profil(userId: string): Promise<Profil | null>;
  /** Insère la ligne « adherent » ; `conflit` si l'unicité refuse (23505). Toute autre erreur lève. */
  reserver(a: Adhesion, appliedAt: string | null): Promise<{ ligne: LigneJournal } | { conflit: true }>;
  /** La ligne « adherent » de cet abonnement. */
  ligneAdherent(subscriptionId: string): Promise<LigneJournal | null>;
  /** `applied_at` si encore vide ; vrai si CETTE écriture l'a posé. */
  marquerFait(ligneId: string): Promise<boolean>;
  /** `email_claimed_at` si encore vide et l'arrêt fait ; vrai si CETTE écriture l'a posé. */
  reserverEmail(ligneId: string): Promise<boolean>;
  marquerEnvoye(ligneId: string): Promise<void>;
}

/** Accès Stripe, sur le compte connecté de la box. */
export interface StripeAdherent {
  lire(stripeAccount: string, subscriptionId: string): Promise<AbonnementStripe>;
  echeancier(stripeAccount: string, scheduleId: string): Promise<Echeancier>;
  relacher(stripeAccount: string, scheduleId: string): Promise<void>;
  /** Fin de période, marque `athlex_arret = adherent`, clé d'idempotence fournie ; n'écrit pas box_members. */
  arreter(stripeAccount: string, subscriptionId: string, idempotencyKey: string): Promise<void>;
}

export interface Envoi {
  to: string;
  subject: string;
  bodyText: string;
  boxName: string;
  replyTo: string | null;
}

export interface Acces {
  depot: Depot;
  stripe: StripeAdherent;
  /** Envoi Resend ; faux sans lever si l'envoi échoue. */
  envoyerEmail(e: Envoi): Promise<boolean>;
  /** Codes et identifiants internes seulement (aucun e-mail, pseudo, nom de box, montant, identifiant Stripe). */
  journaliser(etape: string, err?: unknown): void;
  maintenant(): string;
}

export type Statut = 'arrete' | 'deja_arrete' | 'rien_a_faire';
export type EtatEmail = 'envoye' | 'deja_envoye' | 'echec' | null;

export type ResultatBox =
  | { box_id: string; statut: Statut; fin: string | null; email: EtatEmail }
  | { box_id: string; code: 'STOP_FAILED' };

/** Abonnement terminé : rien à arrêter. */
export const TERMINES = ['canceled', 'incomplete_expired'];
/** Échéancier déjà fini : rien à relâcher. */
const ECHEANCIER_FINI = ['released', 'canceled', 'completed'];
/** Marque des échéanciers de changement de formule d'un membre (lib/membership/planChange.ts). */
export const MARQUE_ECHEANCIER = 'athlex_plan_change';

/** Clé d'idempotence dérivée de l'état : même abonnement, même période → même clé. */
export const cleArret = (subscriptionId: string, periodEnd: number | null) =>
  `adherent-stop:${subscriptionId}:${periodEnd ?? 'aucune'}`;

const iso = (epoch: number | null | undefined) => (epoch ? new Date(epoch * 1000).toISOString() : null);

/** Déjà en voie d'arrêt chez Stripe : fin de période, ou date d'arrêt posée. */
export const enFinDePeriode = (s: AbonnementStripe) => !!s.cancel_at_period_end || s.cancel_at != null;

/**
 * Date de fin exacte : date d'arrêt posée, sinon fin de la période en cours.
 * Pendant un essai, Stripe fait finir la période à la fin de l'essai
 * (`current_period_end` = `trial_end`) : c'est la même date.
 */
export function dateDeFin(s: AbonnementStripe): string | null {
  if (s.cancel_at != null) return iso(s.cancel_at);
  return iso(s.current_period_end);
}

class EchecArret extends Error {}

/**
 * Arrête les abonnements visés. Une adhésion en échec n'empêche pas les
 * suivantes (suppression de compte) ; rien d'autre n'est tenté pour elle.
 */
export async function arreterAbonnements(
  acces: Acces,
  o: { userId: string; raison: Raison; boxId?: string },
  textes: (t: { raison: Raison; boxName: string; fin: string | null; profil: Profil | null }) => { subject: string; bodyText: string },
): Promise<{ trouvees: number; resultats: ResultatBox[] }> {
  const adhesions = (await acces.depot.adhesions(o.userId, o.raison === 'leave_box' ? o.boxId : undefined))
    // Défense en profondeur : jamais l'adhésion d'un autre.
    .filter((a) => a.member_id === o.userId && (o.raison !== 'leave_box' || a.box_id === o.boxId));
  const resultats: ResultatBox[] = [];
  for (const a of adhesions) {
    try {
      resultats.push(await arreterUne(acces, a, o.raison, textes));
    } catch (e) {
      acces.journaliser(e instanceof EchecArret ? e.message : 'adherent-stop:erreur_interne', e instanceof EchecArret ? undefined : e);
      resultats.push({ box_id: a.box_id, code: 'STOP_FAILED' });
    }
  }
  return { trouvees: adhesions.length, resultats };
}

async function arreterUne(
  acces: Acces,
  a: Adhesion,
  raison: Raison,
  textes: Parameters<typeof arreterAbonnements>[2],
): Promise<ResultatBox> {
  const rien = { box_id: a.box_id, statut: 'rien_a_faire' as const, fin: null, email: null };
  if (!a.stripe_subscription_id) return rien; // comptoir, ou sans abonnement

  const box = await acces.depot.boxPaiement(a.box_id);
  if (!box?.stripe_account_id) throw new EchecArret('adherent-stop:compte_connecte_absent');
  const compte = box.stripe_account_id;
  const subId = a.stripe_subscription_id;

  // 1. L'état réel, avant toute action.
  const sub = await etape(acces, 'lecture', () => acces.stripe.lire(compte, subId));
  if (TERMINES.includes(sub.status)) return rien;
  const cle = cleArret(subId, sub.current_period_end);

  // 2. Réservation (déjà en fin de période : la ligne naît faite, aucun appel Stripe).
  const deja = enFinDePeriode(sub);
  let ligne: LigneJournal;
  let fin = dateDeFin(sub);
  let statut: Statut = deja ? 'deja_arrete' : 'arrete';
  const r = await etape(acces, 'reservation', () => acces.depot.reserver(a, deja ? acces.maintenant() : null));
  if ('conflit' in r) {
    const existante = await etape(acces, 'relecture_journal', () => acces.depot.ligneAdherent(subId));
    if (!existante) throw new EchecArret('adherent-stop:conflit_sans_ligne');
    ligne = existante;
    if (ligne.applied_at) statut = 'deja_arrete';
  } else {
    ligne = r.ligne;
  }

  // 3. Arrêt (même clé si l'on reprend une réservation restée sans arrêt).
  if (!ligne.applied_at) {
    if (!deja) {
      await relacherEcheancier(acces, compte, sub, a);
      await etape(acces, 'arret', () => acces.stripe.arreter(compte, subId, cle));
      const relu = await etape(acces, 'relecture', () => acces.stripe.lire(compte, subId));
      if (!enFinDePeriode(relu)) throw new EchecArret('adherent-stop:arret_non_constate');
      fin = dateDeFin(relu);
    }
    await etape(acces, 'marque_fait', () => acces.depot.marquerFait(ligne.id));
  }

  // 4. E-mail, réservé avant l'envoi.
  const email = await envoyerConfirmation(acces, a, ligne, raison, box, fin, textes);
  return { box_id: a.box_id, statut, fin, email };
}

/** Relâche NOTRE échéancier de changement de formule ; un échéancier étranger : refus (doute = rien). */
async function relacherEcheancier(acces: Acces, compte: string, sub: AbonnementStripe, a: Adhesion) {
  if (!sub.schedule) return;
  const sch = await etape(acces, 'lecture_echeancier', () => acces.stripe.echeancier(compte, sub.schedule as string));
  if (ECHEANCIER_FINI.includes(sch.status)) return;
  const notre = sub.schedule === a.stripe_schedule_id
    || (sch.metadata?.[MARQUE_ECHEANCIER] === '1' && sch.metadata?.member_id === a.member_id);
  if (!notre) throw new EchecArret('adherent-stop:echeancier_etranger');
  await etape(acces, 'relache_echeancier', () => acces.stripe.relacher(compte, sub.schedule as string));
}

async function envoyerConfirmation(
  acces: Acces, a: Adhesion, ligne: LigneJournal, raison: Raison, box: BoxPaiement, fin: string | null,
  textes: Parameters<typeof arreterAbonnements>[2],
): Promise<EtatEmail> {
  if (ligne.notified_at) return 'deja_envoye';
  const profil = await acces.depot.profil(a.member_id);
  if (!profil?.email) {
    acces.journaliser('adherent-stop:email_absent');
    return 'echec';
  }
  // Réservation : une autre requête l'a prise (ou un envoi précédent a échoué) → on n'envoie pas.
  if (!(await acces.depot.reserverEmail(ligne.id))) return 'deja_envoye';
  const boxName = box.name ?? 'ta box';
  const { subject, bodyText } = textes({ raison, boxName, fin, profil });
  const parti = await acces.envoyerEmail({ to: profil.email, subject, bodyText, boxName, replyTo: box.contact_email });
  if (!parti) {
    acces.journaliser('adherent-stop:email_echec');
    return 'echec';
  }
  await acces.depot.marquerEnvoye(ligne.id);
  return 'envoye';
}

/** Une étape qui échoue devient un échec nommé (code seul au journal). */
async function etape<T>(acces: Acces, nom: string, f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    acces.journaliser(`adherent-stop:${nom}`, e);
    throw new EchecArret(`adherent-stop:${nom}_en_echec`);
  }
}
