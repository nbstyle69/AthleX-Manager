import { parseDocument } from '@/lib/pdfImport/core';
import { parseStrengthLine } from '@/lib/pdfImport/strength';
import { entryToBoxWod, serializeImportStrength } from '@/lib/pdfImport/serialize';
import { kplusPerf } from '@/lib/pdfImport/profiles/kplus-perf';
import { parseStrengthLine as editorParse } from '@/lib/strengthBlock';

/**
 * Lot 7 de nbstyle69/AthleX-Manager#521 — fourchettes sur la ligne de force :
 * charge = borne haute (inchangé), la fourchette en charge libre sur la même
 * ligne, plus de ligne « a-b % » dans les notes.
 */

const opts = { synonyms: kplusPerf.synonyms, typoFixes: kplusPerf.typoFixes, defaultSets: null };
const write = (l: string) => serializeImportStrength([parseStrengthLine(l, opts)!]);
const day = (section: string, ...lines: string[]) => {
  const e = parseDocument([
    { index: 1, text: 'K+ PERF\nPROGRAMMATION S41' },
    { index: 2, text: `LUNDI | S41\n🎯 ${section}\n${lines.join('\n')}` },
  ], kplusPerf, '2026-10-05').entries[0];
  return entryToBoxWod(e, { boxId: 'b', userId: 'u', sourcePdfUrl: null, sortOrder: 0 });
};

describe('force en %1RM (décision 1)', () => {
  it.each([
    ['- 5X3 Back Squat @75-85%', 'Back Squat — 5 × 3 @ 85 %1RM — charge 75-85 %'],
    ['- 4X3 Front Squat @ 80 à 90 %', 'Front Squat — 4 × 3 @ 90 %1RM — charge 80-90 %'],
  ])('%s → borne haute + fourchette sur la ligne', (src, ligne) => {
    const out = write(src);
    expect(out.lines).toEqual([ligne]);
    expect(out.chargeNotes).toEqual([]);
  });

  it('relue par l’éditeur : charge = borne haute, fourchette en charge libre', () => {
    expect(editorParse('Back Squat — 5 × 3 @ 85 %1RM — charge 75-85 %'))
      .toMatchObject({ load: 85, unit: '%1RM', loadNote: '75-85 %' });
  });

  it('plus de ligne de notes dans la séance', () => {
    const r = day('HALTERO', '- 5X3 Back Squat @75-85%');
    expect(r.description).toBe('Back Squat — 5 × 3 @ 85 %1RM — charge 75-85 %');
    expect(r.notes).toBeNull();
  });

  it('un % simple ne change pas', () => {
    expect(write('- 5X3 Back Squat @80%').lines).toEqual(['Back Squat — 5 × 3 @ 80 %1RM']);
  });
});

describe('gymnastique en % du max (décision 2)', () => {
  it('`20-25% RMU` en EMOM → borne haute en % du max + fourchette en charge libre', () => {
    const r = day('GYM', "EMOM 6'", '- 20-25% Ring Muscle-ups');
    expect(r.description).toBe('Ring Muscle-ups — 6 × 25 % du max — charge 20-25 % du max');
    expect(r.notes).toBeNull();
    expect(editorParse('Ring Muscle-ups — 6 × 25 % du max — charge 20-25 % du max'))
      .toMatchObject({ pctOfMax: 25, loadNote: '20-25 % du max' });
  });
  it('reps écrites : elles gagnent, fourchette en charge libre « % du max »', () => {
    expect(write('- 3X8 RMU @30-40%')).toMatchObject({ lines: ['Ring Muscle-ups — 3 × 8 — charge 30-40 % du max'], gymNotes: [] });
  });
  it('une fourchette en % sur un mouvement qui n’est pas de la gymnastique reste hors du lot (notes)', () => {
    const r = day('METCON', "AMRAP 10'", '- 20-25% Burpees', '- 10 Box Jumps');
    expect(r.description).toBe('10 Box Jumps');
    expect(r.notes).toContain('20-25% Burpees');
  });
});

describe('fourchette sur le RM d’un autre mouvement (décision 3, lot 6)', () => {
  it('reste en charge libre seule', () => {
    expect(write('- 4X3 Front Rack Lunges @70-75% (RM Front Squat)').lines)
      .toEqual(['Front Rack Lunges — 4 × 3 — charge 70-75 % du RM Front Squat']);
  });
});

describe('fourchette avec RPE ou consigne (lot 8 : remplace la décision 4 du lot 7)', () => {
  it('RPE + fourchette : réunis dans la charge libre', () => {
    expect(write('- 4X2 Power Clean @75-80% (RPE 8)')).toMatchObject({
      lines: ['Power Clean — 4 × 2 @ 80 %1RM — charge 75-80 % · RPE 8'],
      chargeNotes: [],
    });
  });
  it('fourchette + autre consigne : fourchette sur la ligne, consigne en notes', () => {
    expect(write('- 4X2 Power Clean @75-85% (départ du rack)')).toMatchObject({
      lines: ['Power Clean — 4 × 2 @ 85 %1RM — charge 75-85 %'],
      chargeNotes: [],
      instructionNotes: ['Power Clean : départ du rack'],
    });
  });
});
