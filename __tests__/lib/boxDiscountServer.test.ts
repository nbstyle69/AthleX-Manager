// Remise sur l'abonnement AthleX d'une box (#482, lot 5 PR 6) — logique serveur.
// La base et Stripe sont remplacés par deux doubles en mémoire qui notent l'ordre
// des appels : c'est cet ordre (réservation AVANT Stripe) et l'absence de double
// remise que ces tests tiennent.

import {
  COUPON_BOX_KEY, COUPON_REMISE_KEY, activeDiscountCoupon, discountKey, etatDeLaRemise,
  poserRemise, readBoxDiscount, reessayerRemise, retirerRemise,
} from '@/lib/boxDiscountServer';
import { remisesDesPhases } from '@/lib/boxPlanChange';

const BOX = 'box-1';
const SA = 'sa-1';

interface Ligne { id: string; rang: number; percent_off: number; duration: string; duration_months: number | null; stripe_coupon_id: string | null; created_by: string; created_at: string; removed_by: string | null; removed_at: string | null }

function monde(o: {
  box?: boolean;
  row?: Record<string, unknown> | null;
  lignes?: Ligne[];
  sub?: any | null;
  echeancier?: any;
  pannes?: Partial<Record<'coupon' | 'update' | 'attacher' | 'retirer', number>>;
} = {}) {
  const ordre: string[] = [];
  const lignes: Ligne[] = [...(o.lignes ?? [])];
  const row = o.row === undefined ? { plan: 'box', billing_source: 'stripe', stripe_subscription_id: 'sub_1' } : o.row;
  const sub = o.sub === undefined
    ? { id: 'sub_1', status: 'active', discounts: [] as any[], items: { data: [{ price: { unit_amount: 6900, lookup_key: 'box_monthly', recurring: { interval: 'month' } } }] } }
    : o.sub;
  const pannes = { ...(o.pannes ?? {}) };
  const tombe = (quoi: 'coupon' | 'update' | 'attacher' | 'retirer') => { if ((pannes[quoi] ?? 0) > 0) { pannes[quoi]! -= 1; return true; } return false; };
  const bons: Record<string, any> = {};
  const cles: string[] = [];

  const active = () => lignes.find((l) => !l.removed_at) ?? null;
  const rpc = jest.fn(async (name: string, args: any) => {
    ordre.push(`base:${name}`);
    if (name === 'get_remise_box') return { data: { active: active(), historique: [...lignes].sort((a, b) => b.rang - a.rang) }, error: null };
    if (name === 'poser_remise_box') {
      if (active()) return { data: null, error: { message: 'REMISE_DEJA_ACTIVE: cette box a déjà une remise' } };
      const l: Ligne = {
        id: `remise-${lignes.length + 1}`, rang: lignes.length + 1, percent_off: args.p_percent_off, duration: args.p_duration,
        duration_months: args.p_duration_months, stripe_coupon_id: null, created_by: args.p_auteur, created_at: '2026-12-02T10:00:00Z', removed_by: null, removed_at: null,
      };
      lignes.push(l);
      return { data: { ...l }, error: null };
    }
    if (name === 'attacher_bon_remise_box') {
      if (tombe('attacher')) return { data: null, error: { message: 'connexion perdue' } };
      const l = lignes.find((x) => x.id === args.p_remise_id)!;
      l.stripe_coupon_id = args.p_stripe_coupon_id;
      return { data: { ...l }, error: null };
    }
    if (name === 'retirer_remise_box') {
      if (tombe('retirer')) return { data: null, error: { message: 'connexion perdue' } };
      const l = active();
      if (!l) return { data: null, error: null };
      l.removed_at = '2026-12-04T10:00:00Z'; l.removed_by = args.p_auteur;
      return { data: { ...l }, error: null };
    }
    throw new Error(`rpc inattendue : ${name}`);
  });
  const from = jest.fn((table: string) => {
    const c: any = {};
    for (const m of ['select', 'eq', 'in']) c[m] = jest.fn(() => c);
    const data = table === 'boxes' ? (o.box === false ? null : { id: BOX })
      : table === 'box_subscriptions' ? row
      : [{ id: SA, username: 'AthleX_Admin' }];
    c.maybeSingle = jest.fn(async () => ({ data, error: null }));
    c.then = (resolve: Function) => Promise.resolve({ data, error: null }).then(resolve as any);
    return c;
  });

  const stripe = {
    subscriptions: {
      retrieve: jest.fn(async (_id: string, opts: any) => { ordre.push('stripe:retrieve'); expect(opts).toEqual({ expand: ['discounts.source.coupon'] }); return sub; }),
      update: jest.fn(async (_id: string, params: any, opts: any) => {
        ordre.push('stripe:update'); cles.push(opts.idempotencyKey);
        if (tombe('update')) throw Object.assign(new Error('panne Stripe'), { type: 'StripeAPIError', statusCode: 500 });
        if (params.discounts === '') sub.discounts = [];
        else sub.discounts = params.discounts.map((d: any, i: number) => d.discount
          ? sub.discounts.find((x: any) => x.id === d.discount)
          : { id: `di_${Object.keys(bons).length}_${i}`, end: 1800000000, source: { coupon: bons[d.coupon] } });
        return sub;
      }),
    },
    subscriptionSchedules: {
      retrieve: jest.fn(async () => { ordre.push('stripe:echeancier'); return o.echeancier; }),
      update: jest.fn(async (_id: string, params: any, opts: any) => {
        ordre.push('stripe:phases'); cles.push(opts.idempotencyKey);
        o.echeancier.phases = params.phases.map((p: any) => ({ ...p, discounts: p.discounts === '' ? [] : p.discounts }));
        return o.echeancier;
      }),
    },
    coupons: {
      create: jest.fn(async (params: any, opts: any) => {
        ordre.push('stripe:coupon'); cles.push(opts.idempotencyKey);
        if (tombe('coupon')) throw Object.assign(new Error('panne Stripe'), { type: 'StripeConnectionError' });
        // Même clé d'idempotence : Stripe rend le même bon.
        const id = `bon_${opts.idempotencyKey}`;
        bons[id] = bons[id] ?? { id, ...params };
        return bons[id];
      }),
    },
  };
  return { deps: { supabase: { rpc, from }, stripe } as any, ordre, lignes, sub, stripe, rpc, cles, bons, echeancier: () => o.echeancier };
}

const SIX_MOIS = { percent_off: 50, duration: 'repeating' as const, duration_months: 6 };
let journal: jest.SpyInstance;
beforeEach(() => { journal = jest.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => journal.mockRestore());

describe('clé d’idempotence', () => {
  it('dérivée de ses parties, jamais de l’heure ; une partie vide se dit « aucun »', () => {
    expect(discountKey('bon', BOX, 50, 'repeating', 6, 2)).toBe('box-remise:bon:box-1:50:repeating:6:2');
    expect(discountKey('bon', BOX, 100, 'forever', null, 1)).toBe('box-remise:bon:box-1:100:forever:aucun:1');
  });
});

describe('état d’une remise', () => {
  it.each([
    [{ stripe_coupon_id: null }, true, false, 'reservee'],
    [{ stripe_coupon_id: null }, false, false, 'reservee'],
    [{ stripe_coupon_id: 'bon_1' }, false, false, 'a_la_souscription'],
    [{ stripe_coupon_id: 'bon_1' }, true, true, 'appliquee'],
    [{ stripe_coupon_id: 'bon_1' }, true, false, 'terminee'],
  ])('%j, abonnement %s, portée %s → %s', (ligne, abo, portee, etat) => {
    expect(etatDeLaRemise(ligne, abo as boolean, portee as boolean)).toBe(etat);
  });
});

describe('poser une remise', () => {
  it('réserve en base AVANT tout appel Stripe de pose, puis bon, application, attache', async () => {
    const m = monde();
    const r = await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    expect(r.ok).toBe(true);
    const pose = m.ordre.slice(m.ordre.indexOf('base:poser_remise_box'));
    expect(pose.slice(0, 4)).toEqual(['base:poser_remise_box', 'stripe:coupon', 'stripe:update', 'base:attacher_bon_remise_box']);
    expect(m.ordre.indexOf('stripe:coupon')).toBeGreaterThan(m.ordre.indexOf('base:poser_remise_box'));
    expect(m.rpc).toHaveBeenCalledWith('poser_remise_box', { p_box_id: BOX, p_percent_off: 50, p_duration: 'repeating', p_duration_months: 6, p_auteur: SA });
  });

  it('le bon : pourcentage, durée, mois, marque de la box et de la ligne, clé dérivée de l’état', async () => {
    const m = monde();
    await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    expect(m.stripe.coupons.create).toHaveBeenCalledWith(
      { percent_off: 50, duration: 'repeating', duration_in_months: 6, name: 'Remise AthleX 50 %', metadata: { [COUPON_BOX_KEY]: BOX, [COUPON_REMISE_KEY]: 'remise-1', rang: '1' } },
      { idempotencyKey: 'box-remise:bon:box-1:50:repeating:6:1' },
    );
    expect(m.stripe.subscriptions.update).toHaveBeenCalledWith(
      'sub_1', { discounts: [{ coupon: 'bon_box-remise:bon:box-1:50:repeating:6:1' }], expand: ['discounts.source.coupon'] },
      { idempotencyKey: 'box-remise:pose:sub_1:box-1:50:repeating:6:1' },
    );
    expect(m.lignes[0].stripe_coupon_id).toBe('bon_box-remise:bon:box-1:50:repeating:6:1');
  });

  it.each([['once'], ['forever']])('durée %s : pas de nombre de mois envoyé à Stripe', async (duration) => {
    const m = monde();
    await poserRemise(m.deps, BOX, { percent_off: 100, duration: duration as any, duration_months: null }, SA);
    const params = m.stripe.coupons.create.mock.calls[0][0];
    expect(params.duration).toBe(duration);
    expect('duration_in_months' in params).toBe(false);
    expect(params.percent_off).toBe(100);
  });

  it('état rendu : appliquée, fin lue chez Stripe, auteur par son pseudo', async () => {
    const m = monde();
    const r: any = await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    expect(r.state).toMatchObject({
      plan: 'box', period: 'monthly', prix_cents: 6900, abonnement: 'stripe',
      remise: { rang: 1, percent_off: 50, duration: 'repeating', duration_months: 6, etat: 'appliquee', auteur: 'AthleX_Admin', fin: new Date(1800000000 * 1000).toISOString() },
      historique: [],
    });
    expect(JSON.stringify(r.state)).not.toContain('bon_');
  });

  it('box en essai sans abonnement Stripe : bon créé et attaché, aucun abonnement touché', async () => {
    const m = monde({ row: { plan: 'coach', billing_source: 'stripe', stripe_subscription_id: null }, sub: null });
    const r: any = await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    expect(m.stripe.subscriptions.retrieve).not.toHaveBeenCalled();
    expect(m.stripe.subscriptions.update).not.toHaveBeenCalled();
    expect(m.lignes[0].stripe_coupon_id).toBeTruthy();
    expect(r.state).toMatchObject({ plan: 'coach', prix_cents: 2900, abonnement: 'aucun', remise: { etat: 'a_la_souscription', fin: null } });
  });

  it('abonnement résilié chez Stripe : traité comme sans abonnement', async () => {
    const m = monde();
    m.sub.status = 'canceled';
    const r: any = await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    expect(m.stripe.subscriptions.update).not.toHaveBeenCalled();
    expect(r.state.remise.etat).toBe('a_la_souscription');
  });

  it('box inconnue, box offerte : refus, rien n’est réservé, Stripe n’est pas appelé', async () => {
    const inconnue = monde({ box: false });
    expect(await poserRemise(inconnue.deps, BOX, SIX_MOIS, SA)).toMatchObject({ ok: false, status: 404, code: 'BOX_INTROUVABLE' });
    const offerte = monde({ row: { plan: 'box', billing_source: 'manual', stripe_subscription_id: null } });
    expect(await poserRemise(offerte.deps, BOX, SIX_MOIS, SA)).toMatchObject({ ok: false, status: 409, code: 'BOX_OFFERTE' });
    for (const m of [inconnue, offerte]) {
      expect(m.ordre).not.toContain('base:poser_remise_box');
      expect(m.stripe.coupons.create).not.toHaveBeenCalled();
      expect(m.stripe.subscriptions.retrieve).not.toHaveBeenCalled();
    }
  });

  it('remise déjà active : refus 409, ni seconde ligne ni second bon', async () => {
    const m = monde();
    await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    const r = await poserRemise(m.deps, BOX, { percent_off: 20, duration: 'forever', duration_months: null }, SA);
    expect(r).toMatchObject({ ok: false, status: 409, code: 'REMISE_DEJA_ACTIVE' });
    expect(m.lignes).toHaveLength(1);
    expect(m.stripe.coupons.create).toHaveBeenCalledTimes(1);
    expect(m.sub.discounts).toHaveLength(1);
  });

  it('refus de la base à la réservation : traduit, Stripe n’est pas appelé', async () => {
    const m = monde();
    const origine = m.rpc.getMockImplementation()!;
    m.rpc.mockImplementation(async (name: string, args: any) => name === 'poser_remise_box'
      ? { data: null, error: { message: 'REMISE_AUTEUR_REFUSE: seul un super-admin pose une remise' } }
      : origine(name, args));
    expect(await poserRemise(m.deps, BOX, SIX_MOIS, 'admin-simple')).toMatchObject({ ok: false, status: 403, code: 'REMISE_AUTEUR_REFUSE' });
    expect(m.stripe.coupons.create).not.toHaveBeenCalled();
  });
});

describe('échec Stripe après la réservation, puis « Réessayer »', () => {
  it.each([['coupon'], ['update'], ['attacher']] as const)('panne à l’étape %s : remise réservée (502), journal sans donnée personnelle', async (etape) => {
    const m = monde({ pannes: { [etape]: 1 } });
    const r = await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    expect(r).toMatchObject({ ok: false, status: 502, code: 'REMISE_RESERVEE', message: 'Remise réservée, pas encore appliquée chez Stripe. Réessaie depuis la fiche de la box.' });
    expect(m.lignes).toHaveLength(1);
    expect(m.lignes[0].stripe_coupon_id).toBeNull();
    expect((await readBoxDiscount(m.deps, BOX))!.remise!.etat).toBe('reservee');
    const ecrit = journal.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(ecrit).toContain('pose_echouee');
    expect(ecrit).not.toMatch(/AthleX_Admin|@/);
  });

  it.each([['coupon'], ['update'], ['attacher']] as const)('réessai après une panne à l’étape %s : un seul bon, une seule remise sur l’abonnement, mêmes clés', async (etape) => {
    const m = monde({ pannes: { [etape]: 1 } });
    await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    const r: any = await reessayerRemise(m.deps, BOX);
    expect(r.ok).toBe(true);
    expect(r.state.remise.etat).toBe('appliquee');
    expect(Object.keys(m.bons)).toHaveLength(1);
    expect(m.sub.discounts).toHaveLength(1);
    expect(m.lignes).toHaveLength(1);
    // Les clés rejouées sont celles de la première tentative.
    expect(new Set(m.cles.filter((c) => c.includes(':bon:'))).size).toBe(1);
    expect(new Set(m.cles.filter((c) => c.includes(':pose:'))).size).toBeLessThanOrEqual(1);
  });

  it('abonnement qui porte déjà le bon (attache seule en échec) : le réessai ne retouche pas l’abonnement', async () => {
    const m = monde({ pannes: { attacher: 1 } });
    await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    expect(m.stripe.subscriptions.update).toHaveBeenCalledTimes(1);
    await reessayerRemise(m.deps, BOX);
    expect(m.stripe.subscriptions.update).toHaveBeenCalledTimes(1);
  });

  it('réessai encore en échec : toujours réservée ; rien à réessayer sur une remise posée ou absente', async () => {
    const m = monde({ pannes: { coupon: 2 } });
    await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    expect(await reessayerRemise(m.deps, BOX)).toMatchObject({ ok: false, status: 502, code: 'REMISE_RESERVEE' });
    expect((await reessayerRemise(m.deps, BOX)).ok).toBe(true);
    expect(await reessayerRemise(m.deps, BOX)).toMatchObject({ ok: false, status: 409, code: 'RIEN_A_REESSAYER' });
    expect(await reessayerRemise(monde().deps, BOX)).toMatchObject({ ok: false, status: 409, code: 'REMISE_ABSENTE' });
  });
});

describe('retirer', () => {
  it('Stripe d’abord, puis la ligne est close ; la remise passe à l’historique avec ses deux auteurs', async () => {
    const m = monde();
    await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    m.ordre.length = 0;
    const r: any = await retirerRemise(m.deps, BOX, SA);
    expect(m.ordre.indexOf('stripe:update')).toBeLessThan(m.ordre.indexOf('base:retirer_remise_box'));
    expect(m.stripe.subscriptions.update).toHaveBeenLastCalledWith('sub_1', { discounts: '', expand: ['discounts.source.coupon'] }, { idempotencyKey: 'box-remise:retrait:sub_1:box-1:1' });
    expect(m.sub.discounts).toEqual([]);
    expect(r.state.remise).toBeNull();
    expect(r.state.historique).toEqual([expect.objectContaining({ rang: 1, percent_off: 50, auteur: 'AthleX_Admin', retire_par: 'AthleX_Admin', removed_at: '2026-12-04T10:00:00Z' })]);
  });

  it('une remise étrangère sur l’abonnement est gardée : seule la nôtre part', async () => {
    const m = monde();
    await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    m.sub.discounts.push({ id: 'di_etrangere', end: null, source: { coupon: { id: 'bon_etranger', metadata: {} } } });
    await retirerRemise(m.deps, BOX, SA);
    expect(m.stripe.subscriptions.update).toHaveBeenLastCalledWith('sub_1', { discounts: [{ discount: 'di_etrangere' }], expand: ['discounts.source.coupon'] }, expect.anything());
  });

  it('remise réservée dont le bon est déjà sur l’abonnement (attache en échec) : retirée chez Stripe par sa marque', async () => {
    const m = monde({ pannes: { attacher: 1 } });
    await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    expect(m.sub.discounts).toHaveLength(1);
    await retirerRemise(m.deps, BOX, SA);
    expect(m.sub.discounts).toEqual([]);
    expect(m.lignes[0].removed_at).not.toBeNull();
  });

  it('panne Stripe au retrait : l’erreur remonte, la ligne reste active', async () => {
    const m = monde();
    await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    m.stripe.subscriptions.update.mockRejectedValueOnce(new Error('panne Stripe'));
    await expect(retirerRemise(m.deps, BOX, SA)).rejects.toThrow('panne Stripe');
    expect(m.lignes[0].removed_at).toBeNull();
  });

  it('box sans abonnement : aucun appel Stripe, ligne close ; sans remise : refus', async () => {
    const m = monde({ row: { plan: 'coach', billing_source: 'stripe', stripe_subscription_id: null }, sub: null });
    await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    expect((await retirerRemise(m.deps, BOX, SA)).ok).toBe(true);
    expect(m.stripe.subscriptions.update).not.toHaveBeenCalled();
    expect(await retirerRemise(m.deps, BOX, SA)).toMatchObject({ ok: false, status: 409, code: 'REMISE_ABSENTE' });
  });
});

describe('modifier = retirer puis poser', () => {
  it('deux lignes au journal, une seule remise sur l’abonnement, rangs et clés distincts', async () => {
    const m = monde();
    await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    const r: any = await poserRemise(m.deps, BOX, { percent_off: 30, duration: 'forever', duration_months: null }, SA, true);
    expect(r.ok).toBe(true);
    expect(m.lignes.map((l) => [l.rang, l.percent_off, !!l.removed_at])).toEqual([[1, 50, true], [2, 30, false]]);
    expect(m.sub.discounts).toHaveLength(1);
    expect(m.sub.discounts[0].source.coupon.percent_off).toBe(30);
    expect(r.state.remise).toMatchObject({ rang: 2, percent_off: 30, etat: 'appliquee' });
    expect(r.state.historique).toHaveLength(1);
    expect(new Set(m.cles).size).toBe(m.cles.length);
  });

  it('même remise reposée : le rang change, donc le bon et les clés aussi', async () => {
    const m = monde();
    await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    await poserRemise(m.deps, BOX, SIX_MOIS, SA, true);
    expect(Object.keys(m.bons)).toHaveLength(2);
    expect(m.sub.discounts).toHaveLength(1);
  });

  it('retrait en panne chez Stripe : rien n’est clos, rien n’est posé', async () => {
    const m = monde();
    await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    m.stripe.subscriptions.update.mockRejectedValueOnce(new Error('panne Stripe'));
    await expect(poserRemise(m.deps, BOX, { percent_off: 30, duration: 'forever', duration_months: null }, SA, true)).rejects.toThrow('panne Stripe');
    expect(m.lignes).toHaveLength(1);
    expect(m.lignes[0].removed_at).toBeNull();
  });
});

describe('remise terminée chez Stripe', () => {
  async function terminee() {
    const m = monde();
    await poserRemise(m.deps, BOX, { percent_off: 50, duration: 'once', duration_months: null }, SA);
    m.sub.discounts = []; // consommée : l'abonnement ne la porte plus
    return m;
  }

  it('la fiche le dit en lisant Stripe', async () => {
    const m = await terminee();
    expect((await readBoxDiscount(m.deps, BOX))!.remise).toMatchObject({ etat: 'terminee', fin: null });
  });

  it('« Ajouter une remise » clôt d’abord l’ancienne ligne, sans retrait chez Stripe, puis pose', async () => {
    const m = await terminee();
    m.ordre.length = 0;
    const updates = m.stripe.subscriptions.update.mock.calls.length;
    const r: any = await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    expect(r.ok).toBe(true);
    expect(m.ordre.indexOf('base:retirer_remise_box')).toBeLessThan(m.ordre.indexOf('base:poser_remise_box'));
    expect(m.stripe.subscriptions.update.mock.calls.length).toBe(updates + 1); // la pose seulement
    expect(m.lignes.map((l) => !!l.removed_at)).toEqual([true, false]);
    expect(r.state.remise).toMatchObject({ rang: 2, etat: 'appliquee' });
  });
});

describe('lecture', () => {
  it('box inconnue : null ; box offerte : pas d’appel Stripe', async () => {
    expect(await readBoxDiscount(monde({ box: false }).deps, BOX)).toBeNull();
    const m = monde({ row: { plan: 'coach_plus', billing_source: 'manual', stripe_subscription_id: 'sub_fantome' } });
    expect(await readBoxDiscount(m.deps, BOX)).toMatchObject({ plan: 'coach_plus', abonnement: 'offert', prix_cents: 3900, remise: null });
    expect(m.stripe.subscriptions.retrieve).not.toHaveBeenCalled();
  });

  it('abonnement annuel : période et prix lus chez Stripe', async () => {
    const m = monde();
    m.sub.items.data[0].price = { unit_amount: 66000, lookup_key: 'box_annual', recurring: { interval: 'year' } };
    expect(await readBoxDiscount(m.deps, BOX)).toMatchObject({ period: 'annual', prix_cents: 66000 });
  });
});

describe('descente programmée : les phases de l’échéancier suivent la remise', () => {
  const echeancier = (o: any = {}) => ({
    id: 'sched_1', status: 'active', metadata: { athlex_box_plan_change: '1', box_id: BOX },
    current_phase: { start_date: 200, end_date: 300 },
    phases: [
      { start_date: 100, end_date: 200, items: [{ price: 'prix_box', quantity: 1 }], discounts: [] },
      { start_date: 200, end_date: 300, items: [{ price: { id: 'prix_box' }, quantity: 1 }], discounts: [] },
      { start_date: 300, end_date: 400, items: [{ price: 'prix_coach' }], discounts: [] },
    ],
    ...o,
  });
  const avec = (e: any) => { const m = monde({ echeancier: e }); m.sub.schedule = 'sched_1'; return m; };

  it('pose : les phases en cours et à venir reprennent la remise de l’abonnement, par son identifiant ; la phase passée est laissée', async () => {
    const m = avec(echeancier());
    await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    const di = m.sub.discounts[0].id;
    expect(m.stripe.subscriptionSchedules.update).toHaveBeenCalledWith('sched_1', {
      proration_behavior: 'none',
      phases: [
        { start_date: 200, end_date: 300, items: [{ price: 'prix_box', quantity: 1 }], proration_behavior: 'none', discounts: [{ discount: di }] },
        { start_date: 300, end_date: 400, items: [{ price: 'prix_coach', quantity: 1 }], proration_behavior: 'none', discounts: [{ discount: di }] },
      ],
    }, { idempotencyKey: 'box-remise:phases-pose:box-1:1' });
    expect(m.ordre.indexOf('stripe:phases')).toBeGreaterThan(m.ordre.indexOf('stripe:update'));
    expect(m.ordre.indexOf('stripe:phases')).toBeLessThan(m.ordre.indexOf('base:attacher_bon_remise_box'));
  });

  it('retrait : les phases ne portent plus aucune remise', async () => {
    const m = avec(echeancier());
    await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    await retirerRemise(m.deps, BOX, SA);
    const [, params, opts] = m.stripe.subscriptionSchedules.update.mock.calls.at(-1)!;
    expect(params.phases.map((p: any) => p.discounts)).toEqual(['', '']);
    expect(opts).toEqual({ idempotencyKey: 'box-remise:phases-retrait:box-1:1' });
  });

  it('modifier : à la fin, les phases portent la nouvelle remise seule', async () => {
    const m = avec(echeancier());
    await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    await poserRemise(m.deps, BOX, { percent_off: 20, duration: 'forever', duration_months: null }, SA, true);
    const di = m.sub.discounts[0].id;
    expect(m.sub.discounts).toHaveLength(1);
    expect(m.echeancier().phases.map((p: any) => p.discounts)).toEqual([[{ discount: di }], [{ discount: di }]]);
  });

  it('phases déjà alignées : l’échéancier n’est pas réécrit', async () => {
    // L'attache en base tombe après l'alignement : le réessai retrouve des phases déjà alignées.
    const m = monde({ echeancier: echeancier(), pannes: { attacher: 1 } });
    m.sub.schedule = 'sched_1';
    await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    expect(m.stripe.subscriptionSchedules.update).toHaveBeenCalledTimes(1);
    expect((await reessayerRemise(m.deps, BOX)).ok).toBe(true);
    expect(m.stripe.subscriptionSchedules.retrieve).toHaveBeenCalledTimes(2);
    expect(m.stripe.subscriptionSchedules.update).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['terminé', { status: 'released' }],
    ['annulé', { status: 'canceled' }],
  ])('échéancier %s : laissé', async (_n, o) => {
    const m = avec(echeancier(o));
    await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    expect(m.stripe.subscriptionSchedules.update).not.toHaveBeenCalled();
    expect(journal).not.toHaveBeenCalled();
  });

  it.each([
    ['sans notre marque', { metadata: { box_id: BOX } }],
    ['d’une autre box', { metadata: { athlex_box_plan_change: '1', box_id: 'box-2' } }],
  ])('échéancier %s : jamais réécrit, journalisé sans donnée personnelle, la remise est posée quand même', async (_n, o) => {
    const m = avec(echeancier(o));
    const r = await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    expect(r.ok).toBe(true);
    expect(m.stripe.subscriptionSchedules.update).not.toHaveBeenCalled();
    expect(journal).toHaveBeenCalledWith('box-remise', JSON.stringify({ etape: 'echeancier_etranger', box_id: BOX }));
  });

  it('sans échéancier : aucune lecture d’échéancier', async () => {
    const m = monde();
    await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    expect(m.stripe.subscriptionSchedules.retrieve).not.toHaveBeenCalled();
  });

  it('panne à l’alignement des phases : remise réservée, le réessai aligne sans reposer la remise', async () => {
    const m = avec(echeancier());
    m.stripe.subscriptionSchedules.update.mockRejectedValueOnce(new Error('panne Stripe'));
    const r: any = await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    expect(r).toMatchObject({ ok: false, status: 502, code: 'REMISE_RESERVEE' });
    const poses = m.stripe.subscriptions.update.mock.calls.length;
    expect((await reessayerRemise(m.deps, BOX)).ok).toBe(true);
    expect(m.stripe.subscriptions.update.mock.calls.length).toBe(poses);
    expect(m.echeancier().phases.every((p: any) => p.discounts.length === 1)).toBe(true);
    expect(m.lignes[0].stripe_coupon_id).toBeTruthy();
  });
});

describe('souscription : le bon de la remise active', () => {
  it('rend le bon de la ligne active, null sans remise ou sans bon', async () => {
    const m = monde({ row: { plan: 'box', billing_source: 'stripe', stripe_subscription_id: null }, sub: null });
    expect(await activeDiscountCoupon(m.deps.supabase, BOX)).toBeNull();
    await poserRemise(m.deps, BOX, SIX_MOIS, SA);
    expect(await activeDiscountCoupon(m.deps.supabase, BOX)).toBe('bon_box-remise:bon:box-1:50:repeating:6:1');
    const reservee = monde({ pannes: { coupon: 1 } });
    await poserRemise(reservee.deps, BOX, SIX_MOIS, SA);
    expect(await activeDiscountCoupon(reservee.deps.supabase, BOX)).toBeNull();
  });

  it('lecture en échec : erreur, jamais un plein tarif silencieux', async () => {
    const supabase: any = { rpc: jest.fn(async () => ({ data: null, error: { message: 'panne' } })) };
    await expect(activeDiscountCoupon(supabase, BOX)).rejects.toThrow('get_remise_box: panne');
  });
});

describe('changement de plan : la remise suit les phases de descente', () => {
  it('reprend les remises de la phase en cours par leur identifiant (la remise continue, elle n’est pas reposée)', () => {
    expect(remisesDesPhases({ discounts: [{ discount: 'di_1', coupon: 'bon_1' }] })).toEqual({ discounts: [{ discount: 'di_1' }] });
    expect(remisesDesPhases({ discounts: [{ discount: { id: 'di_2' }, coupon: null }] })).toEqual({ discounts: [{ discount: 'di_2' }] });
    expect(remisesDesPhases({ discounts: [{ discount: null, coupon: 'bon_3' }] })).toEqual({ discounts: [{ coupon: 'bon_3' }] });
  });

  it('sans remise : aucune clé `discounts` (les phases d’avant restent telles quelles)', () => {
    expect(remisesDesPhases({ discounts: [] })).toEqual({});
    expect(remisesDesPhases({})).toEqual({});
    expect(remisesDesPhases(undefined)).toEqual({});
  });
});
