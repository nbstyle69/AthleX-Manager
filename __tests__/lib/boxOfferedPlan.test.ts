// Plan d'une box offerte (#482, lot 5 PR 6) + lectures de source de la PR 6.

import fs from 'fs';
import path from 'path';

jest.mock('@/lib/boxPlanChange', () => ({ ...jest.requireActual('@/lib/boxPlanChange'), ecrirePlan: jest.fn() }));

import { changeOfferedPlan } from '@/lib/boxOfferedPlan';
import { ecrirePlan } from '@/lib/boxPlanChange';

const mockEcrire = ecrirePlan as jest.Mock;
const BOX = 'box-1';
const SA = 'sa-1';
const REFUS = { code: 'PLAN_DESCENTE', plan_cible: 'coach', blocages: [{ code: 'formules', types: ['subscription'], compte: 1 }] };

function base(row: any, refus: any = null, erreurs: { select?: string; rpc?: string } = {}) {
  const c: any = {};
  for (const m of ['select', 'eq']) c[m] = jest.fn(() => c);
  c.maybeSingle = jest.fn(async () => ({ data: row, error: erreurs.select ? { message: erreurs.select } : null }));
  const rpc = jest.fn(async () => ({ data: refus, error: erreurs.rpc ? { message: erreurs.rpc } : null }));
  return { supabase: { from: jest.fn(() => c), rpc } as any, rpc, chaine: c };
}

let journal: jest.SpyInstance;
beforeEach(() => { mockEcrire.mockReset(); mockEcrire.mockResolvedValue(null); journal = jest.spyOn(console, 'info').mockImplementation(() => {}); });
afterEach(() => journal.mockRestore());

describe('plan d’une box offerte', () => {
  it('montée : écrite sans consulter les blocages, journalisée (auteur, ancien plan, nouveau plan)', async () => {
    const b = base({ plan: 'coach', billing_source: 'manual' });
    expect(await changeOfferedPlan(b.supabase, BOX, 'box', SA)).toEqual({ ok: true, plan: 'box', ancien: 'coach' });
    expect(b.chaine.eq).toHaveBeenCalledWith('box_id', BOX);
    expect(b.rpc).not.toHaveBeenCalled();
    expect(mockEcrire).toHaveBeenCalledWith(b.supabase, BOX, 'box');
    expect(journal).toHaveBeenCalledWith('box-plan-offert', JSON.stringify({ box_id: BOX, auteur: SA, ancien_plan: 'coach', nouveau_plan: 'box' }));
  });

  it('descente sans blocage : les blocages sont consultés AVANT l’écriture', async () => {
    const b = base({ plan: 'box', billing_source: 'manual' });
    const ordre: string[] = [];
    b.rpc.mockImplementation(async () => { ordre.push('refus'); return { data: null, error: null }; });
    mockEcrire.mockImplementation(async () => { ordre.push('ecriture'); return null; });
    expect((await changeOfferedPlan(b.supabase, BOX, 'coach_plus', SA)).ok).toBe(true);
    expect(b.rpc).toHaveBeenCalledWith('get_refus_changement_plan', { p_box_id: BOX, p_plan_cible: 'coach_plus' });
    expect(ordre).toEqual(['refus', 'ecriture']);
  });

  it('descente bloquée : 409 avec les blocages, rien n’est écrit ni journalisé', async () => {
    const b = base({ plan: 'box', billing_source: 'manual' }, REFUS);
    const r: any = await changeOfferedPlan(b.supabase, BOX, 'coach', SA);
    expect(r).toMatchObject({ ok: false, status: 409, code: 'PLAN_DESCENTE' });
    expect(r.refus.blocages).toEqual([expect.objectContaining({ code: 'formules', compte: 1 })]);
    expect(mockEcrire).not.toHaveBeenCalled();
    expect(journal).not.toHaveBeenCalled();
  });

  it.each([
    ['abonnée par Stripe', { plan: 'coach', billing_source: 'stripe' }, 409, 'BOX_NON_OFFERTE'],
    ['sans source de facturation', { plan: 'coach', billing_source: null }, 409, 'BOX_NON_OFFERTE'],
    ['sans ligne d’abonnement', null, 404, 'BOX_INTROUVABLE'],
    ['déjà sur ce plan', { plan: 'box', billing_source: 'manual' }, 409, 'MEME_PLAN'],
  ])('box %s : refus, rien n’est écrit', async (_n, row, status, code) => {
    const b = base(row);
    expect(await changeOfferedPlan(b.supabase, BOX, 'box', SA)).toMatchObject({ ok: false, status, code });
    expect(mockEcrire).not.toHaveBeenCalled();
    expect(b.rpc).not.toHaveBeenCalled();
    expect(journal).not.toHaveBeenCalled();
  });

  it('les déclencheurs de la base refusent encore : leur refus est rendu, rien n’est journalisé', async () => {
    const b = base({ plan: 'coach', billing_source: 'manual' });
    mockEcrire.mockResolvedValue({ ok: false, status: 409, code: 'PLAN_LIMITE', message: 'limite atteinte' });
    expect(await changeOfferedPlan(b.supabase, BOX, 'box', SA)).toEqual({ ok: false, status: 409, code: 'PLAN_LIMITE', message: 'limite atteinte' });
    expect(journal).not.toHaveBeenCalled();
  });

  it('lecture ou contrôle en panne : erreur, rien n’est écrit', async () => {
    await expect(changeOfferedPlan(base(null, null, { select: 'panne' }).supabase, BOX, 'box', SA)).rejects.toThrow('box_subscriptions.select: panne');
    const b = base({ plan: 'box', billing_source: 'manual' }, null, { rpc: 'panne' });
    await expect(changeOfferedPlan(b.supabase, BOX, 'coach', SA)).rejects.toThrow('get_refus_changement_plan: panne');
    expect(mockEcrire).not.toHaveBeenCalled();
  });
});

// ─── Lectures de source ──────────────────────────────────────────────────────

const lire = (...p: string[]) => fs.readFileSync(path.join(process.cwd(), ...p), 'utf8');

function fichiers(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) fichiers(p, out);
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

describe('PR 6 : câblage', () => {
  it('create-checkout applique le bon de la remise active à la souscription', () => {
    const src = lire('app', 'api', 'create-checkout', 'route.ts');
    expect(src).toContain('const bonRemise = await activeDiscountCoupon(supabase, box_id);');
    expect(src).toContain('...(bonRemise ? { discounts: [{ coupon: bonRemise }] } : {})');
  });

  it('la carte : 403 → rien n’est affiché ; contour du choix retenu en couleur de texte (AA en clair)', () => {
    const src = lire('components', 'admin', 'BoxDiscountBlock.tsx');
    expect(src).toContain("if (res.status === 403) { setLecture('interdit'); return; }");
    expect(src).toContain("if (lecture === 'interdit') return null;");
    expect(src).toContain("duration === d ? 'border-ax-accent-text'");
    expect(src).toContain("choix === p ? 'border-ax-accent-text");
  });

  it('le gérant ne voit rien : la carte et ses deux routes ne sont appelées que depuis /admin', () => {
    const racine = process.cwd();
    const appelants = ['app', 'components', 'lib', 'hooks'].filter((d) => fs.existsSync(path.join(racine, d)))
      .flatMap((d) => fichiers(path.join(racine, d)))
      .filter((f) => /BoxDiscountBlock|\/api\/admin\/boxes\/\$\{[^}]+\}\/(discount|plan)/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(racine, f).replace(/\\/g, '/'))
      .sort();
    expect(appelants).toEqual(['app/admin/boxes/[id]/page.tsx', 'components/admin/BoxDiscountBlock.tsx']);
    expect(lire('app', 'admin', 'boxes', '[id]', 'page.tsx')).toContain('<BoxDiscountBlock boxId={box.id} />');
  });

  it('descente programmée : les deux phases reprennent les remises de la phase en cours', () => {
    const src = lire('lib', 'boxPlanChange.ts');
    expect(src.match(/\.\.\.discounts/g)?.length).toBe(2);
  });
});
