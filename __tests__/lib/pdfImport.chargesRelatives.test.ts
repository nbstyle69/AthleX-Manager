import { parseDocument } from '@/lib/pdfImport/core';
import { parseStrengthLine, relativeLoad } from '@/lib/pdfImport/strength';
import { entryToBoxWod, serializeImportStrength } from '@/lib/pdfImport/serialize';
import { kplusPerf } from '@/lib/pdfImport/profiles/kplus-perf';
import { parseStrengthLine as editorParse } from '@/lib/strengthBlock';

/**
 * Lot 11 de nbstyle69/AthleX-Manager#521 — charges relatives à la série
 * précédente en charge libre : jamais calculées (valeurs fictives).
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

describe('décision 1 — ligne de force sans load, consigne en charge libre', () => {
  it.each([
    ['- 2X3 Push Press @-10%', 'Push Press — 2 × 3 — charge −10 % de la charge précédente'],
    ['- 3X5 Hip Thrust @+2,5/5kg', 'Hip Thrust — 3 × 5 — charge +2,5/5 kg par série'],
    ['- 4X4 Split Squat +5kg par série', 'Split Squat — 4 × 4 — charge +5 kg par série'],
    ['- 4X4 Split Squat +2,5 kg à chaque série', 'Split Squat — 4 × 4 — charge +2,5 kg par série'],
    ['- 3X3 Strict Press @+5% de la charge précédente', 'Strict Press — 3 × 3 — charge +5 % de la charge précédente'],
  ])('%s', (src, ligne) => {
    const out = write(src);
    expect(out.lines).toEqual([ligne]);
    expect([...out.unstructured, ...out.chargeNotes, ...out.instructionNotes]).toEqual([]);
  });
  it('relue par l’éditeur : aucune charge, la consigne en charge libre', () => {
    expect(editorParse('Push Press — 2 × 3 — charge −10 % de la charge précédente'))
      .toMatchObject({ load: null, loadNote: '−10 % de la charge précédente' });
  });
  it('plus de « Musculation (non structurée) » ni de carte orange', () => {
    const { e, row } = haltero('- 4X3 Push Press @75%', '- 2X3 Push Press @-10%');
    expect(row.notes).toBeNull();
    expect(e.warnings).not.toContain('strength-unstructured');
  });
});

describe('décision 2 — rien de calculé, rien de fusionné', () => {
  it('le % relatif ne devient jamais un %1RM (75 − 10)', () => {
    const { row } = haltero('- 4X3 Push Press @75%', '- 2X3 Push Press @-10%');
    expect(row.description).toBe('Push Press — 4 × 3 @ 75 %1RM\nPush Press — 2 × 3 — charge −10 % de la charge précédente');
    expect(row.description).not.toMatch(/65/);
  });
  it('les kg ♀/♂ restent dans l’ordre écrit, sans conversion ni calcul', () => {
    expect(relativeLoad('+2,5/5kg')).toBe('+2,5/5 kg par série');
    expect(relativeLoad('+5/2,5kg')).toBe('+5/2,5 kg par série');
  });
  it('une charge de départ écrite reste structurée, la progression en charge libre', () => {
    expect(write('- 4X3 Hip Thrust @70% +5kg par série').lines).toEqual(['Hip Thrust — 4 × 3 @ 70 %1RM — charge +5 kg par série']);
  });
  it('le signe est gardé', () => {
    expect(relativeLoad('-12%')).toBe('−12 % de la charge précédente');
    expect(relativeLoad('+12%')).toBe('+12 % de la charge précédente');
  });
});

describe('décision 3 — forme non reconnue : comportement actuel', () => {
  it('reste non structurée, en notes', () => {
    expect(relativeLoad('même charge que S1')).toBeNull();
    expect(write('- 3X6 Good Morning @même charge que S1')).toMatchObject({ lines: [], unstructured: ['3×6 Good Morning (même charge que S1)'] });
  });
});

describe('décision 4 — avec une autre charge libre', () => {
  it('RPE : réunis par « · »', () => {
    expect(write('- 3X3 Strict Press @-8% RPE 7').lines).toEqual(['Strict Press — 3 × 3 — charge −8 % de la charge précédente · RPE 7']);
  });
});
