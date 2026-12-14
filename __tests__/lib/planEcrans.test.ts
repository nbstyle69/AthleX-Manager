// #482, lot 5 PR 4 — branchements des écrans sur le plan de la box, lus dans la
// source : menus, garde des pages, bandeau du plan, bandeaux de limite.

import fs from 'fs';

const lire = (p: string) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

describe('garde des pages par plan', () => {
  it.each([
    ['plans', '/plans'], ['subscribers', '/subscribers'], ['tournaments', '/tournaments'],
  ])('%s : garde gérant, puis garde du plan autour de la page', (dossier, page) => {
    const s = lire(`app/(dashboard)/${dossier}/layout.tsx`);
    expect(s).toContain('await requireOwnerAdminRoute();');
    expect(s).toContain(`<PlanGate page="${page}">`);
    expect(s.indexOf('requireOwnerAdminRoute()')).toBeLessThan(s.indexOf('<PlanGate'));
  });

  it('l’écran « Non inclus dans ton plan » : plan requis et lien vers Changer de plan', () => {
    const s = lire('components/plan/PlanGate.tsx');
    expect(s).toContain('const refus = await planRouteRefus(page);');
    expect(s).toContain('if (!refus) return <>{children}</>;');
    expect(s).toContain('Non inclus dans ton plan');
    expect(s).toContain('PLANS[refus.requis].label');
    expect(s).toContain('href="/settings/plan"');
    expect(s).toContain('Changer de plan');
  });

  it('la garde lit get_box_plan_droits pour la box active', () => {
    const s = lire('lib/authz/box-route.ts');
    expect(s).toContain("supabase.rpc('get_box_plan_droits', { p_box_id: box.id })");
    expect(s).toContain('return refusDePage(await getActiveBoxPlan(), page);');
  });
});

describe('menus', () => {
  it('le layout passe les pages non incluses à la barre latérale (source unique de la barre mobile)', () => {
    const s = lire('app/(dashboard)/layout.tsx');
    expect(s).toContain("supabase.rpc('get_box_plan_droits', { p_box_id: box.id })");
    expect(s).toContain('hiddenHrefs={pagesMasquees(boxPlan)}');
  });
  it('la barre latérale retire ces entrées, pour le gérant comme pour le coach', () => {
    const s = lire('components/layout/Sidebar.tsx');
    expect(s).toContain('items: g.items.filter(i => (isOwnerAdmin || COACH_HREFS.includes(i.href)) && !hiddenHrefs.includes(i.href))');
    // La barre mobile n'a pas de liste à elle.
    expect(lire('components/layout/MobileNavBar.tsx')).not.toMatch(/href: '\/(plans|subscribers|tournaments)'/);
  });
});

describe('bandeau du plan', () => {
  it('Réglages : le lien provisoire de la PR 3 a disparu', () => {
    const s = lire('app/(dashboard)/settings/page.tsx');
    expect(s).not.toContain('lien provisoire');
    expect(s).not.toContain('href="/settings/plan"');
  });
  it('le layout rend le bandeau avec le plan et l’usage', () => {
    const s = lire('app/(dashboard)/layout.tsx');
    expect(s).toContain('<PlanBanner');
    expect(s).toContain('usage={ligneUsage(boxPlan)}');
    expect(s).toContain("active={!showPaymentFailed && subStatus === 'active'}");
  });
  it('bouton « Gérer → » : Changer de plan dans Réglages', () => {
    const s = lire('components/plan/PlanBanner.tsx');
    expect(s).toContain("href={inSettings ? '/settings/plan' : `/pricing/manage?box_id=${boxId}`}");
    expect(s).toContain('Gérer →');
    expect(s).toContain('if (!active && !inSettings) return null;');
    expect(s).toContain("TTC par ${annuel ? 'an' : 'mois'}");
  });
  it('l’ancien « Plan Complet actif » n’est plus rendu', () => {
    const s = lire('components/TrialBanner.tsx');
    expect(s).not.toContain('Plan Complet actif');
    expect(s).toContain("if (status === 'active') return null;");
  });
});

describe('bandeaux de limite et éléments grisés', () => {
  it('Invitations : bandeau, formulaire et import grisés à la limite', () => {
    const s = lire('app/(dashboard)/invitations/page.tsx');
    expect(s).toContain('const bandeau = bandeauAthletes(boxPlan);');
    expect(s).toContain("const plein = bandeau?.niveau === 'atteinte';");
    expect(s).toContain('<PlanLimitBanner bandeau={bandeau} />');
    expect(s).toContain('<fieldset disabled={plein}');
    expect(s).toContain('<CsvImport boxId={boxId} plans={plans} onImported={load} onPlanRefus={rafraichirPlan} sansFormule={sansFormule} disabled={plein} />');
  });
  it('Invitations : sans comptoir (Coach, Coach+), paiement Stripe seulement', () => {
    const s = lire('app/(dashboard)/invitations/page.tsx');
    expect(s).toContain("const modes: ('box' | 'stripe')[] = sansComptoir ? ['stripe'] : ['box', 'stripe'];");
  });
  it('import CSV : boutons et fichier inactifs', () => {
    const s = lire('components/invitations/CsvImport.tsx');
    expect(s.match(/disabled=\{disabled\}/g)).toHaveLength(3);
  });
  it('Membres : bandeau et rôles grisés selon le plan', () => {
    const s = lire('app/(dashboard)/members/page.tsx');
    expect(s).toContain('<PlanLimitBanner bandeau={bandeauAthletes(boxPlan)} />');
    expect(s).toContain('const horsPlan = rolesHorsPlan(boxPlan, member.role);');
    expect(s).toContain('disabled={!!horsPlan[r.key]} title={horsPlan[r.key]}');
  });
  it('le bandeau ouvre Changer de plan', () => {
    expect(lire('components/plan/PlanLimitBanner.tsx')).toContain('href="/settings/plan"');
  });
  it('Formules : types hors plan grisés, codes promo réservés au plan Box', () => {
    expect(lire('components/plans/MembershipPlansSection.tsx')).toContain('disabled={!!formules && !formules.includes(o.v)}');
    const w = lire('components/plans/PlansWorkspace.tsx');
    expect(w).toContain('formules={boxPlan?.droits.formules ?? null}');
    expect(w).toContain('{(!boxPlan || boxPlan.droits.codes_promo) && <PromoCodesSection');
  });
  it('Tournois : seuls les formats du plan sont proposés', () => {
    const s = lire('app/(dashboard)/tournaments/new/page.tsx');
    expect(s).toContain('boxFormats.filter((f) => !boxPlan.droits.formats_tournoi.includes(f))');
    expect(s).toContain('const allowedFormats = boxFormats.filter((f) => !planLockedFormats.includes(f));');
  });
});
