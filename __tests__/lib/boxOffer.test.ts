// Offrir une box / ne plus l'offrir (#482). Ce que ces tests tiennent : chaque
// refus, l'état Stripe qui fait foi, la remise retirée avant l'écriture, et
// UNE écriture conditionnée à l'état lu — jouée sur une fausse base qui
// applique vraiment les filtres, pour qu'une condition retirée se voie.

jest.mock('@/lib/boxDiscountServer', () => ({ retirerRemise: jest.fn() }));

import fs from 'fs';
import path from 'path';
import { changeBoxOffer, OFFER_MESSAGES, BOX_OFFERTE_SOUSCRIPTION } from '@/lib/boxOffer';
import { retirerRemise } from '@/lib/boxDiscountServer';
import { TRIAL_DAYS } from '@/lib/plans';

const mockRetirer = retirerRemise as jest.Mock;

type Row = Record<string, any>;
let db: { boxes: Row[]; box_subscriptions: Row[] };
let ecritures: { table: string; patch: Row; touchees: number }[];
let panne: Record<string, string>;
let avantEcriture: (() => void) | null;
let retrieve: jest.Mock;
let sessions: { list: jest.Mock; expire: jest.Mock; retrieve: jest.Mock };
let journal: jest.SpyInstance;

/** Fausse base : `eq`, `is`, `order`, `limit` et `update` sont réellement appliqués. */
function supabase(): any {
  return {
    from(table: 'boxes' | 'box_subscriptions') {
      const filtres: ((r: Row) => boolean)[] = [];
      let patch: Row | null = null;
      let tri = false;
      let max = Infinity;
      const run = () => {
        const cle = `${table}.${patch ? 'update' : 'select'}`;
        if (panne[cle]) return { data: null, error: { message: panne[cle] } };
        if (patch && avantEcriture) { const f = avantEcriture; avantEcriture = null; f(); }
        let lignes = db[table].filter((r) => filtres.every((f) => f(r)));
        if (tri) lignes = [...lignes].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
        lignes = lignes.slice(0, max);
        if (patch) { for (const l of lignes) Object.assign(l, patch); ecritures.push({ table, patch, touchees: lignes.length }); }
        return { data: lignes.map((l) => ({ ...l })), error: null };
      };
      const c: any = {
        select: () => c,
        update: (p: Row) => { patch = p; return c; },
        eq: (k: string, v: unknown) => { filtres.push((r) => r[k] === v); return c; },
        is: (k: string, v: null) => { filtres.push((r) => r[k] === v); return c; },
        order: () => { tri = true; return c; },
        limit: (n: number) => { max = n; return c; },
        maybeSingle: async () => { const r = run(); return { data: r.data?.[0] ?? null, error: r.error }; },
        then: (ok: any, ko: any) => Promise.resolve(run()).then(ok, ko),
      };
      return c;
    },
  };
}

const NOW = new Date('2026-12-03T10:00:00.000Z');
const deps = () => ({ supabase: supabase(), stripe: { subscriptions: { retrieve }, checkout: { sessions } } as any });
const offrir = (id = 'box-1') => changeBoxOffer(deps(), id, 'offrir', 'admin-1', NOW);
const nePlusOffrir = (id = 'box-1') => changeBoxOffer(deps(), id, 'ne_plus_offrir', 'admin-1', NOW);
const ligne = (id = 'box-1') => db.box_subscriptions.find((l) => l.box_id === id)!;

function base(abonnement: Row = {}, box: Row = {}) {
  db = {
    boxes: [{ id: 'box-1', owner_id: 'owner-1', created_at: '2026-01-01', archived_at: null, archive_scheduled_at: null, ...box }],
    box_subscriptions: [{
      box_id: 'box-1', plan: 'coach_plus', billing_source: 'stripe', status: 'trialing', plan_tier: 'trial',
      trial_ends_at: '2026-12-10T00:00:00.000Z', current_period_end: null,
      stripe_customer_id: 'cus_1', stripe_subscription_id: null, is_early_adopter: false, ...abonnement,
    }],
  };
}

const OFFERTE = { billing_source: 'manual', status: 'active', plan_tier: 'complete', trial_ends_at: null, current_period_end: null, stripe_subscription_id: null };

beforeEach(() => {
  jest.clearAllMocks();
  ecritures = []; panne = {}; avantEcriture = null;
  retrieve = jest.fn();
  sessions = { list: jest.fn().mockResolvedValue({ data: [] }), expire: jest.fn().mockResolvedValue({}), retrieve: jest.fn() };
  mockRetirer.mockReset().mockResolvedValue({ ok: false, status: 409, code: 'REMISE_ABSENTE', message: '' });
  journal = jest.spyOn(console, 'info').mockImplementation(() => {});
  base();
});
afterEach(() => journal.mockRestore());

describe('offrir', () => {
  it('box en essai, sans abonnement : une seule écriture, le plan et le client sont gardés', async () => {
    const r = await offrir();
    expect(r).toEqual({ ok: true, offerte: true, plan: 'coach_plus', trial_ends_at: null, remise_retiree: false });
    expect(ligne()).toEqual({ box_id: 'box-1', plan: 'coach_plus', stripe_customer_id: 'cus_1', is_early_adopter: false, ...OFFERTE });
    expect(ecritures).toEqual([{ table: 'box_subscriptions', patch: OFFERTE, touchees: 1 }]);
    expect(retrieve).not.toHaveBeenCalled();
  });

  it('abonnement terminé chez Stripe : offerte, l’identifiant de l’abonnement est vidé', async () => {
    base({ status: 'canceled', plan_tier: 'complete', trial_ends_at: null, current_period_end: '2026-11-01T00:00:00.000Z', stripe_subscription_id: 'sub_mort' });
    retrieve.mockResolvedValue({ id: 'sub_mort', status: 'canceled' });
    expect((await offrir()).ok).toBe(true);
    expect(retrieve).toHaveBeenCalledWith('sub_mort');
    expect(ligne()).toMatchObject(OFFERTE);
  });

  it.each(['incomplete_expired', 'canceled'])('statut Stripe « %s » : abonnement mort, la box s’offre', async (status) => {
    base({ stripe_subscription_id: 'sub_1' });
    retrieve.mockResolvedValue({ id: 'sub_1', status });
    expect((await offrir()).ok).toBe(true);
  });

  it.each([
    ['active', {}, 'ABONNEMENT_EN_COURS'],
    ['trialing', {}, 'ABONNEMENT_EN_COURS'],
    ['incomplete', {}, 'ABONNEMENT_EN_COURS'],
    ['paused', {}, 'ABONNEMENT_EN_COURS'],
    ['active', { cancel_at_period_end: true }, 'ABONNEMENT_EN_COURS'],
    ['past_due', {}, 'ABONNEMENT_IMPAYE'],
    ['unpaid', {}, 'ABONNEMENT_IMPAYE'],
  ] as const)('abonnement Stripe « %s » %j → refus %s, rien n’est écrit, la remise reste', async (status, plus, code) => {
    // La ligne dit « terminé » : c'est l'état lu chez Stripe qui fait foi.
    base({ status: 'canceled', stripe_subscription_id: 'sub_1' });
    const avant = { ...ligne() };
    retrieve.mockResolvedValue({ id: 'sub_1', status, ...plus });
    const r = await offrir();
    expect(r).toEqual({ ok: false, status: 409, code, message: OFFER_MESSAGES[code] });
    expect(ecritures).toEqual([]);
    expect(ligne()).toEqual(avant);
    expect(mockRetirer).not.toHaveBeenCalled();
    expect(journal).not.toHaveBeenCalled();
  });

  it('la ligne dit « active » mais Stripe dit « canceled » : Stripe fait foi, la box s’offre', async () => {
    base({ status: 'active', stripe_subscription_id: 'sub_1' });
    retrieve.mockResolvedValue({ id: 'sub_1', status: 'canceled' });
    expect((await offrir()).ok).toBe(true);
  });

  it('Stripe en panne : erreur levée, rien n’est écrit', async () => {
    base({ stripe_subscription_id: 'sub_1' });
    retrieve.mockRejectedValue(new Error('stripe hs'));
    await expect(offrir()).rejects.toThrow('stripe hs');
    expect(ecritures).toEqual([]);
  });

  it.each([
    ['archivée', { archived_at: '2026-11-01T00:00:00.000Z' }, 'BOX_ARCHIVEE'],
    ['en archivage programmé', { archive_scheduled_at: '2026-11-01T00:00:00.000Z' }, 'BOX_ARCHIVAGE_PROGRAMME'],
  ] as const)('box %s → refus, Stripe n’est pas lu', async (_nom, box, code) => {
    base({ stripe_subscription_id: 'sub_1' }, box);
    const r = await offrir();
    expect(r).toEqual({ ok: false, status: 409, code, message: OFFER_MESSAGES[code] });
    expect(retrieve).not.toHaveBeenCalled();
    expect(ecritures).toEqual([]);
  });

  it('box supplémentaire du même propriétaire → refus ; la première box, elle, s’offre', async () => {
    db.boxes.unshift({ id: 'box-2', owner_id: 'owner-1', created_at: '2026-06-01', archived_at: null, archive_scheduled_at: null });
    db.boxes.push({ id: 'box-0', owner_id: 'owner-9', created_at: '2025-01-01', archived_at: null, archive_scheduled_at: null });
    db.box_subscriptions.push({ ...ligne(), box_id: 'box-2' });
    const r = await offrir('box-2');
    expect(r).toEqual({ ok: false, status: 409, code: 'BOX_SUPPLEMENTAIRE', message: OFFER_MESSAGES.BOX_SUPPLEMENTAIRE });
    expect(ecritures).toEqual([]);
    expect(mockRetirer).not.toHaveBeenCalled();
    expect((await offrir('box-1')).ok).toBe(true);
    expect(ligne('box-2').billing_source).toBe('stripe');
  });

  it('déjà offerte → refus, rien n’est lu chez Stripe ni écrit', async () => {
    base({ ...OFFERTE });
    expect(await offrir()).toEqual({ ok: false, status: 409, code: 'DEJA_OFFERTE', message: OFFER_MESSAGES.DEJA_OFFERTE });
    expect(ecritures).toEqual([]);
    expect(mockRetirer).not.toHaveBeenCalled();
  });

  it('remise active : retirée avec l’auteur AVANT l’écriture, et le journal le dit', async () => {
    const ordre: string[] = [];
    mockRetirer.mockImplementation(async () => { ordre.push('remise'); return { ok: true, state: {} }; });
    avantEcriture = () => ordre.push('ecriture');
    const d = deps();
    const r = await changeBoxOffer(d, 'box-1', 'offrir', 'admin-1', NOW);
    expect(r).toMatchObject({ ok: true, remise_retiree: true });
    expect(mockRetirer).toHaveBeenCalledWith(d, 'box-1', 'admin-1');
    expect(ordre).toEqual(['remise', 'ecriture']);
    expect(journal).toHaveBeenCalledWith('box-offerte', JSON.stringify({ box_id: 'box-1', auteur: 'admin-1', action: 'offrir', plan: 'coach_plus', remise_retiree: true }));
  });

  it('retrait de la remise refusé pour une autre raison : erreur levée, la box n’est pas offerte', async () => {
    mockRetirer.mockResolvedValue({ ok: false, status: 403, code: 'REMISE_AUTEUR_REFUSE', message: 'x' });
    await expect(offrir()).rejects.toThrow('REMISE_AUTEUR_REFUSE');
    expect(ecritures).toEqual([]);
  });

  it('offerte par un autre appel entre la lecture et l’écriture : refus, la ligne n’est pas réécrite', async () => {
    avantEcriture = () => Object.assign(ligne(), OFFERTE, { plan: 'box' });
    expect(await offrir()).toMatchObject({ ok: false, code: 'DEJA_OFFERTE' });
    expect(ecritures[0].touchees).toBe(0);
    expect(ligne().plan).toBe('box');
    expect(journal).not.toHaveBeenCalled();
  });

  it('abonnement souscrit entre la lecture et l’écriture : la ligne n’est pas touchée', async () => {
    avantEcriture = () => Object.assign(ligne(), { stripe_subscription_id: 'sub_neuf', status: 'active' });
    expect((await offrir()).ok).toBe(false);
    expect(ligne()).toMatchObject({ billing_source: 'stripe', stripe_subscription_id: 'sub_neuf', status: 'active' });
  });

  it('abonnement mort remplacé par un autre entre la lecture et l’écriture : la ligne n’est pas touchée', async () => {
    base({ status: 'canceled', stripe_subscription_id: 'sub_mort' });
    retrieve.mockResolvedValue({ id: 'sub_mort', status: 'canceled' });
    avantEcriture = () => Object.assign(ligne(), { stripe_subscription_id: 'sub_neuf', status: 'active' });
    expect((await offrir()).ok).toBe(false);
    expect(ligne()).toMatchObject({ billing_source: 'stripe', stripe_subscription_id: 'sub_neuf' });
  });
});

// #501 : une session Checkout de souscription ouverte avant l'offre, payée
// après, repassait la box en abonnement Stripe. Elle est expirée à l'offre.
describe('offrir : sessions Checkout ouvertes', () => {
  const session = (id: string, box = 'box-1') => ({ id, status: 'open', metadata: { box_id: box } });

  it('les sessions ouvertes de la box sont expirées AVANT l’écriture, clé liée à la session', async () => {
    const ordre: string[] = [];
    sessions.list.mockResolvedValue({ data: [session('cs_1'), session('cs_2')] });
    sessions.expire.mockImplementation(async (id: string) => { ordre.push(`expire ${id}`); return {}; });
    avantEcriture = () => ordre.push('ecriture');
    expect((await offrir()).ok).toBe(true);
    expect(sessions.list).toHaveBeenCalledWith({ customer: 'cus_1', status: 'open', limit: 100 });
    expect(sessions.expire).toHaveBeenCalledWith('cs_1', {}, { idempotencyKey: 'box-offre:expire:cs_1' });
    expect(ordre).toEqual(['expire cs_1', 'expire cs_2', 'ecriture']);
  });

  it('une session d’une autre box du même client n’est pas touchée', async () => {
    sessions.list.mockResolvedValue({ data: [session('cs_autre', 'box-9'), { id: 'cs_sans', status: 'open', metadata: {} }] });
    expect((await offrir()).ok).toBe(true);
    expect(sessions.expire).not.toHaveBeenCalled();
  });

  it('une session se termine pendant l’offre : refus, rien n’est écrit, la remise reste', async () => {
    sessions.list.mockResolvedValue({ data: [session('cs_1')] });
    sessions.expire.mockRejectedValue(new Error('session terminée'));
    sessions.retrieve.mockResolvedValue({ id: 'cs_1', status: 'complete' });
    const r = await offrir();
    expect(r).toEqual({ ok: false, status: 409, code: 'PAIEMENT_EN_COURS', message: 'Un paiement est en cours pour cette box. Réessaie dans un instant.' });
    expect(ecritures).toEqual([]);
    expect(mockRetirer).not.toHaveBeenCalled();
  });

  it('expiration rejouée (déjà expirée) : l’offre passe', async () => {
    sessions.list.mockResolvedValue({ data: [session('cs_1')] });
    sessions.expire.mockRejectedValue(new Error('déjà expirée'));
    sessions.retrieve.mockResolvedValue({ id: 'cs_1', status: 'expired' });
    expect((await offrir()).ok).toBe(true);
  });

  it('sans client Stripe : aucune session lue', async () => {
    base({ stripe_customer_id: null });
    expect((await offrir()).ok).toBe(true);
    expect(sessions.list).not.toHaveBeenCalled();
  });
});

describe('ne plus offrir', () => {
  beforeEach(() => base({ ...OFFERTE, plan: 'coach', current_period_end: '2027-09-01T00:00:00.000Z' }));

  it(`repasse en essai de ${TRIAL_DAYS} jours à partir de maintenant, sur le même plan, en une écriture`, async () => {
    const fin = new Date(NOW.getTime() + 14 * 86_400_000).toISOString();
    db.box_subscriptions.push({ ...ligne(), box_id: 'box-autre' });
    const r = await nePlusOffrir();
    expect(ligne('box-autre')).toMatchObject({ billing_source: 'manual', status: 'active', plan_tier: 'complete', trial_ends_at: null });
    expect(TRIAL_DAYS).toBe(14);
    expect(r).toEqual({ ok: true, offerte: false, plan: 'coach', trial_ends_at: fin, remise_retiree: false });
    const patch = { billing_source: 'stripe', status: 'trialing', plan_tier: 'trial', trial_ends_at: fin, current_period_end: null };
    expect(ecritures).toEqual([{ table: 'box_subscriptions', patch, touchees: 1 }]);
    expect(ligne()).toMatchObject({ ...patch, plan: 'coach', stripe_customer_id: 'cus_1', stripe_subscription_id: null });
    expect(journal).toHaveBeenCalledWith('box-offerte', JSON.stringify({ box_id: 'box-1', auteur: 'admin-1', action: 'ne_plus_offrir', plan: 'coach' }));
    expect(retrieve).not.toHaveBeenCalled();
    expect(mockRetirer).not.toHaveBeenCalled();
  });

  it('box pas offerte → refus, rien n’est écrit', async () => {
    base();
    expect(await nePlusOffrir()).toEqual({ ok: false, status: 409, code: 'PAS_OFFERTE', message: OFFER_MESSAGES.PAS_OFFERTE });
    expect(ecritures).toEqual([]);
  });

  it.each([
    [{ archived_at: '2026-11-01T00:00:00.000Z' }, 'BOX_ARCHIVEE'],
    [{ archive_scheduled_at: '2026-11-01T00:00:00.000Z' }, 'BOX_ARCHIVAGE_PROGRAMME'],
  ] as const)('box fermée %j → refus %s', async (box, code) => {
    base({ ...OFFERTE }, box);
    expect(await nePlusOffrir()).toMatchObject({ ok: false, status: 409, code });
    expect(ecritures).toEqual([]);
  });

  it('plus offerte par un autre appel entre la lecture et l’écriture : refus, l’essai déjà posé n’est pas repoussé', async () => {
    avantEcriture = () => Object.assign(ligne(), { billing_source: 'stripe', status: 'trialing', trial_ends_at: '2026-12-05T00:00:00.000Z' });
    expect(await nePlusOffrir()).toMatchObject({ ok: false, code: 'PAS_OFFERTE' });
    expect(ligne().trial_ends_at).toBe('2026-12-05T00:00:00.000Z');
    expect(journal).not.toHaveBeenCalled();
  });
});

describe('offrir, ne plus offrir, offrir de nouveau', () => {
  it('chaque étape laisse un état entier, et l’action déjà faite est refusée', async () => {
    expect((await offrir()).ok).toBe(true);
    expect(ligne()).toMatchObject({ ...OFFERTE, plan: 'coach_plus' });
    expect(await offrir()).toMatchObject({ ok: false, code: 'DEJA_OFFERTE' });

    expect((await nePlusOffrir()).ok).toBe(true);
    expect(ligne()).toMatchObject({ billing_source: 'stripe', status: 'trialing', plan_tier: 'trial', current_period_end: null, stripe_subscription_id: null, plan: 'coach_plus' });
    expect(await nePlusOffrir()).toMatchObject({ ok: false, code: 'PAS_OFFERTE' });

    expect((await offrir()).ok).toBe(true);
    expect(ligne()).toMatchObject({ ...OFFERTE, plan: 'coach_plus', stripe_customer_id: 'cus_1' });
    expect(ecritures.map((e) => e.touchees)).toEqual([1, 1, 1]);
  });
});

describe('introuvable et pannes de base', () => {
  it.each(['offrir', 'ne_plus_offrir'] as const)('box absente de boxes → BOX_INTROUVABLE 404 (%s), Stripe jamais appelé', async (action) => {
    expect(await changeBoxOffer(deps(), 'nulle-part', action, 'admin-1', NOW))
      .toEqual({ ok: false, status: 404, code: 'BOX_INTROUVABLE', message: 'Box introuvable.' });
    expect(retrieve).not.toHaveBeenCalled();
    expect(sessions.list).not.toHaveBeenCalled();
  });
  // #513 : une box créée depuis /admin avant le correctif n'a pas de ligne.
  it.each(['offrir', 'ne_plus_offrir'] as const)('box présente sans ligne d’abonnement → ABONNEMENT_ABSENT 409 (%s), rien n’est créé ni appelé', async (action) => {
    base({ stripe_subscription_id: 'sub_1' });
    db.box_subscriptions = [];
    expect(await changeBoxOffer(deps(), 'box-1', action, 'admin-1', NOW)).toEqual({
      ok: false, status: 409, code: 'ABONNEMENT_ABSENT',
      message: 'Cette box n’a pas de ligne d’abonnement AthleX. Contacte le support technique.',
    });
    expect(db.box_subscriptions).toEqual([]);
    expect(ecritures).toEqual([]);
    expect(retrieve).not.toHaveBeenCalled();
    expect(sessions.list).not.toHaveBeenCalled();
    expect(sessions.expire).not.toHaveBeenCalled();
    expect(mockRetirer).not.toHaveBeenCalled();
  });
  it.each(['boxes.select', 'box_subscriptions.select', 'box_subscriptions.update'])('panne sur %s → erreur levée, pas de succès annoncé', async (cle) => {
    panne[cle] = 'panne';
    await expect(offrir()).rejects.toThrow('panne');
    expect(journal).not.toHaveBeenCalled();
  });
  it('panne à l’écriture de « ne plus offrir » → erreur levée', async () => {
    base({ ...OFFERTE });
    panne['box_subscriptions.update'] = 'panne';
    await expect(nePlusOffrir()).rejects.toThrow('panne');
  });
});

describe('textes validés et écran', () => {
  const lire = (...p: string[]) => fs.readFileSync(path.join(__dirname, '..', '..', ...p), 'utf8');

  it('refus, au mot près', () => {
    expect(OFFER_MESSAGES).toMatchObject({
      ABONNEMENT_EN_COURS: 'Cette box a un abonnement Stripe en cours. Arrête-le d’abord, puis offre la box.',
      ABONNEMENT_IMPAYE: 'Cette box a un abonnement Stripe en impayé. Arrête-le d’abord, puis offre la box.',
      BOX_ARCHIVEE: 'Cette box est archivée. Désarchive-la d’abord.',
      BOX_ARCHIVAGE_PROGRAMME: 'L’archivage de cette box est programmé. Annule-le d’abord.',
      BOX_SUPPLEMENTAIRE: 'Cette box est une box supplémentaire de son propriétaire : elle dépend de l’option Multi et ne peut pas être offerte ici.',
      DEJA_OFFERTE: 'Cette box est déjà offerte.',
      PAS_OFFERTE: 'Cette box n’est pas offerte.',
    });
    expect(BOX_OFFERTE_SOUSCRIPTION).toBe('L’abonnement de ta box est géré par AthleX. Écris-nous pour le modifier.');
  });

  it('la carte « Box offerte » est dans la colonne de la remise, avec ses textes et sa confirmation', () => {
    const src = lire('components', 'admin', 'BoxDiscountBlock.tsx');
    for (const texte of [
      'data-testid="carte-box-offerte"', 'Offrir cette box', 'Ne plus offrir cette box',
      'Une box offerte garde son plan et ne paie pas d’abonnement AthleX.',
      'Cette box est offerte : elle ne paie pas d’abonnement AthleX.',
      "title: 'Offrir cette box ?'", "confirmLabel: 'Offrir'",
      'Elle garde son plan ${plan} et ne paie plus d’abonnement AthleX.', 'Sa remise de ${remise.percent_off} % est retirée.',
      "title: 'Ne plus offrir cette box ?'", "confirmLabel: 'Ne plus offrir'",
      'Elle repasse en essai de ${TRIAL_DAYS} jours à partir de maintenant, sur le plan ${plan}. Passé ce délai, son gérant devra souscrire.',
      "'Box offerte.'", 'Cette box n’est plus offerte : essai jusqu’au ${jourLong(r.data.trial_ends_at)}.',
    ]) expect(src).toContain(texte);
    // Aucune bascule sans la boîte de confirmation : `offre()` n'est appelée que depuis `run`.
    expect(src.match(/offre\('(offrir|ne_plus_offrir)'\)/g)).toEqual(["offre('ne_plus_offrir')", "offre('offrir')"]);
    expect(src).toMatch(/run: \(\) => offre\('ne_plus_offrir'\)/);
    expect(src).toMatch(/run: \(\) => offre\('offrir'\)/);
    expect(src).toContain('onClick={askOffre}');
  });
});
