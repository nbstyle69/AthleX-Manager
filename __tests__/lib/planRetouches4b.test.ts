// #482, lot 5 PR 4b — retouches d'apparence : formulaire d'invitation en plan
// Coach (ni formule, ni mode de paiement, ni échéance), pastille du menu au nom
// du plan, bandeau de limite rechargé après un refus de plan à l'import CSV.

import fs from 'fs';
import { parseBoxPlan, pastillePlan, sansFormules, type BoxPlan } from '@/lib/planDroits';
import { invitationCsvTemplate, parseInvitationsCsv } from '@/lib/invitationsCsv';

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
    expect(p).toContain('onPlanRefus={rafraichirPlan}');
    expect(p).toContain('if (message) { setError(message); rafraichirPlan(); return; }');
  });
});

// ── Seconde passe ────────────────────────────────────────────────────────────

describe('attente de la lecture du plan', () => {
  it('useBoxPlan dit quand la lecture a abouti, lisible ou non, et ne revient pas en arrière', () => {
    const s = lire('components/plan/PlanLimitBanner.tsx');
    expect(s).toContain('const [loaded, setLoaded] = useState(false);');
    expect(s).toMatch(/setPlan\(error \? null : parseBoxPlan\(data\)\);\n    setLoaded\(true\);/);
    expect(s.match(/setLoaded\(/g)).toHaveLength(1);
    expect(s).toContain('return { plan, loaded, reload };');
  });

  it('la page attend le plan avant d’afficher le formulaire : ni champs montrés puis retirés, ni formulaire incomplet', () => {
    const s = lire('app/(dashboard)/invitations/page.tsx');
    expect(s).toContain('const { plan: boxPlan, loaded: planLu, reload: reloadPlan } = useBoxPlan(boxId);');
    expect(s).toContain('if (loading || (!!boxId && !planLu)) {');
    // L'attente précède tout le rendu de la page (un seul écran d'attente, pas de saut).
    expect(s.indexOf('if (loading || (!!boxId && !planLu)) {')).toBeLessThan(s.indexOf('<form onSubmit={create}'));
    expect(s.indexOf('if (loading || (!!boxId && !planLu)) {')).toBeLessThan(s.indexOf('<h1 '));
  });
});

describe('plan sans formules : la page ne parle plus de formule', () => {
  const p = lire('app/(dashboard)/invitations/page.tsx');
  const c = lire('components/invitations/CsvImport.tsx');

  it('sous-titre : sans « avec sa formule » en Coach, inchangé ailleurs', () => {
    expect(p).toContain("Inscris un adhérent nominativement : il reçoit un lien personnel, choisit son pseudo et son mot de passe, et arrive dans ta box{sansFormule ? '.' : ' avec sa formule.'}");
  });

  it('invitations listées : ni « Sans formule », ni pastille de mode de paiement', () => {
    expect(p).toContain("{inv.email}{sansFormule ? '' : ` · ${planName(inv.plan_id)}`}</p>");
    expect(p).toContain("{!sansFormule && inv.payment_mode === 'stripe' && (");
    expect(p).toContain("element: `${who}${sansFormule ? '' : ` · ${planName(invitation.plan_id)}`}, valable jusqu’au");
    // planName n'est plus appelé ailleurs sans cette condition.
    expect(p.match(/planName\(/g)).toHaveLength(2);
  });

  it('import : le plan sans formules est transmis au composant, au modèle et à la lecture du fichier', () => {
    expect(p).toContain('sansFormule={sansFormule} disabled={plein} />');
    expect(c).toContain('invitationCsvTemplate(new Date(), sansFormule)');
    expect(c).toContain('parseInvitationsCsv(decodeCsv(await file.arrayBuffer()), plans, new Date(), sansFormule)');
  });

  it('aide de l’import : trois colonnes en Coach, texte d’avant ailleurs', () => {
    expect(c).toContain("Colonnes attendues : prénom, nom, e-mail{sansFormule ? '' : ', formule (facultative), prochaine échéance (facultative, JJ/MM/AAAA)'}. {IMPORT_MAX_ROWS} lignes maximum.");
    expect(c).toContain('L’import ne crée aucun membre : chaque ligne devient une invitation, que l’adhérent accepte lui-même.');
  });

  it('aperçu de l’import : colonnes Formule et Échéance retirées, en-tête comme cellules', () => {
    expect(c).toContain('{!sansFormule && <th className="text-left px-3 py-2 font-bold">Formule</th>}');
    expect(c).toContain('{!sansFormule && <th className="text-left px-3 py-2 font-bold">Échéance</th>}');
    expect(c).toContain("{!sansFormule && <td className=\"px-3 py-1.5 text-ax-text-muted\">{r.planLabel || 'Sans formule'}</td>}");
    expect(c).toMatch(/\{!sansFormule && \(\n\s*<td className="px-3 py-1\.5 text-ax-text-muted whitespace-nowrap">\n\s*\{r\.dueDate \?/);
    expect(c.match(/!sansFormule &&/g)).toHaveLength(4);
  });
});

describe('modèle et lecture du CSV, plan sans formules', () => {
  const PLANS = [{ id: 'p1', name: 'Illimité' }];
  const NOW = new Date('2026-12-03T10:00:00Z');

  it('modèle : trois colonnes ; modèle d’avant inchangé pour les autres plans', () => {
    expect(invitationCsvTemplate(NOW, true)).toBe('prenom;nom;email\nÉlodie;Durand;elodie.durand@exemple.fr\nJean;Bon;jean.bon@exemple.fr\n');
    expect(invitationCsvTemplate(NOW)).toBe('prenom;nom;email;formule;prochaine échéance\nÉlodie;Durand;elodie.durand@exemple.fr;Illimité;03/01/2027\nJean;Bon;jean.bon@exemple.fr;;\n');
    expect(invitationCsvTemplate(NOW, false)).toBe(invitationCsvTemplate(NOW));
  });

  it('le modèle à trois colonnes se relit tel quel', () => {
    const out = parseInvitationsCsv(invitationCsvTemplate(NOW, true), [], NOW, true);
    expect(out.fatal).toBeNull();
    expect(out.ready).toBe(2);
  });

  it('colonnes formule et échéance présentes quand même : ignorées, sans erreur', () => {
    const csv = 'prenom;nom;email;formule;prochaine échéance\nA;B;a@test.invalid;Illimité;03/01/2027\nC;D;c@test.invalid;Formule inconnue;hier\nE;F;e@test.invalid;;01/01/2020\n';
    const out = parseInvitationsCsv(csv, PLANS, NOW, true);
    expect(out.invalid).toBe(0);
    expect(out.ready).toBe(3);
    expect(out.rows.map((r) => [r.planId, r.planLabel, r.dueDate, r.error])).toEqual([
      [null, '', null, null], [null, '', null, null], [null, '', null, null],
    ]);
  });

  it('les autres plans gardent la lecture d’avant : formule reconnue, formule inconnue et échéance fausse en erreur', () => {
    const csv = 'prenom;nom;email;formule;prochaine échéance\nA;B;a@test.invalid;Illimité;03/01/2027\nC;D;c@test.invalid;Formule inconnue;\nE;F;e@test.invalid;;01/01/2020\n';
    for (const out of [parseInvitationsCsv(csv, PLANS, NOW), parseInvitationsCsv(csv, PLANS, NOW, false)]) {
      expect(out.rows.map((r) => [r.planId, r.dueDate, r.error])).toEqual([
        ['p1', '2027-01-03', null],
        [null, null, 'Formule inconnue : « Formule inconnue »'],
        [null, null, 'Échéance passée'],
      ]);
    }
  });

  it('l’e-mail reste contrôlé en plan sans formules', () => {
    const out = parseInvitationsCsv('prenom;nom;email\nA;B;pas-un-mail\nC;D;c@test.invalid\nC;D;c@test.invalid\n', [], NOW, true);
    expect(out.rows.map((r) => r.error)).toEqual(['E-mail invalide', null, 'Doublon dans le fichier']);
  });
});

describe('bandeau du plan après un refus', () => {
  const p = lire('app/(dashboard)/invitations/page.tsx');

  it('un refus recharge le bandeau de limite ET fait re-rendre le bandeau du plan par le serveur', () => {
    expect(p).toContain('const rafraichirPlan = useCallback(() => { void reloadPlan(); router.refresh(); }, [reloadPlan, router]);');
  });

  it('formulaire et import passent tous deux par là', () => {
    expect(p).toContain('if (message) { setError(message); rafraichirPlan(); return; }');
    expect(p).toContain('onPlanRefus={rafraichirPlan}');
    // Plus aucun appel direct qui oublierait le bandeau du plan.
    expect(p.match(/reloadPlan\(\)/g)).toHaveLength(1);
  });

  it('le bandeau du plan est rendu par le layout serveur, avec l’usage lu en base', () => {
    const l = lire('app/(dashboard)/layout.tsx');
    expect(l).toContain('usage={ligneUsage(boxPlan)}');
    expect(l).not.toMatch(/^'use client'/);
  });
});
