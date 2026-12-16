import { parseDocument } from '@/lib/pdfImport/core';
import { loneSexedCharges, parseMovementLine, sexedCharges } from '@/lib/pdfImport/movements';
import { parsedToMovementRow, serializeImportMovement } from '@/lib/pdfImport/serialize';
import { kplusPerf } from '@/lib/pdfImport/profiles/kplus-perf';
import type { ParsedMovement } from '@/lib/pdfImport/types';

/**
 * #521, lot 3 — les lignes de mouvement du metcon sont écrites par l'éditeur
 * (`serializeMovementRow`) ; les ♂/♀ suivent les symboles du PDF.
 */

const FH = { chargeOrder: 'FH' as const, synonyms: kplusPerf.synonyms, typoFixes: kplusPerf.typoFixes };
const line = (l: string) => serializeImportMovement(parseMovementLine(l, FH)!.movement);
const mv = (p: Partial<ParsedMovement>): ParsedMovement => ({
  name: 'Thruster', resolved: true, reps: '21', charge_h: null, charge_f: null, note: null, ...p,
});

describe('parsedToMovementRow', () => {
  it('charges ♂/♀ → weightKg ♂, weightKgWomen ♀', () => {
    expect(parsedToMovementRow(mv({ charge_h: '43kg', charge_f: '30kg' })))
      .toEqual({ reps: 21, repsWomen: null, unit: 'reps', name: 'Thruster', weightKg: 43, weightKgWomen: 30 });
  });
  it('kg avec virgule', () => {
    expect(parsedToMovementRow(mv({ charge_h: '22,5kg', charge_f: '15kg' }))).toMatchObject({ weightKg: 22.5, weightKgWomen: 15 });
  });
  it('charge unique (♂ = ♀) → une seule charge', () => {
    expect(parsedToMovementRow(mv({ charge_h: '24kg', charge_f: '24kg' }))).toMatchObject({ weightKg: 24, weightKgWomen: null });
  });
  it('unités m et cal, quantités ♂/♀ par symbole', () => {
    expect(parsedToMovementRow(mv({ name: 'Run', reps: '200m' }))).toMatchObject({ reps: 200, unit: 'm' });
    expect(parsedToMovementRow(mv({ name: 'Row', reps: '15 cal', reps_h: '15', reps_f: '12' })))
      .toMatchObject({ reps: 15, repsWomen: 12, unit: 'cal' });
  });
  it('reps ♂/♀ sur un cardio sans unité écrite', () => {
    expect(parsedToMovementRow(mv({ name: 'Row', reps: '15', reps_h: '15', reps_f: '12' }))).toMatchObject({ reps: 15, repsWomen: 12 });
  });
  it('mouvement sans reps', () => {
    expect(parsedToMovementRow(mv({ name: 'Wall Walk', reps: null }))).toMatchObject({ reps: null, name: 'Wall Walk' });
  });
  it.each<[string, Partial<ParsedMovement>]>([
    ['note', { note: 'unbroken' }],
    ['niveau', { level: 'pro' }],
    ['séries × reps', { reps: '6×1' }],
    ['par côté', { reps: '8/bras' }],
    ['fourchette', { reps: '10-12' }],
    ['selon niveau', { reps: 'selon niveau' }],
    ['% du max', { reps: '35%' }],
    ['durée', { reps: '30"' }],
    ['km', { reps: '2km' }],
    ['split sans symbole', { name: 'Row', reps: '15/12 cal' }],
    ['reps ♂/♀ hors cardio', { name: 'Ring Muscle-ups', reps: '3', reps_h: '3', reps_f: '2' }],
    ['charge RPE', { charge_h: 'RPE 8', charge_f: 'RPE 8' }],
    ['charge en %', { charge_h: '75%', charge_f: '75%' }],
    ['charge double KB', { charge_h: '2X24', charge_f: '2X16' }],
    ['charge en lbs', { charge_h: '95lbs', charge_f: '65lbs' }],
  ])('%s → null (ancien chemin)', (_, p) => {
    expect(parsedToMovementRow(mv(p))).toBeNull();
  });
});

describe('lignes écrites comme l’éditeur', () => {
  it('charge entre parenthèses, ordre F/H du profil → ♂/♀', () => {
    expect(line('- 10 Wall Balls (6/9kg)')).toBe('10 Wall Balls (9/6 kg)');
  });
  it('charges par symbole, dans les deux sens', () => {
    expect(line('- 12 Deadlifts ♀60kg / ♂90kg')).toBe('12 Deadlift (90/60 kg)');
    expect(line('- 12 Deadlifts ♂90kg / ♀60kg')).toBe('12 Deadlift (90/60 kg)');
    expect(line('- 12 Deadlifts ♀ 60 / ♂ 90 kg')).toBe('12 Deadlift (90/60 kg)');
  });
  it('unité séparée de la quantité', () => {
    expect(line('- 200m Run')).toBe('200 m Run');
    expect(line('- 20 cal Echo Bike')).toBe('20 cal Echo Bike');
  });
  it('les formes que l’éditeur ne sait pas écrire gardent l’ancien chemin', () => {
    expect(line('- ♀ 2 RMU / ♂ 3 RMU')).toBe('3/2 Ring Muscle-ups (♂/♀)');
    expect(line('- 15/12 cal Row')).toBe('15/12 cal Row');
  });
});

describe('ligne de charges seule', () => {
  it('lit les symboles, pas la position', () => {
    expect(loneSexedCharges('- ♀60kg / ♂90kg')).toEqual({ charge_h: '90kg', charge_f: '60kg' });
    expect(loneSexedCharges('- ♂90kg / ♀60kg')).toEqual({ charge_h: '90kg', charge_f: '60kg' });
    expect(loneSexedCharges('- 12 Deadlifts ♀60kg / ♂90kg')).toBeNull();
    expect(sexedCharges('♀60kg / ♀90kg')).toBeNull();
  });

  const day = (...lines: string[]) => parseDocument([
    { index: 1, text: 'K+ PERF\nPROGRAMMATION S41' },
    { index: 2, text: `LUNDI | S41\n🎯 METCON\nAMRAP 10'\n${lines.join('\n')}` },
  ], kplusPerf, '2026-10-05').entries[0];

  it('se rattache au mouvement chargé qui la précède, en ♂/♀', () => {
    const e = day('- 12 Deadlifts', '- ♀60kg / ♂90kg', '- 9 Box Jumps');
    expect(e.movements.map(serializeImportMovement)).toEqual(['12 Deadlift (90/60 kg)', '9 Box Jumps']);
    expect(e.notes_coach).not.toMatch(/60kg/);
  });
  it('sans mouvement chargé avant elle → notes, telle quelle, jamais un mouvement sans nom', () => {
    const e = day('- 9 Box Jumps', '- ♂90kg / ♀60kg', '- 12 Deadlifts');
    expect(e.movements.map(m => m.name)).toEqual(['Box Jumps', 'Deadlift']);
    expect(e.notes_coach).toContain('♂90kg / ♀60kg');
  });
  it('le mouvement précédent a déjà une charge → notes', () => {
    const e = day('- 12 Deadlifts 60/90kg', '- ♀50kg / ♂70kg');
    expect(e.movements.map(serializeImportMovement)).toEqual(['12 Deadlift (90/60 kg)']);
    expect(e.notes_coach).toContain('♀50kg / ♂70kg');
  });
});
