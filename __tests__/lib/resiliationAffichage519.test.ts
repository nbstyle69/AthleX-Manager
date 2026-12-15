// #519 — affichage de la demande de résiliation anticipée.
// /compte : après l'envoi, formulaire fermé, bouton libéré, page rafraîchie ;
// demande en attente → l'état remplace le bouton. Abonnés : après un 409,
// la liste est rechargée et l'erreur reste affichée.
//
// Le projet n'a ni jsdom ni moteur de rendu interactif : un banc de hooks
// minimal (état par position, effets une fois) exécute les vrais composants et
// leurs vrais gestionnaires de clic, sans rendre les composants enfants.

jest.mock('react', () => {
  const R = jest.requireActual(require('path').join(process.cwd(), 'node_modules', 'react', 'index.js'));
  const h = ((globalThis as any).__h519 = { slots: [] as unknown[], i: 0, effects: [] as Array<() => void> });
  const slot = (init: () => unknown) => { const k = h.i++; if (!(k in h.slots)) h.slots[k] = init(); return k; };
  const call = (f: unknown, a?: unknown) => (typeof f === 'function' ? (f as (x: unknown) => unknown)(a) : f);
  return {
    ...R,
    useState: (init: unknown) => {
      const k = slot(() => call(init));
      return [h.slots[k], (v: unknown) => { h.slots[k] = call(v, h.slots[k]); }];
    },
    useCallback: (fn: unknown) => h.slots[slot(() => fn)],
    useMemo: (fn: () => unknown) => h.slots[slot(fn)],
    useRef: (v: unknown) => h.slots[slot(() => ({ current: v }))],
    useEffect: (fn: () => void) => {
      const k = slot(() => ({ ran: false }));
      const s = h.slots[k] as { ran: boolean };
      if (!s.ran) { s.ran = true; h.effects.push(fn); }
    },
  };
});
jest.mock('@/components/ui/confirm-dialog', () => ({
  // La boîte de confirmation est acceptée d'office : on garde la promesse de `run`.
  useConfirmDialog: () => ({
    dialog: null,
    ask: (o: { run: (note?: string) => Promise<void> }) => { (globalThis as any).__h519.pending = o.run(); },
    inform: jest.fn(),
  }),
}));
jest.mock('next/navigation', () => ({
  useRouter: () => (globalThis as any).__h519.router,
  redirect: (u: string) => { throw new Error(`redirect ${u}`); },
}));
jest.mock('@/lib/supabase/client', () => {
  const h = () => (globalThis as any).__h519;
  const chain = (t: string) => {
    const c: any = {};
    for (const m of ['select', 'eq', 'in', 'order', 'limit']) c[m] = () => c;
    c.then = (res: any, rej: any) => Promise.resolve({
      data: t === 'membership_cancellation_requests' ? h().reqs : [], error: null,
    }).then(res, rej);
    return c;
  };
  const db = {
    auth: { getUser: async () => ({ data: { user: { id: 'gerant' } } }) },
    rpc: async () => ({ data: [], error: null }),
    from: (t: string) => { h().from.push(t); return chain(t); },
  };
  return { createClient: () => db };
});
jest.mock('@/lib/getMyBox', () => ({ getMyBox: async () => ({ id: 'box', name: 'AthleX Fitness', my_role: 'owner' }) }));
jest.mock('@/lib/memberEmails', () => ({ getMemberEmails: async () => new Map() }));
// La vraie page /compte : sessions et lectures simulées.
jest.mock('@/lib/membership/overview', () => ({ readOverview: jest.fn(async () => (globalThis as any).__h519.overview) }));
jest.mock('@/lib/membership/server', () => ({
  ...jest.requireActual('@/lib/membership/server'),
  getConnectStripe: () => ({}),
}));
jest.mock('@/lib/supabase/server', () => {
  const h = () => (globalThis as any).__h519;
  const chain = (data: unknown) => {
    const c: any = {};
    ['select', 'eq', 'order'].forEach((m) => (c[m] = () => c));
    c.maybeSingle = async () => ({ data });
    c.then = (r: any) => Promise.resolve({ data: [] }).then(r);
    return c;
  };
  const client = {
    rpc: async (fn: string) => ({ data: fn === 'get_my_membership_billing' ? h().billing : [], error: null }),
    from: (t: string) => chain(t === 'membership_plans' ? { name: 'Mensuel engagé', price_cents: 4900, is_active: true, plan_type: 'subscription' } : null),
  };
  // Clé serveur : seule la table des demandes répond, filtres relevés.
  const service = {
    from: (t: string) => {
      const filtres: Record<string, unknown> = {};
      const c: any = {
        select: () => c,
        eq: (k: string, v: unknown) => { filtres[k] = v; return c; },
        maybeSingle: async () => {
          h().serviceReads.push({ t, filtres });
          const row = h().pendingRow as { box_id: string; member_id: string; status: string; created_at: string } | null;
          const ok = t === 'membership_cancellation_requests' && row
            && filtres.box_id === row.box_id && filtres.member_id === row.member_id && filtres.status === row.status;
          return { data: ok ? { created_at: row.created_at } : null, error: null };
        },
      };
      return c;
    },
  };
  return {
    getServerUser: async () => ({ id: 'membre-42', email: 'membre@b.com' }),
    createClient: async () => client,
    createServiceClient: () => service,
    getAdminBoxes: async () => [],
    getMyDestination: async () => ({ destination: 'compte', box_id: null, box_role: null }),
  };
});

import React from 'react';
(globalThis as unknown as { React: typeof React }).React = React;
import ManageSubscription from '@/app/compte/ManageSubscription';
import SubscribersPage from '@/app/(dashboard)/subscribers/page';
import AccountPage from '@/app/compte/page';
import type { MembershipOverview } from '@/lib/membership/screens';

type El = { type: unknown; props: Record<string, any> };
const H = () => (globalThis as any).__h519;
const isEl = (n: unknown): n is El => !!n && typeof n === 'object' && 'props' in (n as object);

function render<P>(C: (p: P) => unknown, props: P) {
  const h = H();
  h.i = 0;
  const tree = C(props);
  const effects = h.effects.splice(0);
  effects.forEach((f: () => void) => f());
  return tree;
}
function text(n: unknown): string {
  if (n == null || typeof n === 'boolean') return '';
  if (typeof n === 'string' || typeof n === 'number') return String(n);
  if (Array.isArray(n)) return n.map(text).join('');
  return isEl(n) ? text(n.props.children) : '';
}
function all(n: unknown, ok: (e: El) => boolean, out: El[] = []): El[] {
  if (Array.isArray(n)) n.forEach((c) => all(c, ok, out));
  else if (isEl(n)) { if (ok(n)) out.push(n); all(n.props.children, ok, out); }
  return out;
}
const button = (tree: unknown, label: string) =>
  all(tree, (e) => e.type === 'button' && text(e).includes(label))[0] ?? null;
const flush = () => new Promise((r) => setTimeout(r, 0));

function respond(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

beforeEach(() => {
  Object.assign(H(), {
    slots: [], i: 0, effects: [], pending: null, from: [], reqs: [], serviceReads: [],
    router: { refresh: jest.fn(), push: jest.fn() },
  });
});

// ── /compte : la carte Abonnement ──────────────────────────────────────────
const OVERVIEW: MembershipOverview = {
  box: { id: 'box', name: 'AthleX Fitness' },
  plan: { id: 'p49', name: 'Mensuel engagé', description: null },
  price_cents: 4900, status: 'active', mode: 'online',
  next_billing_at: '2027-01-01T09:00:00Z', payment_method: 'Carte •••• 4242',
  scheduled_change: null, pending_request: null, available_plans: [],
  block_reason: null, unpaid_invoice_url: null,
};
const carte = (extra: Record<string, unknown> = {}) => ({
  overview: OVERVIEW, boxId: 'box', commitmentEndDate: '2027-06-30', paused: false, pauseResumesAt: null, ...extra,
});
const NOTICE = 'Demande de résiliation envoyée le 15 décembre 2026 : en attente de la réponse de ta box.';

describe('/compte — envoi de la demande de résiliation', () => {
  it('succès : formulaire fermé, message vert gardé, bouton libéré, page rafraîchie', async () => {
    global.fetch = jest.fn(async () => respond(200, { ok: true })) as any;
    const props = carte();
    button(render(ManageSubscription, props), 'Demander une résiliation')!.props.onClick();
    const envoyer = button(render(ManageSubscription, props), 'Envoyer la demande');
    expect(envoyer).not.toBeNull();

    await envoyer!.props.onClick();
    const apres = render(ManageSubscription, props);
    expect(button(apres, 'Envoyer la demande')).toBeNull();
    expect(text(apres)).toContain('Ta demande de résiliation a été envoyée à ta box.');
    expect(H().router.refresh).toHaveBeenCalledTimes(1);
    expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe('/api/cancellation-request');

    // Le chargement est bien retombé : rouvert, le bouton n'est ni grisé ni en rotation.
    button(apres, 'Demander une résiliation')!.props.onClick();
    const rouvert = button(render(ManageSubscription, props), 'Envoyer la demande')!;
    expect(rouvert.props.disabled).toBe(false);
  });
});

describe('/compte — demande en attente', () => {
  it('le bouton laisse place à la ligne d’état datée (heure de Paris)', () => {
    const t = render(ManageSubscription, carte({ cancellationRequestPending: { created_at: '2026-12-14T23:30:00Z' } }));
    expect(button(t, 'Demander une résiliation')).toBeNull();
    const notice = all(t, (e) => e.props['data-testid'] === 'resiliation-en-attente')[0];
    expect(text(notice).trim()).toBe(NOTICE);
    expect(notice.props.className).toContain('text-amber-400');
  });

  it('sans demande : le bouton est là, pas de ligne d’état', () => {
    const t = render(ManageSubscription, carte({ cancellationRequestPending: null }));
    expect(button(t, 'Demander une résiliation')).not.toBeNull();
    expect(text(t)).not.toContain('en attente de la réponse de ta box');
  });

  it('la page lit la demande en attente du membre, dans sa box, à la clé serveur', async () => {
    Object.assign(H(), {
      overview: OVERVIEW,
      billing: [{
        id: 'bm', box_id: 'box', status: 'active', joined_at: '2026-09-01T00:00:00Z', plan_id: 'p49',
        subscription_status: 'active', subscription_current_period_end: '2027-01-01T09:00:00Z',
        subscription_cancel_at_period_end: false, subscription_paused: false, pause_resumes_at: null,
        commitment_end_date: '2027-06-30', amount_cents: 4900, past_due_since: null,
        has_stripe_subscription: true, cash_access_until: null, box_sells_online: true,
      }],
      pendingRow: { box_id: 'box', member_id: 'membre-42', status: 'pending', created_at: '2026-12-14T23:30:00Z' },
    });
    const carteDe = async () => all(await AccountPage(), (e) => e.type === ManageSubscription)[0];
    expect((await carteDe()).props.cancellationRequestPending).toEqual({ created_at: '2026-12-14T23:30:00Z' });
    expect(H().serviceReads).toEqual([{ t: 'membership_cancellation_requests', filtres: { box_id: 'box', member_id: 'membre-42', status: 'pending' } }]);

    H().pendingRow = null;
    expect((await carteDe()).props.cancellationRequestPending).toBeNull();
  });
});

// ── Manager, page Abonnés : réponse du gérant ──────────────────────────────
describe('Abonnés — demande déjà traitée (409)', () => {
  it('la liste est rechargée en silence, la ligne disparaît, l’erreur reste', async () => {
    H().reqs = [{
      id: 'req-1', reason_type: 'moving', message: null, document_path: null, status: 'pending',
      created_at: '2026-12-14T10:00:00Z', requester: { username: 'lea' },
    }];
    global.fetch = jest.fn(async (url: string) => {
      if (url === '/api/cancellation-request/review') return respond(409, { error: 'Cette demande a déjà été traitée.' });
      if (url.startsWith('/api/members/counter-access')) return respond(200, { box: null, members: [] });
      return respond(200, { invoices: {} });
    }) as any;
    const loads = () => H().from.filter((t: string) => t === 'membership_cancellation_requests').length;

    render(SubscribersPage, {});
    await flush();
    const avant = render(SubscribersPage, {});
    expect(loads()).toBe(1);
    const approuver = button(avant, 'Approuver');
    expect(approuver).not.toBeNull();

    H().reqs = []; // traitée ailleurs entre-temps
    approuver!.props.onClick();
    await H().pending;
    await flush();
    const apres = render(SubscribersPage, {});

    expect(loads()).toBe(2);
    expect(text(apres)).toContain('Cette demande a déjà été traitée.');
    expect(button(apres, 'Approuver')).toBeNull();
    expect(text(apres)).not.toContain('Demandes de résiliation');
  });
});
