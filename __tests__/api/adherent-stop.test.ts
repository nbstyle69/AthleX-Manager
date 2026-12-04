// Arrêt par l'adhérent de ses abonnements en ligne (nbstyle69/athlex-app#673, PR 3) :
// logique de lib/members/adherentStop.ts, avec des faux qui appliquent les règles de
// la base (unicité de l'arrêt « adherent », écritures conditionnelles) et de Stripe
// (clé d'idempotence, refus de modifier un abonnement piloté par un échéancier).

import {
  type Acces, type Adhesion, type Depot, type LigneJournal, type ResultatBox, type StripeAdherent,
  arreterAbonnements, cleArret,
} from '@/lib/members/adherentStop';
import { textesArretAdherent } from '@/lib/members/adherentStopEmail';

const U = 'user-1';
const AUTRE = 'user-2';
const FIN = 1798790400; // 2027-01-01T08:00:00Z
const FIN_ESSAI = 1796112000; // 2026-12-01T08:00:00Z
const tick = () => new Promise((r) => setImmediate(r));

type Sub = {
  account: string; status: string; cancel_at_period_end: boolean; cancel_at: number | null;
  current_period_end: number | null; trial_end: number | null; schedule: string | null;
};

function monde() {
  const adhesions: Adhesion[] = [];
  const boxes: Record<string, { name: string; stripe_account_id: string | null; contact_email: string | null }> = {};
  const journal: Array<LigneJournal & { box_id: string; box_member_id: string; member_id: string; actor_id: string; stripe_subscription_id: string; motif: string; action: string; mode: string; refund_cents: number }> = [];
  const subs: Record<string, Sub> = {};
  const schedules: Record<string, { status: string; metadata: Record<string, string> | null }> = {};
  const appels = { lire: 0, arreter: [] as Array<{ sub: string; cle: string }>, relacher: [] as string[], ordre: [] as string[] };
  const clesVues = new Set<string>();
  let arretsEffectifs = 0;
  const emails: Array<{ to: string; subject: string; bodyText: string }> = [];
  const logs: string[] = [];
  const pannes: { lire?: boolean; lireApresArret?: boolean; arreter?: boolean; email?: boolean; reserver?: boolean; adhesions?: boolean } = {};
  let n = 0;

  const depot: Depot = {
    async adhesions(userId, boxId) {
      await tick();
      if (pannes.adhesions) throw new Error('db');
      // Fidèle à la requête réelle : filtrée sur member_id (et box_id).
      return adhesions.filter((a) => a.member_id === userId && (!boxId || a.box_id === boxId));
    },
    async boxPaiement(boxId) { await tick(); return boxes[boxId] ?? null; },
    async profil(userId) {
      await tick();
      return userId === U ? { email: 'camille@exemple.fr', username: 'cam', full_name: 'Camille Dupont' } : null;
    },
    async reserver(a, appliedAt) {
      await tick();
      if (pannes.reserver) throw new Error('db');
      if (journal.some((l) => l.stripe_subscription_id === a.stripe_subscription_id && l.motif === 'adherent')) return { conflit: true };
      const l = {
        id: `l${++n}`, applied_at: appliedAt, email_claimed_at: null, notified_at: null,
        box_id: a.box_id, box_member_id: a.id, member_id: a.member_id, actor_id: a.member_id,
        stripe_subscription_id: a.stripe_subscription_id as string, motif: 'adherent', action: 'stop', mode: 'period_end', refund_cents: 0,
      };
      journal.push(l);
      return { ligne: { ...l } };
    },
    async ligneAdherent(subId) {
      await tick();
      const l = journal.find((x) => x.stripe_subscription_id === subId && x.motif === 'adherent');
      return l ? { id: l.id, applied_at: l.applied_at, email_claimed_at: l.email_claimed_at, notified_at: l.notified_at } : null;
    },
    async marquerFait(id) {
      await tick();
      const l = journal.find((x) => x.id === id)!;
      if (l.applied_at) return false;
      l.applied_at = 'fait';
      return true;
    },
    async reserverEmail(id) {
      await tick();
      const l = journal.find((x) => x.id === id)!;
      if (l.email_claimed_at || !l.applied_at) return false;
      l.email_claimed_at = 'reserve';
      return true;
    },
    async marquerEnvoye(id) { await tick(); journal.find((x) => x.id === id)!.notified_at = 'envoye'; },
  };

  const stripe: StripeAdherent = {
    async lire(account, subId) {
      await tick();
      appels.lire++;
      appels.ordre.push('lire');
      const s = subs[subId];
      if (pannes.lire || (pannes.lireApresArret && appels.arreter.length > 0)) throw Object.assign(new Error(`No such subscription: '${subId}'`), { type: 'StripeInvalidRequestError' });
      if (!s || s.account !== account) throw new Error('No such subscription');
      return { id: subId, status: s.status, cancel_at_period_end: s.cancel_at_period_end, cancel_at: s.cancel_at,
        current_period_end: s.current_period_end, trial_end: s.trial_end, schedule: s.schedule };
    },
    async echeancier(account, id) { await tick(); return schedules[id]; },
    async relacher(account, id) {
      await tick();
      appels.relacher.push(id);
      appels.ordre.push('relacher');
      schedules[id].status = 'released';
      for (const s of Object.values(subs)) if (s.schedule === id) s.schedule = null;
    },
    async arreter(account, subId, cle) {
      await tick();
      appels.arreter.push({ sub: subId, cle });
      appels.ordre.push('arreter');
      if (pannes.arreter) throw Object.assign(new Error('Stripe en panne'), { type: 'StripeAPIError' });
      const s = subs[subId];
      if (s.schedule) throw Object.assign(new Error('subscription schedule attached'), { type: 'StripeInvalidRequestError' });
      if (clesVues.has(cle)) return; // même clé : Stripe rend le résultat sans rien refaire
      clesVues.add(cle);
      arretsEffectifs++;
      s.cancel_at_period_end = true;
    },
  };

  const acces: Acces = {
    depot, stripe,
    async envoyerEmail(e) { await tick(); if (pannes.email) return false; emails.push(e); return true; },
    journaliser(etape, err) { logs.push(`${etape} ${err instanceof Error ? err.message : ''}`); },
    maintenant: () => 'maintenant',
  };

  const ajouter = (box: string, o: Partial<Sub> & { sub?: string | null; membre?: string; schedule_db?: string | null } = {}) => {
    const sub = o.sub === undefined ? `sub_${box}` : o.sub;
    boxes[box] ??= { name: `Box ${box}`, stripe_account_id: `acct_${box}`, contact_email: `contact@${box}.fr` };
    adhesions.push({ id: `bm-${box}-${o.membre ?? U}`, box_id: box, member_id: o.membre ?? U, stripe_subscription_id: sub, stripe_schedule_id: o.schedule_db ?? null });
    if (sub) {
      subs[sub] = { account: `acct_${box}`, status: o.status ?? 'active', cancel_at_period_end: o.cancel_at_period_end ?? false,
        cancel_at: o.cancel_at ?? null, current_period_end: o.current_period_end === undefined ? FIN : o.current_period_end,
        trial_end: o.trial_end ?? null, schedule: o.schedule ?? null };
    }
  };

  return {
    acces, adhesions, boxes, journal, subs, schedules, appels, emails, logs, pannes, ajouter,
    get arretsEffectifs() { return arretsEffectifs; },
    lancer: (o: { raison?: 'leave_box' | 'delete_account'; boxId?: string; userId?: string } = {}) =>
      arreterAbonnements(acces, { userId: o.userId ?? U, raison: o.raison ?? 'leave_box', boxId: o.boxId ?? (o.raison === 'delete_account' ? undefined : 'b1') }, textesArretAdherent),
  };
}

const ok = (r: ResultatBox[], i = 0) => r[i] as Extract<ResultatBox, { statut: string }>;

describe('rien à faire : comptoir, abonnement terminé', () => {
  it('adhésion au comptoir (sans abonnement) : ok, aucun appel Stripe, aucun journal', async () => {
    const m = monde();
    m.ajouter('b1', { sub: null });
    const { resultats } = await m.lancer();
    expect(resultats).toEqual([{ box_id: 'b1', statut: 'rien_a_faire', fin: null, email: null }]);
    expect(m.appels.lire).toBe(0);
    expect(m.journal).toEqual([]);
    expect(m.emails).toEqual([]);
  });

  it.each(['canceled', 'incomplete_expired'])('abonnement %s : ok, lu chez Stripe, aucun journal ni arrêt', async (status) => {
    const m = monde();
    m.ajouter('b1', { status });
    const { resultats } = await m.lancer();
    expect(ok(resultats).statut).toBe('rien_a_faire');
    expect(m.appels.lire).toBe(1);
    expect(m.appels.arreter).toEqual([]);
    expect(m.journal).toEqual([]);
  });
});

describe('arrêt en fin de période', () => {
  it('abonnement actif : réservé, arrêté (clé dérivée de l’état), relu, fait, e-mail envoyé puis marqué', async () => {
    const m = monde();
    m.ajouter('b1');
    const { resultats } = await m.lancer();
    expect(resultats).toEqual([{ box_id: 'b1', statut: 'arrete', fin: '2027-01-01T08:00:00.000Z', email: 'envoye' }]);
    expect(m.appels.arreter).toEqual([{ sub: 'sub_b1', cle: `adherent-stop:sub_b1:${FIN}` }]);
    expect(cleArret('sub_b1', FIN)).toBe(`adherent-stop:sub_b1:${FIN}`);
    expect(m.appels.ordre).toEqual(['lire', 'arreter', 'lire']);
    expect(m.subs.sub_b1.cancel_at_period_end).toBe(true);
    expect(m.journal).toHaveLength(1);
    expect(m.journal[0]).toMatchObject({
      box_member_id: 'bm-b1-user-1', member_id: U, actor_id: U, motif: 'adherent', action: 'stop', mode: 'period_end',
      refund_cents: 0, stripe_subscription_id: 'sub_b1', applied_at: 'fait', email_claimed_at: 'reserve', notified_at: 'envoye',
    });
    expect(m.emails).toHaveLength(1);
    expect(m.emails[0].to).toBe('camille@exemple.fr');
  });

  it('déjà en fin de période chez Stripe : la ligne naît faite, AUCUN appel d’arrêt, e-mail quand même', async () => {
    const m = monde();
    m.ajouter('b1', { cancel_at_period_end: true });
    const { resultats } = await m.lancer();
    expect(ok(resultats)).toMatchObject({ statut: 'deja_arrete', fin: '2027-01-01T08:00:00.000Z', email: 'envoye' });
    expect(m.appels.arreter).toEqual([]);
    expect(m.journal[0].applied_at).toBe('maintenant');
  });

  it('date d’arrêt posée (cancel_at) : déjà arrêté, fin = cette date, aucun appel d’arrêt', async () => {
    const m = monde();
    m.ajouter('b1', { cancel_at: FIN_ESSAI });
    const { resultats } = await m.lancer();
    expect(ok(resultats)).toMatchObject({ statut: 'deja_arrete', fin: '2026-12-01T08:00:00.000Z' });
    expect(m.appels.arreter).toEqual([]);
  });

  it.each(['past_due', 'unpaid'])('impayé (%s) : même règle, arrêt en fin de période', async (status) => {
    const m = monde();
    m.ajouter('b1', { status });
    const { resultats } = await m.lancer();
    expect(ok(resultats)).toMatchObject({ statut: 'arrete', fin: '2027-01-01T08:00:00.000Z' });
    expect(m.appels.arreter).toHaveLength(1);
  });

  it('essai : arrêt à la fin de l’essai, date de fin = fin de l’essai', async () => {
    const m = monde();
    m.ajouter('b1', { status: 'trialing', trial_end: FIN_ESSAI, current_period_end: FIN_ESSAI });
    const { resultats } = await m.lancer();
    expect(ok(resultats)).toMatchObject({ statut: 'arrete', fin: '2026-12-01T08:00:00.000Z' });
    expect(m.subs.sub_b1.cancel_at_period_end).toBe(true);
  });
});

describe('réservation et reprise', () => {
  it('conflit d’unicité, arrêt déjà fait : aucun appel d’arrêt, e-mail envoyé si personne ne l’a pris', async () => {
    const m = monde();
    m.ajouter('b1', { cancel_at_period_end: true });
    m.journal.push({ id: 'l0', applied_at: 'fait', email_claimed_at: null, notified_at: null, box_id: 'b1', box_member_id: 'bm-b1-user-1',
      member_id: U, actor_id: U, stripe_subscription_id: 'sub_b1', motif: 'adherent', action: 'stop', mode: 'period_end', refund_cents: 0 });
    const { resultats } = await m.lancer();
    expect(ok(resultats)).toMatchObject({ statut: 'deja_arrete', email: 'envoye' });
    expect(m.appels.arreter).toEqual([]);
    expect(m.journal).toHaveLength(1);
  });

  it('conflit d’unicité, réservation restée sans arrêt : reprise avec la MÊME clé, puis faite', async () => {
    const m = monde();
    m.ajouter('b1');
    m.journal.push({ id: 'l0', applied_at: null, email_claimed_at: null, notified_at: null, box_id: 'b1', box_member_id: 'bm-b1-user-1',
      member_id: U, actor_id: U, stripe_subscription_id: 'sub_b1', motif: 'adherent', action: 'stop', mode: 'period_end', refund_cents: 0 });
    const { resultats } = await m.lancer();
    expect(ok(resultats)).toMatchObject({ statut: 'arrete', email: 'envoye' });
    expect(m.appels.arreter).toEqual([{ sub: 'sub_b1', cle: `adherent-stop:sub_b1:${FIN}` }]);
    expect(m.journal).toHaveLength(1);
    expect(m.journal[0].applied_at).toBe('fait');
  });

  it('deux appels concurrents : un seul arrêt effectif chez Stripe, une seule ligne, un seul e-mail', async () => {
    const m = monde();
    m.ajouter('b1');
    const [a, b] = await Promise.all([m.lancer(), m.lancer()]);
    expect(m.arretsEffectifs).toBe(1);
    // Un second appel éventuel porte la même clé : Stripe le rend sans rien refaire.
    expect(new Set(m.appels.arreter.map((x) => x.cle)).size).toBe(1);
    expect(m.journal).toHaveLength(1);
    expect(m.emails).toHaveLength(1);
    const emails = [ok(a.resultats).email, ok(b.resultats).email].sort();
    expect(emails).toEqual(['deja_envoye', 'envoye']);
  });

  it('second appel après un arrêt complet : aucun appel d’arrêt, aucun e-mail', async () => {
    const m = monde();
    m.ajouter('b1');
    await m.lancer();
    const { resultats } = await m.lancer();
    expect(ok(resultats)).toMatchObject({ statut: 'deja_arrete', email: 'deja_envoye' });
    expect(m.appels.arreter).toHaveLength(1);
    expect(m.emails).toHaveLength(1);
  });
});

describe('changement de formule programmé', () => {
  it('notre échéancier est relâché AVANT l’arrêt (sinon Stripe refuse)', async () => {
    const m = monde();
    m.ajouter('b1', { schedule: 'sub_sched_1', schedule_db: 'sub_sched_1' });
    m.schedules.sub_sched_1 = { status: 'active', metadata: { athlex_plan_change: '1', member_id: U } };
    const { resultats } = await m.lancer();
    expect(ok(resultats).statut).toBe('arrete');
    expect(m.appels.ordre).toEqual(['lire', 'relacher', 'arreter', 'lire']);
    expect(m.schedules.sub_sched_1.status).toBe('released');
  });

  it('échéancier marqué à notre nom pour ce membre, sans colonne en base : relâché aussi', async () => {
    const m = monde();
    m.ajouter('b1', { schedule: 'sub_sched_1' });
    m.schedules.sub_sched_1 = { status: 'not_started', metadata: { athlex_plan_change: '1', member_id: U } };
    expect(ok((await m.lancer()).resultats).statut).toBe('arrete');
    expect(m.appels.relacher).toEqual(['sub_sched_1']);
  });

  it('échéancier étranger : refus propre (STOP_FAILED), ni relâché ni arrêté, journal non fait', async () => {
    const m = monde();
    m.ajouter('b1', { schedule: 'sub_sched_x' });
    m.schedules.sub_sched_x = { status: 'active', metadata: { athlex_plan_change: '1', member_id: AUTRE } };
    const { resultats } = await m.lancer();
    expect(resultats).toEqual([{ box_id: 'b1', code: 'STOP_FAILED' }]);
    expect(m.appels.relacher).toEqual([]);
    expect(m.appels.arreter).toEqual([]);
    expect(m.journal[0].applied_at).toBeNull();
  });
});

describe('échecs : 409, rien de faux en base', () => {
  it('lecture Stripe en échec : STOP_FAILED, aucune ligne au journal', async () => {
    const m = monde();
    m.ajouter('b1');
    m.pannes.lire = true;
    const { resultats } = await m.lancer();
    expect(resultats).toEqual([{ box_id: 'b1', code: 'STOP_FAILED' }]);
    expect(m.journal).toEqual([]);
  });

  it('arrêt Stripe en échec : STOP_FAILED, ligne réservée mais applied_at vide, aucun e-mail', async () => {
    const m = monde();
    m.ajouter('b1');
    m.pannes.arreter = true;
    const { resultats } = await m.lancer();
    expect(resultats).toEqual([{ box_id: 'b1', code: 'STOP_FAILED' }]);
    expect(m.journal[0].applied_at).toBeNull();
    expect(m.emails).toEqual([]);
  });

  it('relecture après l’arrêt en échec : STOP_FAILED, applied_at vide', async () => {
    const m = monde();
    m.ajouter('b1');
    m.pannes.lireApresArret = true;
    const { resultats } = await m.lancer();
    expect(resultats).toEqual([{ box_id: 'b1', code: 'STOP_FAILED' }]);
    expect(m.journal[0].applied_at).toBeNull();
  });

  it('arrêt non constaté à la relecture : STOP_FAILED, applied_at vide', async () => {
    const m = monde();
    m.ajouter('b1');
    const arreter = m.acces.stripe.arreter;
    m.acces.stripe.arreter = async () => { /* Stripe répond mais n'a rien posé */ };
    const { resultats } = await m.lancer();
    expect(resultats).toEqual([{ box_id: 'b1', code: 'STOP_FAILED' }]);
    expect(m.journal[0].applied_at).toBeNull();
    m.acces.stripe.arreter = arreter;
  });

  it('box sans compte connecté : STOP_FAILED, rien lu ni écrit', async () => {
    const m = monde();
    m.ajouter('b1');
    m.boxes.b1.stripe_account_id = null;
    const { resultats } = await m.lancer();
    expect(resultats).toEqual([{ box_id: 'b1', code: 'STOP_FAILED' }]);
    expect(m.appels.lire).toBe(0);
    expect(m.journal).toEqual([]);
  });

  it('échec Resend : l’arrêt reste fait, e-mail « echec », notified_at vide ; jamais renvoyé ensuite', async () => {
    const m = monde();
    m.ajouter('b1');
    m.pannes.email = true;
    const { resultats } = await m.lancer();
    expect(ok(resultats)).toMatchObject({ statut: 'arrete', email: 'echec' });
    expect(m.journal[0]).toMatchObject({ applied_at: 'fait', email_claimed_at: 'reserve', notified_at: null });
    m.pannes.email = false;
    const suite = await m.lancer();
    expect(ok(suite.resultats).email).toBe('deja_envoye');
    expect(m.emails).toEqual([]);
  });

  it('suppression du compte sur deux boxes dont une en échec : l’autre est arrêtée, l’échec est rendu', async () => {
    const m = monde();
    m.ajouter('b1');
    m.ajouter('b2');
    m.boxes.b1.stripe_account_id = null;
    const { resultats } = await m.lancer({ raison: 'delete_account' });
    expect(resultats).toEqual([
      { box_id: 'b1', code: 'STOP_FAILED' },
      { box_id: 'b2', statut: 'arrete', fin: '2027-01-01T08:00:00.000Z', email: 'envoye' },
    ]);
    expect(m.subs.sub_b2.cancel_at_period_end).toBe(true);
  });
});

describe('périmètre de l’appelant', () => {
  it('départ : seulement l’adhésion de l’appelant dans cette box, jamais celle d’un autre', async () => {
    const m = monde();
    m.ajouter('b1', { membre: AUTRE, sub: 'sub_autre' });
    const { trouvees, resultats } = await m.lancer();
    expect(trouvees).toBe(0);
    expect(resultats).toEqual([]);
    expect(m.subs.sub_autre.cancel_at_period_end).toBe(false);
  });

  it('défense en profondeur : une lecture qui rendrait l’adhésion d’un autre ou d’une autre box est écartée', async () => {
    const m = monde();
    m.ajouter('b1', { membre: AUTRE, sub: 'sub_autre' });
    m.ajouter('b2', { sub: 'sub_b2' });
    m.acces.depot.adhesions = async () => m.adhesions; // lecture fautive : tout, sans filtre
    const { resultats } = await m.lancer({ boxId: 'b1' });
    expect(resultats).toEqual([]);
    expect(m.appels.lire).toBe(0);
  });

  it('suppression du compte : toutes les adhésions de l’appelant, aucune d’un autre', async () => {
    const m = monde();
    m.ajouter('b1');
    m.ajouter('b2', { sub: null });
    m.ajouter('b3', { membre: AUTRE, sub: 'sub_autre' });
    const { resultats } = await m.lancer({ raison: 'delete_account' });
    expect(resultats.map((r) => r.box_id)).toEqual(['b1', 'b2']);
    expect(m.subs.sub_autre.cancel_at_period_end).toBe(false);
  });
});

describe('journaux et e-mails', () => {
  it('journaux : codes seuls, aucun e-mail, pseudo, nom de box ni montant (le message d’erreur brut passe par logStripeError, qui l’assainit)', async () => {
    const m = monde();
    m.ajouter('b1');
    m.pannes.arreter = true;
    await m.lancer();
    const codes = m.logs.map((l) => l.split(' ')[0]);
    expect(codes.every((c) => /^adherent-stop:[a-z_]+$/.test(c))).toBe(true);
    expect(codes.join(' ')).not.toMatch(/camille|cam\b|Box b1|@|sub_|acct_|€/i);
  });

  it('textes distincts pour un départ et une suppression de compte ; date exacte en heure de Paris ; aucun prélèvement après', () => {
    const profil = { email: 'x@y.fr', username: 'cam', full_name: 'Camille Dupont' };
    const fin = '2027-01-01T08:00:00.000Z';
    const depart = textesArretAdherent({ raison: 'leave_box', boxName: 'CrossFit Lyon', fin, profil });
    const suppression = textesArretAdherent({ raison: 'delete_account', boxName: 'CrossFit Lyon', fin, profil });
    expect(depart.subject).toBe('Ton abonnement à CrossFit Lyon prendra fin le vendredi 1 janvier 2027');
    expect(depart.bodyText).toBe(
      "Bonjour Camille, ton départ de CrossFit Lyon est bien enregistré : ton abonnement prendra fin le vendredi 1 janvier 2027. Tu gardes l'accès à ta box jusqu'à cette date incluse. Aucun prélèvement n'aura lieu après le vendredi 1 janvier 2027.\n\nPour toute question, réponds simplement à cet e-mail : il arrive directement à CrossFit Lyon.",
    );
    expect(suppression.bodyText).toBe(
      "Bonjour Camille, ta demande de suppression de compte est bien enregistrée : ton compte AthleX est supprimé tout de suite, et ton abonnement à CrossFit Lyon prendra fin le vendredi 1 janvier 2027. Aucun prélèvement n'aura lieu après le vendredi 1 janvier 2027.\n\nPour toute question sur ton abonnement, réponds à cet e-mail : il arrive directement à CrossFit Lyon.",
    );
    expect(suppression.bodyText).not.toMatch(/accès/);
  });

  it('e-mail d’un départ et d’une suppression : le bon texte part selon la raison', async () => {
    const m = monde();
    m.ajouter('b1');
    await m.lancer({ raison: 'delete_account' });
    expect(m.emails[0].bodyText).toMatch(/suppression de compte/);
    const d = monde();
    d.ajouter('b1');
    await d.lancer();
    expect(d.emails[0].bodyText).toMatch(/ton départ de Box b1/);
  });
});
