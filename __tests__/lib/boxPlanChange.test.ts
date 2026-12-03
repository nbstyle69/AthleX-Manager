// Changer de plan (#482, lot 5 PR 3) — les trois situations, chaque refus,
// les clés d'idempotence, et la remise sur l'ancien prix.

import {
  PLAN_CHANGE_MESSAGES, RANG_KEY, SCHEDULE_MARK,
  cancelScheduledDescent, changeBoxPlan, periodOfSubscription, planChangeKey, readBoxPlanContext,
  remettreAncienPrix, sensDuChangement,
} from '@/lib/boxPlanChange';

const BOX = 'box-1';
const PERIODE_FIN = 1_800_000_000;

/** Prix : `price_<clé de recherche>`. */
const prix = (cle: string) => ({ id: `price_${cle}`, lookup_key: cle, recurring: { interval: cle.endsWith('annual') ? 'year' : 'month' } });

function abonnement(cle: string, extra: Record<string, any> = {}) {
  return {
    id: 'sub_1', status: 'active', cancel_at_period_end: false, cancel_at: null, schedule: null, metadata: {},
    items: { data: [{ id: 'si_1', quantity: 1, current_period_end: PERIODE_FIN, price: prix(cle) }] },
    ...extra,
  };
}

function echeancier(extra: Record<string, any> = {}) {
  return {
    id: 'sched_1', status: 'active',
    metadata: { [SCHEDULE_MARK]: '1', box_id: BOX, plan_cible: 'coach' },
    current_phase: { start_date: 1_797_000_000, end_date: PERIODE_FIN },
    phases: [{ start_date: 1_797_000_000, end_date: PERIODE_FIN }],
    ...extra,
  };
}

interface Monde {
  ligne: any;                     // box_subscriptions
  refusBase?: any;                // rendu par get_refus_changement_plan
  ecritureErreur?: any;           // erreur de l'UPDATE du plan
  sub?: any;
  sched?: any;
}

function monde(m: Monde) {
  const ecritures: any[] = [];
  const supabase: any = {
    from: jest.fn(() => {
      const c: any = {};
      let ecrit: any = null;
      c.select = jest.fn(() => c);
      c.eq = jest.fn(() => c);
      c.update = jest.fn((v: any) => { ecrit = v; return c; });
      c.maybeSingle = jest.fn(async () => ({ data: m.ligne, error: null }));
      c.then = (resolve: Function) => {
        if (ecrit) {
          ecritures.push(ecrit);
          if (!m.ecritureErreur && m.ligne) m.ligne = { ...m.ligne, ...ecrit };
          return Promise.resolve(m.ecritureErreur ? { data: null, error: m.ecritureErreur } : { data: [{ box_id: BOX }], error: null }).then(resolve as any);
        }
        return Promise.resolve({ data: m.ligne, error: null }).then(resolve as any);
      };
      return c;
    }),
    rpc: jest.fn(async () => ({ data: m.refusBase ?? null, error: null })),
  };
  const stripe: any = {
    subscriptions: {
      retrieve: jest.fn(async () => m.sub),
      update: jest.fn(async (_id: string, params: any) => {
        const cle = String(params.items[0].price).replace('price_', '');
        m.sub = { ...m.sub, metadata: params.metadata, items: { data: [{ ...m.sub.items.data[0], price: prix(cle) }] } };
        return m.sub;
      }),
    },
    subscriptionSchedules: {
      retrieve: jest.fn(async () => m.sched),
      create: jest.fn(async () => { m.sched = echeancier({ metadata: {} }); return m.sched; }),
      update: jest.fn(async (_id: string, params: any) => { m.sched = { ...m.sched, metadata: params.metadata }; return m.sched; }),
      release: jest.fn(async () => { m.sched = { ...m.sched, status: 'released' }; return m.sched; }),
    },
    prices: { list: jest.fn(async ({ lookup_keys }: any) => ({ data: [{ id: `price_${lookup_keys[0]}` }] })) },
  };
  return { deps: { supabase, stripe }, supabase, stripe, ecritures, m };
}

const ligne = (plan: string, extra: Record<string, any> = {}) => ({ plan, status: 'trialing', billing_source: 'stripe', stripe_subscription_id: null, ...extra });
const avecStripe = (plan: string, extra: Record<string, any> = {}) => ligne(plan, { status: 'active', stripe_subscription_id: 'sub_1', ...extra });
const REFUS = { code: 'PLAN_DESCENTE', plan_actuel: 'box', plan_cible: 'coach', blocages: [{ code: 'athletes', compte: 42, limite: 30 }], message: 'x' };
const ERR_DESCENTE = { code: '23514', message: 'PLAN_DESCENTE: L’existant de ta box dépasse le plan Coach : athletes.', details: JSON.stringify(REFUS), hint: 'box' };

const appelsStripe = (s: any) => [
  ...s.subscriptions.update.mock.calls, ...s.subscriptionSchedules.create.mock.calls,
  ...s.subscriptionSchedules.update.mock.calls, ...s.subscriptionSchedules.release.mock.calls,
].length;

let journal: jest.SpyInstance;
beforeEach(() => { journal = jest.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => journal.mockRestore());

describe('outils', () => {
  it('sens du changement : coach < coach_plus < box', () => {
    expect(sensDuChangement('coach', 'coach_plus')).toBe('monter');
    expect(sensDuChangement('coach', 'box')).toBe('monter');
    expect(sensDuChangement('box', 'coach_plus')).toBe('descendre');
    expect(sensDuChangement('coach_plus', 'coach')).toBe('descendre');
    expect(sensDuChangement('box', 'box')).toBe('identique');
  });

  it('clé d’idempotence : dérivée de ses seules parties, stable, sans heure', () => {
    const a = planChangeKey('prix', 'sub_1', 'price_a', 'price_b', 0);
    expect(a).toBe('box-plan:prix:sub_1:price_a:price_b:0');
    expect(planChangeKey('prix', 'sub_1', 'price_a', 'price_b', 0)).toBe(a);
    expect(planChangeKey('phases', 'sched_1', 1, null, undefined, '')).toBe('box-plan:phases:sched_1:1:aucun:aucun:aucun');
  });

  it('période de l’abonnement : clé de recherche, sinon intervalle (ancien Plan Complet)', () => {
    expect(periodOfSubscription(abonnement('coach_annual'))).toBe('annual');
    expect(periodOfSubscription(abonnement('box_monthly'))).toBe('monthly');
    expect(periodOfSubscription({ items: { data: [{ price: { lookup_key: null, recurring: { interval: 'year' } } }] } })).toBe('annual');
    expect(periodOfSubscription({ items: { data: [{ price: { lookup_key: null, recurring: { interval: 'month' } } }] } })).toBe('monthly');
  });
});

describe('refus avant tout changement — aucun appel Stripe qui écrit, rien en base', () => {
  const cas: Array<[string, Monde, string]> = [
    ['aucune ligne d’abonnement', { ligne: null }, 'ABONNEMENT_INTROUVABLE'],
    ['abonnement offert (manual)', { ligne: ligne('coach', { billing_source: 'manual', status: 'active' }) }, 'ABONNEMENT_OFFERT'],
    ['impayé en base, sans Stripe', { ligne: ligne('coach', { status: 'past_due' }) }, 'IMPAYE'],
    ['impayé en base, avec Stripe', { ligne: avecStripe('coach', { status: 'past_due' }), sub: abonnement('coach_monthly') }, 'IMPAYE'],
    ['impayé chez Stripe', { ligne: avecStripe('coach'), sub: abonnement('coach_monthly', { status: 'past_due' }) }, 'IMPAYE'],
    ['unpaid chez Stripe', { ligne: avecStripe('coach'), sub: abonnement('coach_monthly', { status: 'unpaid' }) }, 'IMPAYE'],
    ['résiliation programmée (cancel_at_period_end)', { ligne: avecStripe('coach'), sub: abonnement('coach_monthly', { cancel_at_period_end: true }) }, 'RESILIATION_PROGRAMMEE'],
    ['résiliation programmée (cancel_at)', { ligne: avecStripe('coach'), sub: abonnement('coach_monthly', { cancel_at: 1_900_000_000 }) }, 'RESILIATION_PROGRAMMEE'],
    ['statut Stripe inattendu', { ligne: avecStripe('coach'), sub: abonnement('coach_monthly', { status: 'incomplete' }) }, 'ABONNEMENT_INDISPONIBLE'],
    ['échéancier étranger', { ligne: avecStripe('box'), sub: abonnement('box_monthly', { schedule: 'sched_x' }), sched: echeancier({ metadata: {} }) }, 'ECHEANCIER_ETRANGER'],
    ['échéancier d’une autre box', { ligne: avecStripe('box'), sub: abonnement('box_monthly', { schedule: 'sched_x' }), sched: echeancier({ metadata: { [SCHEDULE_MARK]: '1', box_id: 'autre' } }) }, 'ECHEANCIER_ETRANGER'],
  ];
  it.each(cas)('%s → %s', async (_nom, m, code) => {
    const w = monde(m);
    for (const cible of ['coach', 'coach_plus', 'box'] as const) {
      const r: any = await changeBoxPlan(w.deps, BOX, cible);
      expect(r).toEqual({ ok: false, status: 409, code, message: (PLAN_CHANGE_MESSAGES as any)[code] });
    }
    expect(appelsStripe(w.stripe)).toBe(0);
    expect(w.ecritures).toEqual([]);
    expect(w.supabase.rpc).not.toHaveBeenCalled();
  });

  it('abonnement à plusieurs articles : indisponible', async () => {
    const sub = abonnement('box_monthly');
    sub.items.data.push({ ...sub.items.data[0], id: 'si_2' });
    const w = monde({ ligne: avecStripe('box'), sub });
    expect(((await changeBoxPlan(w.deps, BOX, 'coach')) as any).code).toBe('ABONNEMENT_INDISPONIBLE');
    expect(appelsStripe(w.stripe)).toBe(0);
  });

  it('même plan : refus, rien n’est fait', async () => {
    const w = monde({ ligne: avecStripe('coach_plus'), sub: abonnement('coach_plus_monthly') });
    expect(((await changeBoxPlan(w.deps, BOX, 'coach_plus')) as any).code).toBe('MEME_PLAN');
    expect(appelsStripe(w.stripe)).toBe(0);
    expect(w.ecritures).toEqual([]);
  });
});

describe('situation 1 — essai sans abonnement Stripe : aucun appel Stripe', () => {
  it('monter : le plan est écrit tout de suite, sans interroger la base sur une descente', async () => {
    const w = monde({ ligne: ligne('coach') });
    expect(await changeBoxPlan(w.deps, BOX, 'box')).toEqual({ ok: true, mode: 'immediat', plan: 'box' });
    expect(w.ecritures).toEqual([{ plan: 'box' }]);
    expect(w.supabase.rpc).not.toHaveBeenCalled();
    expect(w.stripe.subscriptions.retrieve).not.toHaveBeenCalled();
    expect(appelsStripe(w.stripe)).toBe(0);
    expect(w.stripe.prices.list).not.toHaveBeenCalled();
  });

  it('descendre, l’existant tient : get_refus_changement_plan puis écriture immédiate', async () => {
    const w = monde({ ligne: ligne('box') });
    expect(await changeBoxPlan(w.deps, BOX, 'coach')).toEqual({ ok: true, mode: 'immediat', plan: 'coach' });
    expect(w.supabase.rpc).toHaveBeenCalledWith('get_refus_changement_plan', { p_box_id: BOX, p_plan_cible: 'coach' });
    expect(w.ecritures).toEqual([{ plan: 'coach' }]);
    expect(appelsStripe(w.stripe)).toBe(0);
  });

  it('descendre, la base liste des blocages : refus avec la liste, rien n’est écrit', async () => {
    const w = monde({ ligne: ligne('box'), refusBase: REFUS });
    const r: any = await changeBoxPlan(w.deps, BOX, 'coach');
    expect(r.ok).toBe(false);
    expect(r.status).toBe(409);
    expect(r.code).toBe('PLAN_DESCENTE');
    expect(r.refus).toEqual({ code: 'PLAN_DESCENTE', plan_cible: 'coach', blocages: [{ code: 'athletes', compte: 42, limite: 30 }] });
    expect(w.ecritures).toEqual([]);
    expect(appelsStripe(w.stripe)).toBe(0);
  });

  it('la base refuse à l’écriture (déclencheur) : refus traduit, pas le message technique', async () => {
    const w = monde({ ligne: ligne('box'), ecritureErreur: ERR_DESCENTE });
    const r: any = await changeBoxPlan(w.deps, BOX, 'coach');
    expect(r.code).toBe('PLAN_DESCENTE');
    expect(r.message).not.toMatch(/PLAN_DESCENTE|athletes\./);
    expect(r.refus.blocages).toEqual([{ code: 'athletes', compte: 42, limite: 30 }]);
  });

  it('abonnement terminé chez Stripe (canceled) : traité comme sans Stripe', async () => {
    const w = monde({ ligne: avecStripe('coach', { status: 'canceled' }), sub: abonnement('coach_monthly', { status: 'canceled' }) });
    expect(await changeBoxPlan(w.deps, BOX, 'coach_plus')).toEqual({ ok: true, mode: 'immediat', plan: 'coach_plus' });
    expect(appelsStripe(w.stripe)).toBe(0);
  });

  it('une autre erreur de la base remonte (500), jamais avalée', async () => {
    const w = monde({ ligne: ligne('coach'), ecritureErreur: { code: '42501', message: 'permission denied' } });
    await expect(changeBoxPlan(w.deps, BOX, 'box')).rejects.toThrow('box_subscriptions.update_plan');
  });
});

describe('situation 2 — abonnement Stripe en essai : prix changé tout de suite, sans prorata', () => {
  const essai = (cle: string) => abonnement(cle, { status: 'trialing' });

  it('monter : prix du plan visé, même période, sans prorata, puis plan écrit', async () => {
    const w = monde({ ligne: avecStripe('coach', { status: 'trialing' }), sub: essai('coach_annual') });
    expect(await changeBoxPlan(w.deps, BOX, 'coach_plus')).toEqual({ ok: true, mode: 'immediat', plan: 'coach_plus' });
    expect(w.stripe.prices.list).toHaveBeenCalledWith({ lookup_keys: ['coach_plus_annual'], active: true, limit: 1 });
    expect(w.stripe.subscriptions.update).toHaveBeenCalledTimes(1);
    const [id, params, opts] = w.stripe.subscriptions.update.mock.calls[0];
    expect(id).toBe('sub_1');
    expect(params).toEqual({ items: [{ id: 'si_1', price: 'price_coach_plus_annual' }], proration_behavior: 'none', metadata: { [RANG_KEY]: '1' } });
    expect(opts).toEqual({ idempotencyKey: 'box-plan:prix:sub_1:price_coach_annual:price_coach_plus_annual:0' });
    expect(w.ecritures).toEqual([{ plan: 'coach_plus' }]);
    expect(w.stripe.subscriptionSchedules.create).not.toHaveBeenCalled();
  });

  it('descendre, l’existant tient : contrôle de la base, puis prix changé tout de suite (pas d’échéancier)', async () => {
    const w = monde({ ligne: avecStripe('box', { status: 'trialing' }), sub: essai('box_monthly') });
    expect(await changeBoxPlan(w.deps, BOX, 'coach')).toEqual({ ok: true, mode: 'immediat', plan: 'coach' });
    expect(w.supabase.rpc).toHaveBeenCalledWith('get_refus_changement_plan', { p_box_id: BOX, p_plan_cible: 'coach' });
    expect(w.stripe.subscriptions.update.mock.calls[0][1].items).toEqual([{ id: 'si_1', price: 'price_coach_monthly' }]);
    expect(w.stripe.subscriptions.update.mock.calls[0][1].proration_behavior).toBe('none');
    expect(w.stripe.subscriptions.update.mock.calls[0][1]).not.toHaveProperty('payment_behavior');
    expect(w.stripe.subscriptionSchedules.create).not.toHaveBeenCalled();
    expect(w.ecritures).toEqual([{ plan: 'coach' }]);
  });

  it('descendre, blocages : refus, aucun appel Stripe', async () => {
    const w = monde({ ligne: avecStripe('box', { status: 'trialing' }), sub: essai('box_monthly'), refusBase: REFUS });
    expect(((await changeBoxPlan(w.deps, BOX, 'coach')) as any).code).toBe('PLAN_DESCENTE');
    expect(appelsStripe(w.stripe)).toBe(0);
    expect(w.stripe.prices.list).not.toHaveBeenCalled();
    expect(w.ecritures).toEqual([]);
  });

  it('la base refuse après le changement de prix : Stripe est remis sur l’ancien prix, sans prorata', async () => {
    const w = monde({ ligne: avecStripe('box', { status: 'trialing' }), sub: essai('box_monthly'), ecritureErreur: ERR_DESCENTE });
    const r: any = await changeBoxPlan(w.deps, BOX, 'coach');
    expect(r.code).toBe('PLAN_DESCENTE');
    expect(w.stripe.subscriptions.update).toHaveBeenCalledTimes(2);
    const [, retour, opts] = w.stripe.subscriptions.update.mock.calls[1];
    expect(retour.items).toEqual([{ id: 'si_1', price: 'price_box_monthly' }]);
    expect(retour.proration_behavior).toBe('none');
    expect(opts.idempotencyKey).toBe('box-plan:retour:sub_1:price_coach_monthly:price_box_monthly:1');
    expect(w.m.sub.items.data[0].price.id).toBe('price_box_monthly');
  });
});

describe('situation 3 — abonnement Stripe actif', () => {
  it('monter : prix changé tout de suite AVEC facture de prorata, sans changement si le paiement échoue', async () => {
    const w = monde({ ligne: avecStripe('coach'), sub: abonnement('coach_monthly') });
    expect(await changeBoxPlan(w.deps, BOX, 'box')).toEqual({ ok: true, mode: 'immediat', plan: 'box' });
    const [, params, opts] = w.stripe.subscriptions.update.mock.calls[0];
    expect(params).toEqual({
      items: [{ id: 'si_1', price: 'price_box_monthly' }],
      proration_behavior: 'always_invoice', payment_behavior: 'error_if_incomplete',
      metadata: { [RANG_KEY]: '1' },
    });
    expect(opts.idempotencyKey).toBe('box-plan:prix:sub_1:price_coach_monthly:price_box_monthly:0');
    expect(w.ecritures).toEqual([{ plan: 'box' }]);
    expect(w.supabase.rpc).not.toHaveBeenCalled();
    expect(w.stripe.subscriptionSchedules.create).not.toHaveBeenCalled();
  });

  it('monter, période annuelle conservée : Coach annuel → Coach+ annuel', async () => {
    const w = monde({ ligne: avecStripe('coach'), sub: abonnement('coach_annual') });
    await changeBoxPlan(w.deps, BOX, 'coach_plus');
    expect(w.stripe.subscriptions.update.mock.calls[0][1].items[0].price).toBe('price_coach_plus_annual');
  });

  it('monter, paiement refusé : 402 au message clair, plan inchangé en base', async () => {
    const w = monde({ ligne: avecStripe('coach'), sub: abonnement('coach_monthly') });
    w.stripe.subscriptions.update.mockRejectedValue(Object.assign(new Error('Your card was declined.'), { type: 'StripeCardError', code: 'card_declined', statusCode: 402 }));
    const r: any = await changeBoxPlan(w.deps, BOX, 'box');
    expect(r).toEqual({ ok: false, status: 402, code: 'PAIEMENT_REFUSE', message: PLAN_CHANGE_MESSAGES.PAIEMENT_REFUSE });
    expect(w.ecritures).toEqual([]);
  });

  it('monter, autre erreur Stripe : elle remonte, rien n’est écrit', async () => {
    const w = monde({ ligne: avecStripe('coach'), sub: abonnement('coach_monthly') });
    w.stripe.subscriptions.update.mockRejectedValue(Object.assign(new Error('boom'), { type: 'StripeAPIError', statusCode: 500 }));
    await expect(changeBoxPlan(w.deps, BOX, 'box')).rejects.toThrow('boom');
    expect(w.ecritures).toEqual([]);
  });

  it('monter annule d’abord la descente programmée', async () => {
    const w = monde({ ligne: avecStripe('coach_plus'), sub: abonnement('coach_plus_monthly', { schedule: 'sched_1' }), sched: echeancier() });
    expect(await changeBoxPlan(w.deps, BOX, 'box')).toEqual({ ok: true, mode: 'immediat', plan: 'box' });
    expect(w.stripe.subscriptionSchedules.release).toHaveBeenCalledWith('sched_1', {}, { idempotencyKey: 'box-plan:relache:sched_1:avant-box' });
    const ordre = [w.stripe.subscriptionSchedules.release.mock.invocationCallOrder[0], w.stripe.subscriptions.update.mock.invocationCallOrder[0]];
    expect(ordre[0]).toBeLessThan(ordre[1]);
  });

  it('descendre, l’existant tient : bascule programmée à la fin de la période, sans prorata, plan NON écrit', async () => {
    const w = monde({ ligne: avecStripe('box'), sub: abonnement('box_annual') });
    expect(await changeBoxPlan(w.deps, BOX, 'coach_plus')).toEqual({
      ok: true, mode: 'programme', plan: 'coach_plus', effective_at: new Date(PERIODE_FIN * 1000).toISOString(),
    });
    expect(w.supabase.rpc).toHaveBeenCalledWith('get_refus_changement_plan', { p_box_id: BOX, p_plan_cible: 'coach_plus' });
    expect(w.stripe.subscriptionSchedules.create).toHaveBeenCalledWith(
      { from_subscription: 'sub_1' },
      { idempotencyKey: 'box-plan:echeancier:sub_1:price_box_annual:price_coach_plus_annual:0:aucun' },
    );
    const [id, params, opts] = w.stripe.subscriptionSchedules.update.mock.calls[0];
    expect(id).toBe('sched_1');
    expect(params).toEqual({
      end_behavior: 'release', proration_behavior: 'none',
      metadata: { [SCHEDULE_MARK]: '1', box_id: BOX, plan_cible: 'coach_plus' },
      phases: [
        { start_date: 1_797_000_000, end_date: PERIODE_FIN, items: [{ price: 'price_box_annual', quantity: 1 }], proration_behavior: 'none' },
        { items: [{ price: 'price_coach_plus_annual', quantity: 1 }], duration: { interval: 'year', interval_count: 1 }, proration_behavior: 'none' },
      ],
    });
    expect(opts.idempotencyKey).toBe('box-plan:phases:sched_1:1797000000:aucun:coach_plus');
    expect(w.stripe.subscriptions.update).not.toHaveBeenCalled();
    expect(w.ecritures).toEqual([]);
  });

  it('descendre, blocages : refus avec la liste, aucun appel Stripe', async () => {
    const w = monde({ ligne: avecStripe('box'), sub: abonnement('box_monthly'), refusBase: REFUS });
    const r: any = await changeBoxPlan(w.deps, BOX, 'coach');
    expect(r.code).toBe('PLAN_DESCENTE');
    expect(r.refus.blocages).toHaveLength(1);
    expect(appelsStripe(w.stripe)).toBe(0);
    expect(w.stripe.prices.list).not.toHaveBeenCalled();
  });

  it('descendre alors qu’une descente est déjà programmée : le même échéancier est repris, pas recréé', async () => {
    const w = monde({ ligne: avecStripe('box'), sub: abonnement('box_monthly', { schedule: 'sched_1' }), sched: echeancier() });
    const r: any = await changeBoxPlan(w.deps, BOX, 'coach_plus');
    expect(r.mode).toBe('programme');
    expect(w.stripe.subscriptionSchedules.create).not.toHaveBeenCalled();
    expect(w.stripe.subscriptionSchedules.update.mock.calls[0][1].metadata.plan_cible).toBe('coach_plus');
    expect(w.stripe.subscriptionSchedules.update.mock.calls[0][2].idempotencyKey).toBe('box-plan:phases:sched_1:1797000000:coach:coach_plus');
  });

  it('échéancier rejoué par Stripe mais relâché depuis : un nouveau est créé', async () => {
    const w = monde({ ligne: avecStripe('box'), sub: abonnement('box_monthly') });
    let n = 0;
    w.stripe.subscriptionSchedules.create.mockImplementation(async () => { n += 1; w.m.sched = echeancier({ id: `sched_${n}`, metadata: {}, status: n === 1 ? 'released' : 'active' }); return w.m.sched; });
    await changeBoxPlan(w.deps, BOX, 'coach');
    expect(w.stripe.subscriptionSchedules.create).toHaveBeenCalledTimes(2);
    expect(w.stripe.subscriptionSchedules.create.mock.calls[1][1].idempotencyKey).toBe('box-plan:echeancier:sub_1:price_box_monthly:price_coach_monthly:0:apres-sched_1');
    expect(w.stripe.subscriptionSchedules.update.mock.calls[0][0]).toBe('sched_2');
  });

  it('phase visée : une période de l’abonnement (un mois en mensuel), jamais `iterations` (refusé par l’API de la plateforme)', async () => {
    const w = monde({ ligne: avecStripe('box'), sub: abonnement('box_monthly') });
    await changeBoxPlan(w.deps, BOX, 'coach');
    const phase = w.stripe.subscriptionSchedules.update.mock.calls[0][1].phases[1];
    expect(phase.duration).toEqual({ interval: 'month', interval_count: 1 });
    expect(phase).not.toHaveProperty('iterations');
  });

  it('échec de la pose des phases : l’échéancier que nous venons de créer est relâché', async () => {
    const w = monde({ ligne: avecStripe('box'), sub: abonnement('box_monthly') });
    w.stripe.subscriptionSchedules.update.mockRejectedValue(new Error('phases refusées'));
    await expect(changeBoxPlan(w.deps, BOX, 'coach')).rejects.toThrow('phases refusées');
    expect(w.stripe.subscriptionSchedules.release).toHaveBeenCalledWith('sched_1', {}, expect.anything());
  });

  it('même état, même choix : mêmes clés d’idempotence (rejouable), sans heure', async () => {
    const cles = async () => {
      const w = monde({ ligne: avecStripe('box'), sub: abonnement('box_monthly') });
      await changeBoxPlan(w.deps, BOX, 'coach');
      return [w.stripe.subscriptionSchedules.create.mock.calls[0][1].idempotencyKey, w.stripe.subscriptionSchedules.update.mock.calls[0][2].idempotencyKey];
    };
    const a = await cles();
    jest.useFakeTimers().setSystemTime(new Date('2030-01-01T00:00:00Z'));
    const b = await cles();
    jest.useRealTimers();
    expect(b).toEqual(a);
  });

  it('après un aller-retour de prix, le rang a avancé : la clé du même changement diffère', async () => {
    const w = monde({ ligne: avecStripe('coach'), sub: abonnement('coach_monthly', { metadata: { [RANG_KEY]: '2' } }) });
    await changeBoxPlan(w.deps, BOX, 'box');
    expect(w.stripe.subscriptions.update.mock.calls[0][2].idempotencyKey).toBe('box-plan:prix:sub_1:price_coach_monthly:price_box_monthly:2');
    expect(w.stripe.subscriptions.update.mock.calls[0][1].metadata[RANG_KEY]).toBe('3');
  });
});

describe('état lu chez Stripe', () => {
  it('descente programmée : affichée avec sa date et son plan', async () => {
    const w = monde({ ligne: avecStripe('box'), sub: abonnement('box_monthly', { schedule: 'sched_1' }), sched: echeancier() });
    const { state } = await readBoxPlanContext(w.deps, BOX);
    expect(state).toEqual({
      plan: 'box', period: 'monthly', montantCents: null, situation: 'stripe_actif', refus: null,
      programmee: { plan: 'coach', at: new Date(PERIODE_FIN * 1000).toISOString() },
    });
    expect(appelsStripe(w.stripe)).toBe(0);
  });

  it('après la bascule (échéancier encore vivant, prix déjà au plan visé) : plus rien de programmé', async () => {
    const w = monde({ ligne: avecStripe('coach'), sub: abonnement('coach_monthly', { schedule: 'sched_1' }), sched: echeancier() });
    const { state, schedule } = await readBoxPlanContext(w.deps, BOX);
    expect(state.programmee).toBeNull();
    expect(state.refus).toBeNull();
    expect(state.situation).toBe('stripe_actif');
    // L'échéancier reste connu : une montée le relâche avant de changer le prix.
    expect(schedule?.id).toBe('sched_1');
    await changeBoxPlan(w.deps, BOX, 'box');
    expect(w.stripe.subscriptionSchedules.release).toHaveBeenCalledWith('sched_1', {}, expect.anything());
  });

  it('échéancier relâché ou terminé : plus rien de programmé', async () => {
    const w = monde({ ligne: avecStripe('box'), sub: abonnement('box_monthly', { schedule: 'sched_1' }), sched: echeancier({ status: 'released' }) });
    expect((await readBoxPlanContext(w.deps, BOX)).state.programmee).toBeNull();
  });

  it('sans abonnement Stripe : situation 1, aucune lecture Stripe', async () => {
    const w = monde({ ligne: ligne('coach') });
    expect((await readBoxPlanContext(w.deps, BOX)).state).toEqual({ plan: 'coach', period: null, montantCents: null, situation: 'sans_stripe', refus: null, programmee: null });
    expect(w.stripe.subscriptions.retrieve).not.toHaveBeenCalled();
  });
});

describe('annuler une descente programmée', () => {
  it('la nôtre : relâchée', async () => {
    const w = monde({ ligne: avecStripe('box'), sub: abonnement('box_monthly', { schedule: 'sched_1' }), sched: echeancier() });
    expect(await cancelScheduledDescent(w.deps, BOX)).toEqual({ ok: true, annulee: true });
    expect(w.stripe.subscriptionSchedules.release).toHaveBeenCalledWith('sched_1', {}, { idempotencyKey: 'box-plan:relache:sched_1:annulation-coach' });
    expect(w.ecritures).toEqual([]);
  });

  it('rien de programmé : rien n’est fait (rejouable)', async () => {
    const w = monde({ ligne: avecStripe('box'), sub: abonnement('box_monthly') });
    expect(await cancelScheduledDescent(w.deps, BOX)).toEqual({ ok: true, annulee: false });
    expect(w.stripe.subscriptionSchedules.release).not.toHaveBeenCalled();
  });

  it('échéancier étranger : refus, on n’y touche pas', async () => {
    const w = monde({ ligne: avecStripe('box'), sub: abonnement('box_monthly', { schedule: 'sched_x' }), sched: echeancier({ metadata: {} }) });
    expect(((await cancelScheduledDescent(w.deps, BOX)) as any).code).toBe('ECHEANCIER_ETRANGER');
    expect(w.stripe.subscriptionSchedules.release).not.toHaveBeenCalled();
  });

  it('la relâche échoue et l’échéancier est toujours vivant : l’erreur remonte', async () => {
    const w = monde({ ligne: avecStripe('box'), sub: abonnement('box_monthly', { schedule: 'sched_1' }), sched: echeancier() });
    w.stripe.subscriptionSchedules.release.mockRejectedValue(new Error('stripe down'));
    await expect(cancelScheduledDescent(w.deps, BOX)).rejects.toThrow('stripe down');
  });

  it('déjà relâché entre-temps : l’erreur de Stripe est absorbée', async () => {
    const w = monde({ ligne: avecStripe('box'), sub: abonnement('box_monthly', { schedule: 'sched_1' }), sched: echeancier() });
    w.stripe.subscriptionSchedules.release.mockImplementation(async () => { w.m.sched = { ...w.m.sched, status: 'released' }; throw new Error('already released'); });
    expect(await cancelScheduledDescent(w.deps, BOX)).toEqual({ ok: true, annulee: true });
  });
});

describe('remettreAncienPrix — refus PLAN_DESCENTE à la bascule', () => {
  it('le plan en base (box) reste : Stripe est remis sur son prix, même période, sans prorata', async () => {
    const w = monde({ ligne: { plan: 'box' }, sub: abonnement('coach_annual', { schedule: 'sched_1', metadata: { [RANG_KEY]: '4' } }), sched: echeancier() });
    const r = await remettreAncienPrix(w.deps, w.m.sub);
    expect(r).toEqual({ plan_remis: 'box', plan_vise: 'coach' });
    expect(w.stripe.subscriptionSchedules.release).toHaveBeenCalledWith('sched_1', {}, { idempotencyKey: 'box-plan:relache:sched_1:retour-box' });
    const [id, params, opts] = w.stripe.subscriptions.update.mock.calls[0];
    expect(id).toBe('sub_1');
    expect(params).toEqual({ items: [{ id: 'si_1', price: 'price_box_annual' }], proration_behavior: 'none', metadata: { [RANG_KEY]: '5' } });
    expect(opts.idempotencyKey).toBe('box-plan:retour:sub_1:price_coach_annual:price_box_annual:4');
  });

  it('pas de boucle : l’événement de la remise (prix du plan en base) ne rappelle pas Stripe', async () => {
    const w = monde({ ligne: { plan: 'box' }, sub: abonnement('box_annual') });
    expect(await remettreAncienPrix(w.deps, w.m.sub)).toBeNull();
    expect(appelsStripe(w.stripe)).toBe(0);
  });

  it('événement en retard : Stripe est déjà sur le prix du plan en base, rien n’est refait', async () => {
    const w = monde({ ligne: { plan: 'box' }, sub: abonnement('box_monthly') });
    expect(await remettreAncienPrix(w.deps, abonnement('coach_monthly'))).toBeNull();
    expect(w.stripe.subscriptions.update).not.toHaveBeenCalled();
  });

  it('le plan en base est déjà celui du prix reçu : Stripe n’est même pas relu', async () => {
    const w = monde({ ligne: { plan: 'coach' }, sub: abonnement('box_monthly') });
    expect(await remettreAncienPrix(w.deps, abonnement('coach_monthly'))).toBeNull();
    expect(w.stripe.subscriptions.retrieve).not.toHaveBeenCalled();
    expect(appelsStripe(w.stripe)).toBe(0);
  });

  it('prix inconnu ou ligne introuvable : rien', async () => {
    const w = monde({ ligne: null, sub: abonnement('coach_monthly') });
    expect(await remettreAncienPrix(w.deps, w.m.sub)).toBeNull();
    const w2 = monde({ ligne: { plan: 'box' }, sub: abonnement('autre_produit') });
    expect(await remettreAncienPrix(w2.deps, w2.m.sub)).toBeNull();
    expect(appelsStripe(w.stripe) + appelsStripe(w2.stripe)).toBe(0);
  });
});
