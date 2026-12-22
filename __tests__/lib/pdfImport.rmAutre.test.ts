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
      lines: ['Snatch Balance — 5 × 2 — charge 70 % du RM Clean'],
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

describe('règle 6 de nbstyle69/athlex-app#752 : l’app calcule déjà ce % sur la référence écrite', () => {
  it.each([
    ['- 4X2 Clean Pull @80% (RM Clean)', 'Clean Pull — 4 × 2 @ 80 %1RM'],
    ['- 4X2 Clean Pull @80% (RM Squat Clean)', 'Clean Pull — 4 × 2 @ 80 %1RM'],
    ['- 4X2 Snatch High Pull @80% RM Snatch', 'Snatch High Pull — 4 × 2 @ 80 %1RM'],
    // L'app commence par un autre record (Hang Squat Snatch) : charge libre.
    ['- 4X2 Hang Snatch @80% (RM Snatch)', 'Hang Snatch — 4 × 2 — charge 80 % du RM Snatch'],
    // Référence d'une autre famille, inconnue, ou fourchette : charge libre.
    ['- 4X2 Clean Pull @80% (RM Snatch)', 'Clean Pull — 4 × 2 — charge 80 % du RM Snatch'],
    ['- 4X2 Clean Pull @80% (RM Presse Démo)', 'Clean Pull — 4 × 2 — charge 80 % du RM Presse Démo'],
    ['- 4X2 Clean Pull @80-85% (RM Clean)', 'Clean Pull — 4 × 2 — charge 80-85 % du RM Clean'],
    // Un record à lui dans l'onglet PR : l'app lirait d'abord ce record.
    ['- 4X2 Muscle Clean @80% (RM Clean)', 'Muscle Clean — 4 × 2 — charge 80 % du RM Clean'],
    ['- 4X2 Snatch Balance @80% (RM Snatch)', 'Snatch Balance — 4 × 2 — charge 80 % du RM Snatch'],
  ])('%s', (src, ligne) => expect(write(src).lines).toEqual([ligne]));
});

describe('complexe : référence hors du complexe (nbstyle69/athlex-app#752)', () => {
  it('1RM connu → charge calculée, ni note ni badge', () => {
    const { e, row } = haltero('- 4X1 1 Power Clean + 1 Push Jerk @70% (RM Clean & Jerk)');
    expect(row.description).toBe('Complexe — 1 Power Clean + 1 Push Jerk — 4 × 1 @ 70 %1RM Clean & Jerk');
    expect(row.notes).toBeNull();
    expect(e.warnings).not.toContain('complex-reference-missing');
  });
  it('le % nu se calcule sur le moins lourd, sans signalement', () => {
    const { e, row } = haltero('- 4X1 1 Power Clean + 1 Push Jerk @70%');
    expect(row.description).toBe('Complexe — 1 Power Clean + 1 Push Jerk — 4 × 1 @ 70 %1RM le moins lourd');
    expect(row.notes).toBeNull();
    expect(e.warnings).toEqual([]);
  });
  it('une référence dans le complexe reste une charge structurée', () => {
    expect(haltero('- 5X1 1 Clean Pull + 1 Power Clean @70% (RM Power Clean)').row.description)
      .toBe('Complexe — 1 Clean Pull + 1 Power Clean — 5 × 1 @ 70 %1RM Power Clean');
  });
});
