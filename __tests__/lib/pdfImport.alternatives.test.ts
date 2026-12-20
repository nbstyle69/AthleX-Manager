import { parseDocument } from '@/lib/pdfImport/core';
import { parseMovementLine, splitAlternative } from '@/lib/pdfImport/movements';
import { parseStrengthLine } from '@/lib/pdfImport/strength';
import { entryToBoxWod, serializeImportStrength } from '@/lib/pdfImport/serialize';
import { kplusPerf } from '@/lib/pdfImport/profiles/kplus-perf';

/**
 * Lot 12 de nbstyle69/AthleX-Manager#521 — alternatives « A ou B » : la 1re
 * option sur la ligne, les autres en note (valeurs fictives).
 */

const FH = { chargeOrder: 'FH' as const, synonyms: kplusPerf.synonyms, typoFixes: kplusPerf.typoFixes };
const opts = { synonyms: kplusPerf.synonyms, typoFixes: kplusPerf.typoFixes, defaultSets: null };
const day = (section: string, ...lines: string[]) => {
  const e = parseDocument([
    { index: 1, text: 'K+ PERF\nPROGRAMMATION S41' },
    { index: 2, text: `LUNDI | S41\n🎯 ${section}\n${lines.join('\n')}` },
  ], kplusPerf, '2026-10-05').entries[0];
  return { e, row: entryToBoxWod(e, { boxId: 'b', userId: 'u', sourcePdfUrl: null, sortOrder: 0 }) };
};

describe('décision 1 — 1re option sur la ligne, note « <1re> : ou <2e> »', () => {
  it('force : charge en %1RM calculée sur la 1re option', () => {
    expect(serializeImportStrength([parseStrengthLine('- 5X3 Back Squat ou Front Squat @75%', opts)!]).lines)
      .toEqual(['Back Squat — 5 × 3 @ 75 %1RM']);
    const { row } = day('HALTERO', '- 5X3 Back Squat ou Front Squat @75%');
    expect(row.notes).toBe('Back Squat : ou Front Squat');
  });
  it('metcon : reps et charges ♂/♀ sur la 1re option, résolue par le catalogue', () => {
    const m = parseMovementLine('- 12 Thrusters ou Wall Balls (30/43kg)', FH)!.movement;
    expect(m).toMatchObject({ name: 'Thruster', resolved: true, reps: '12', charge_h: '43kg', charge_f: '30kg', alt_note: 'Thrusters : ou Wall Balls' });
    const { row } = day('METCON', "AMRAP 12'", '- 12 Thrusters ou Wall Balls (30/43kg)');
    expect(row).toMatchObject({ description: '12 Thruster (43/30 kg)', notes: 'Thrusters : ou Wall Balls' });
  });
  it('les deux casses et « or »', () => {
    expect(splitAlternative('Toes-to-Bar OU Hanging Knee Raises')).toEqual({ first: 'Toes-to-Bar', note: 'Toes-to-Bar : ou Hanging Knee Raises' });
    expect(splitAlternative('Row or Ski')).toEqual({ first: 'Row', note: 'Row : ou Ski' });
  });
});

describe('décision 2 — l’ordre du coach est gardé', () => {
  it('seule la 2e option au catalogue : la 1re reste sur la ligne', () => {
    const m = parseMovementLine('- 15 Mouvement Démo ou Air Squats', FH)!.movement;
    expect(m.resolved).toBe(false);
    expect(m.alt_note).toBe('Mouvement Démo : ou Air Squats');
  });
});

describe('décision 3 — plus de deux options', () => {
  it('la 1re sur la ligne, les autres dans l’ordre', () => {
    const { row } = day('METCON', "AMRAP 12'", '- 8 Burpees ou Box Jumps ou Squat Jumps');
    expect(row).toMatchObject({ description: '8 Burpees', notes: 'Burpees : ou Box Jumps ou Squat Jumps' });
  });
});

describe('décision 4 — pas une alternative (lot 15 : « 8 ou 10 Mvt » et parenthèses passent en note)', () => {
  it.each(['8 ou 10 reps', '2 ou 3 séries', '10 ou Burpees', 'Burpees ou 10'])('%s', s => {
    expect(splitAlternative(s)).toBeNull();
  });
  it('« 8 ou 10 Burpees » : la 1re quantité sur la ligne, l’autre en note (lot 15)', () => {
    const m = parseMovementLine('- 8 ou 10 Burpees', FH)!.movement;
    expect(m).toMatchObject({ name: 'Burpees', resolved: true, reps: '8' });
    expect(m.alt_note).toBe('8 Burpees : ou 10');
  });
  it('« 2 ou 3 séries de 10 Box Jumps » : comportement actuel', () => {
    expect(parseMovementLine('- 2 ou 3 séries de 10 Box Jumps', FH)?.movement.alt_note).toBeUndefined();
  });
  it('une alternative entre parenthèses va en note de séance (lot 15)', () => {
    const m = parseMovementLine('- 10 Pull-ups (Ring Rows ou Jumping Pull-ups)', FH)!.movement;
    expect(m).toMatchObject({ name: 'Pull-ups', note: null, alt_note: 'Pull-ups : Ring Rows ou Jumping Pull-ups' });
    expect(parseMovementLine('- 10 Burpees (ou Squat Thrusts)', FH)!.movement.alt_note).toBe('Burpees : ou Squat Thrusts');
  });
  it('une alternative dans un complexe : comportement actuel', () => {
    const { row } = day('HALTERO', '- 4X2 1 Power Clean ou Hang Clean + 1 Push Jerk');
    expect(row.description).toMatch(/^Complexe — 1 Power Clean ou Hang Clean \+ 1 Push Jerk/);
    expect(row.notes ?? '').not.toMatch(/ : ou /);
  });
});

describe('décision 5 — une note par ligne, jamais cumulée', () => {
  it('deux analyses donnent la même note, une seule fois', () => {
    const a = day('HALTERO', '- 5X3 Back Squat ou Front Squat @75%').row.notes;
    const b = day('HALTERO', '- 5X3 Back Squat ou Front Squat @75%').row.notes;
    expect(a).toBe('Back Squat : ou Front Squat');
    expect(b).toBe(a);
  });
});
