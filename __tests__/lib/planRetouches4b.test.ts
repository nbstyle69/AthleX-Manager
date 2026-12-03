// #482, lot 5 PR 4b — retouches d'apparence : formulaire d'invitation en plan
// Coach (ni formule, ni mode de paiement, ni échéance), pastille du menu au nom
// du plan, bandeau de limite rechargé après un refus de plan à l'import CSV.

import fs from 'fs';
import { parseBoxPlan, pastillePlan, sansFormules, type BoxPlan } from '@/lib/planDroits';

const lire = (p: string) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

const FORMULES = { coach: [], coach_plus: ['subscription'], box: ['subscription', 'drop_in', 'pack', 'trial'] };
const plan = (id: keyof typeof FORMULES): BoxPlan =>
  parseBoxPlan({ plan: id, droits: { formules: FORMULES[id] }, usage: { athletes: 0, coachs: 1 } })!;

describe('sansFormules', () => {
  it('Coach : oui ; Coach+ et Box : non ; plan illisible : non (rien ne change)', () => {
    expect(sansFormules(plan('coach'))).toBe(true);
    expect(sansFormules(plan('coach_plus'))).toBe(false);
    expect(sansFormules(plan('box'))).toBe(false);
    expect(sansFormules(null)).toBe(false);
  });
});

describe('formulaire d’invitation', () => {
  const s = lire('app/(dashboard)/invitations/page.tsx');
  const form = s.slice(s.indexOf('<form onSubmit={create}'), s.indexOf('</form>'));

  it('le plan vient de get_box_plan_droits (useBoxPlan), pas d’un réglage local', () => {
    expect(s).toContain('const sansFormule = sansFormules(boxPlan);');
  });

  it('plan sans formules : formule, mode de paiement, échéance et leurs textes d’aide sont dans le bloc masqué', () => {
    const debut = form.indexOf('{!sansFormule && (<>');
    const fin = form.indexOf('</>)}');
    expect(debut).toBeGreaterThan(-1);
    expect(fin).toBeGreaterThan(debut);
    const masque = form.slice(debut, fin);
    for (const texte of [
      '<option value="">Sans formule</option>',
      "'Encaissement box' : 'Paiement Stripe'",
      'Paiement déjà encaissé',
      'Le membre créera son compte puis paiera par Stripe.',
      'Prochaine échéance (facultatif)',
      'Pour un adhérent qui paie encore son ancienne salle',
    ]) {
      expect(masque).toContain(texte);
      // … et nulle part ailleurs dans le formulaire.
      expect(form.split(texte)).toHaveLength(2);
    }
  });

  it('prénom, nom, e-mail et bouton restent hors du bloc masqué', () => {
    const debut = form.indexOf('{!sansFormule && (<>');
    const fin = form.indexOf('</>)}');
    expect(form.indexOf('placeholder="E-mail"')).toBeLessThan(debut);
    expect(form.indexOf('placeholder="Prénom"')).toBeLessThan(debut);
    expect(form.indexOf('Créer l’invitation')).toBeGreaterThan(fin);
  });

  it('plan sans formules : l’invitation part sans formule ni échéance, quoi que le formulaire ait gardé', () => {
    expect(s).toContain('p_plan_id: sansFormule ? null : planId || null,');
    expect(s).toContain("p_next_due_date: !sansFormule && paymentMode === 'stripe' ? dueDate || null : null,");
  });
});

describe('pastille du menu et du haut de page', () => {
  it('essai : libellé d’avant (« Essai »), quel que soit le plan', () => {
    expect(pastillePlan('trial', plan('coach'))).toBeNull();
    expect(pastillePlan('trial', plan('box'))).toBeNull();
  });

  it('hors essai : le nom du plan de la box', () => {
    expect(pastillePlan('complete', plan('coach'))).toBe('Coach');
    expect(pastillePlan('complete', plan('coach_plus'))).toBe('Coach+');
    expect(pastillePlan('complete', plan('box'))).toBe('Box');
  });

  it('box offerte (palier quelconque, hors essai) : le nom du plan aussi', () => {
    expect(pastillePlan('offert', plan('coach_plus'))).toBe('Coach+');
    expect(pastillePlan('multi', plan('box'))).toBe('Box');
  });

  it('plan illisible, ou aucune ligne d’abonnement : libellé d’avant', () => {
    expect(pastillePlan('complete', null)).toBeNull();
    expect(pastillePlan(undefined, plan('box'))).toBeNull();
    expect(pastillePlan(null, plan('box'))).toBeNull();
    expect(pastillePlan('', plan('box'))).toBeNull();
  });

  it('le layout calcule la pastille depuis plan_tier et le plan lu en base', () => {
    const s = lire('app/(dashboard)/layout.tsx');
    expect(s).toContain("box={{ name: box.name, plan: (sub?.plan_tier as string) ?? 'none', planName: pastillePlan(sub?.plan_tier as string | undefined, boxPlan) }}");
  });

  it('la barre latérale affiche le nom du plan s’il existe, sinon l’ancien libellé ; même pastille en haut de page', () => {
    const s = lire('components/layout/Sidebar.tsx');
    expect(s).toContain("const planLabel = box?.planName ?? PLAN_LABELS[box?.plan ?? ''] ?? 'Aucun plan';");
    expect(s).toContain("trial:    'Essai',");
    expect(s).toContain("complete: 'Complet',");
    // Une seule source pour les deux pastilles (barre latérale et barre mobile).
    expect(s.match(/<Badge className=\{planBadgeClass\}>\s*\{planLabel\}\s*<\/Badge>/g)).toHaveLength(2);
  });
});

describe('import CSV : refus de plan', () => {
  const s = lire('components/invitations/CsvImport.tsx');
  const refus = s.slice(s.indexOf('if (rpcError) {'), s.indexOf('setReport(data'));

  it('refus de plan : message en clair, puis le bandeau de limite se recharge', () => {
    expect(refus).toContain('const refusPlan = planRefusEnClair(rpcError);');
    expect(refus).toContain('setError(refusPlan ?? (');
    expect(refus).toContain('if (refusPlan) onPlanRefus?.();');
    expect(refus.indexOf('setError(refusPlan ??')).toBeLessThan(refus.indexOf('onPlanRefus?.()'));
  });

  it('un import réussi ne passe pas par là', () => {
    expect(s.split('onPlanRefus?.()')).toHaveLength(2);
  });

  it('la page branche le rechargement du plan sur l’import, comme sur le formulaire', () => {
    const p = lire('app/(dashboard)/invitations/page.tsx');
    expect(p).toContain('onPlanRefus={reloadPlan}');
    expect(p).toContain('if (message) { setError(message); reloadPlan(); return; }');
  });
});
