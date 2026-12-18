/**
 * Cliquet de l'import PDF du Whiteboard (#521). Échoue si un indicateur baisse
 * ou si une séance prête sans Modifier cesse de l'être ; passe à égalité ou mieux.
 * Après une amélioration : `npm run import-eval:update` (une baisse est refusée,
 * sauf `-- --accepter-baisse`, à justifier dans la PR).
 */
import fs from 'fs';
import path from 'path';
import { CASES_DIR, loadBaseline, loadCases } from '@/lib/importEval/cases';
import { baselineOf, classifyLine, lostText, regressions, scoreCase } from '@/lib/importEval/score';

const cases = loadCases();

describe('Cas fictifs', () => {
  it('un fichier par cas, nommé par son id, avec les champs attendus', () => {
    const files = fs.readdirSync(CASES_DIR).filter(f => f.endsWith('.json')).sort();
    expect(files).toEqual(cases.map(c => `${c.id}.json`));
    for (const c of cases) {
      expect(c.ce_que_le_cas_teste).toBeTruthy();
      expect(['kplus-perf', 'generic']).toContain(c.profile);
      expect(c.week_start).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(c.pages.length).toBeGreaterThan(0);
      expect(c.expected.length).toBeGreaterThan(0);
      expect(!!c.llm_days).toBe(c.profile === 'generic');
    }
  });

  it('couvre les onze pièges de #521', () => {
    const pieges = new Set(cases.map(c => c.piege).filter(p => p != null));
    expect([...pieges].sort((a, b) => a! - b!)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it('chaque ligne attendue est déjà dans la forme exacte de l\'éditeur', () => {
    const bad = cases.flatMap(c => [...c.expected, ...(c.expected_alternatif ?? [])]
      .flatMap(e => e.description).filter(l => classifyLine(l).verdict !== 'canonique').map(l => `${c.id} : ${l}`));
    expect(bad).toEqual([]);
  });

  it('aucun nom réel ni vocabulaire interdit dans les cas', () => {
    const text = fs.readdirSync(CASES_DIR).map(f => fs.readFileSync(path.join(CASES_DIR, f), 'utf8')).join('\n');
    expect(text).not.toMatch(/cross\s*fit|hyrox|cross\s*training|@[a-z0-9.-]+\.[a-z]{2,}/i);
  });
});

describe('Cliquet', () => {
  const now = baselineOf(cases.map(scoreCase));
  const base = loadBaseline();

  it('la référence existe', () => {
    expect(base).not.toBeNull();
  });

  it('aucun indicateur ne baisse et aucune séance prête ne cesse de l\'être', () => {
    expect(regressions(base!, now)).toEqual([]);
  });
});

describe('Témoin du contrôle de conservation (lot 8)', () => {
  // Sorties figées de l'import d'avant le lot 8 pour les trois pertes connues : le contrôle
  // doit toujours les voir. Un contrôle désactivé ou affaibli fait échouer le cliquet.
  const c = cases.find(x => x.id === 'base-17-rien-perdu')!;
  const entry = { source_profile: 'kplus-perf', source_lines: c.pages[1].text.split('\n').slice(3) } as Parameters<typeof lostText>[0];
  const avant = {
    title: 'HALTERO — Power Clean & Hang Clean & Back Squat',
    description: 'Power Clean — 4 × 2 @ 80 %1RM\nHang Clean — 4 × 2 @ 85 %1RM\nFront Squat — 4 × 3 @ 70 %1RM',
    notes: 'Charges : Power Clean 4×2 : 75-80 % ; Hang Clean 4×2 : 75-85 % ; Front Squat : pause 2" en bas\n\nMusculation (non structurée) :\n- 3×3 Back Squat (80% RPE 7)',
    time_cap_seconds: null, rounds: null, emom_interval_minutes: null, tabata_work_seconds: null, tabata_rest_seconds: null,
  };

  it('voit le RPE et la consigne perdus par l\'ancien import', () => {
    expect(lostText(entry, avant).flatMap(l => l.missing).sort()).toEqual(['8', 'depart', 'rack', 'rpe']);
  });
});
