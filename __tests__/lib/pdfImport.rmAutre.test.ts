import { parseDocument } from '@/lib/pdfImport/core';
import { parseStrengthLine } from '@/lib/pdfImport/strength';
import { entryToBoxWod, serializeImportStrength } from '@/lib/pdfImport/serialize';
import { kplusPerf } from '@/lib/pdfImport/profiles/kplus-perf';
import { parseStrengthLine as editorParse } from '@/lib/strengthBlock';

/**
 * Lot 6 de nbstyle69/AthleX-Manager#521 — % du RM d'un autre mouvement en
 * charge libre de l'éditeur (« N % du RM <Nom> ») : jamais de %1RM du
 * mouvement lui-même, jamais de kg calculé, jamais de référence devinée.
 */

const opts = { synonyms: kplusPerf.synonyms, typoFixes: kplusPerf.typoFixes, defaultSets: null };
const write = (l: string) => serializeImportStrength([parseStrengthLine(l, opts)!]);
const haltero = (...lines: string[]) => {
  const e = parseDocument([
    { index: 1, text: 'K+ PERF\nPROGRAMMATION S41' },
    { index: 2, text: `LUNDI | S41\n🎯 HALTERO\n${lines.join('\n')}` },
  ], kplusPerf, '2026-10-05').entries[0];
  return { e, row: entryToBoxWod(e, { boxId: 'b', userId: 'u', sourcePdfUrl: null, sortOrder: 0 }) };
};

describe('ligne de force : % du RM d’un autre mouvement', () => {
  it.each([
    ['- 5X2 Push Press @75% (RM C&J)', 'Push Press — 5 × 2 — charge 75 % du RM Clean & Jerk'],
    ['- 5X2 Push Press @75% (du RM C&J)', 'Push Press — 5 × 2 — charge 75 % du RM Clean & Jerk'],
    ['- 3X3 Push Press @80% RM Back Squat', 'Push Press — 3 × 3 — charge 80 % du RM Back Squat'],
    ['- 3X3 Push Press @80% du RM Back Squat', 'Push Press — 3 × 3 — charge 80 % du RM Back Squat'],
    ['- 4X3 Front Rack Lunges @70-75% (RM Front Squat)', 'Front Rack Lunges — 4 × 3 — charge 70-75 % du RM Front Squat'],
    ['- 3X5 Strict Press @60% (RM Presse Démo)', 'Strict Press — 3 × 5 — charge 60 % du RM Presse Démo'],
    ['- 3X8 Front Rack Lunges @40% (RM Front)', 'Front Rack Lunges — 3 × 8 — charge 40 % du RM Front'],
  ])('%s', (src, ligne) => {
    const out = write(src);
    expect(out.lines).toEqual([ligne]);
    expect(out.chargeNotes).toEqual([]);
    expect(out.unstructured).toEqual([]);
  });

  it('jamais de %1RM ni de kg : la charge libre est relue par l’éditeur (loadNote)', () => {
    const [line] = write('- 5X2 Push Press @75% (RM C&J)').lines;
    expect(editorParse(line)).toMatchObject({ name: 'Push Press', sets: 5, reps: 2, load: null, loadNote: '75 % du RM Clean & Jerk' });
  });

  it('le % qui nomme le mouvement lui-même reste une charge structurée (décision 2)', () => {
    expect(write('- 5X3 Back Squat @80% (RM Back Squat)')).toMatchObject({ lines: ['Back Squat — 5 × 3 @ 80 %1RM'], chargeNotes: [] });
  });

  it('les autres notes restent où elles étaient', () => {
    expect(write('- 5X2 Snatch Balance @70% (RM Clean) (départ du rack)')).toMatchObject({
      lines: ['Snatch Balance — 5 × 2 — charge 70 % du RM Squat Clean'],
      instructionNotes: ['Snatch Balance : départ du rack'],
    });
  });

  it('reps sans séries : non structurée, la référence gardée', () => {
    expect(write('- 5 Push Press @75% (RM C&J)').unstructured).toEqual(['5 Push Press @ 75 % du RM Clean & Jerk']);
  });

  it('ni note ni badge dans la séance', () => {
    const { e, row } = haltero('- 5X2 Push Press @75% (RM C&J)');
    expect(row.notes).toBeNull();
    expect(e.warnings).toEqual([]);
  });
});

describe('complexe : référence hors du complexe (décision 3)', () => {
  it('charge libre, plus de note ni de badge', () => {
    const { e, row } = haltero('- 4X1 1 Power Clean + 1 Push Jerk @70% (RM Clean & Jerk)');
    expect(row.description).toBe('Complexe — 1 Power Clean + 1 Push Jerk — 4 × 1 — charge 70 % du RM Clean & Jerk');
    expect(row.notes).toBeNull();
    expect(e.warnings).not.toContain('complex-reference-missing');
  });
  it('le % nu reste signalé comme au lot 5', () => {
    const { e, row } = haltero('- 4X1 1 Power Clean + 1 Push Jerk @70%');
    expect(row.description).toBe('Complexe — 1 Power Clean + 1 Push Jerk — 4 × 1');
    expect(row.notes).toBe('Complexe : 70 % (mouvement de référence non précisé)');
    expect(e.warnings).toContain('complex-reference-missing');
  });
  it('une référence dans le complexe reste une charge structurée', () => {
    expect(haltero('- 5X1 1 Clean Pull + 1 Power Clean @70% (RM Power Clean)').row.description)
      .toBe('Complexe — 1 Clean Pull + 1 Power Clean — 5 × 1 @ 70 %1RM Power Clean');
  });
});
