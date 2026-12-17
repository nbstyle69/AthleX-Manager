import { parseDocument } from '@/lib/pdfImport/core';
import { parseMovementLine } from '@/lib/pdfImport/movements';
import { serializeImportMovement, splitFemaleReps } from '@/lib/pdfImport/serialize';
import { kplusPerf } from '@/lib/pdfImport/profiles/kplus-perf';
import type { PdfPage } from '@/lib/pdfImport/types';

/**
 * #521, lot 4 — reps ♀/♂ hors cardio : la ligne garde les reps ♂, la note
 * coach porte les reps ♀ ; quantités cardio sans symbole : la plus grande à ♂,
 * carte à vérifier.
 */

const FH = { chargeOrder: 'FH' as const, synonyms: kplusPerf.synonyms, typoFixes: kplusPerf.typoFixes };
const parse = (l: string) => parseMovementLine(l, FH)!;
const pages = (...lines: string[]): PdfPage[] => [
  { index: 1, text: 'K+ PERF\nPROGRAMMATION S41' },
  { index: 2, text: `LUNDI | S41\n🎯 METCON\nAMRAP 12'\n${lines.join('\n')}` },
];
const day = (...lines: string[]) => parseDocument(pages(...lines), kplusPerf, '2026-10-05').entries[0];

describe('reps ♀/♂ hors cardio', () => {
  it.each([
    ['- ♀ 2 RMU / ♂ 3 RMU', '3 Ring Muscle-ups', 'Ring Muscle-ups : ♀ 2 reps'],
    ['- ♂ 3 RMU / ♀ 2 RMU', '3 Ring Muscle-ups', 'Ring Muscle-ups : ♀ 2 reps'],
    ['- ♂ 10 / ♀ 8 Toes to Bar', '10 Toes-to-Bar', 'Toes-to-Bar : ♀ 8 reps'],
    ['- ♀ 8 / ♂ 10 Toes to Bar', '10 Toes-to-Bar', 'Toes-to-Bar : ♀ 8 reps'],
  ])('%s → ligne ♂ écrite par l’éditeur + note ♀', (src, ligne, note) => {
    const e = day(src);
    expect(e.movements.map(serializeImportMovement)).toEqual([ligne]);
    expect(e.notes_coach).toBe(note);
    expect(e.warnings).not.toContain('charge-order-ambiguous');
  });

  it('accord : ♀ 1 rep', () => {
    expect(day('- ♀ 1 RMU / ♂ 2 RMU').notes_coach).toBe('Ring Muscle-ups : ♀ 1 rep');
  });

  it('reps égales : une seule quantité, aucune note', () => {
    const e = day('- ♀ 3 RMU / ♂ 3 RMU');
    expect(e.movements.map(serializeImportMovement)).toEqual(['3 Ring Muscle-ups']);
    expect(e.notes_coach).toBe('');
  });

  it('un cardio garde ses quantités ♂/♀, sans note', () => {
    const e = day('- ♀ 12 / ♂ 15 cal Row');
    expect(e.movements.map(serializeImportMovement)).toEqual(['15/12 cal Row']);
    expect(e.notes_coach).toBe('');
    expect(splitFemaleReps(parse('- ♀ 12 / ♂ 15 cal Row').movement)).toBeNull();
  });

  it('une seule note par mouvement, jamais cumulée si la preview est ré-analysée', () => {
    const src = ['- ♀ 2 RMU / ♂ 3 RMU', '- 10 Box Jumps', '- ♀ 2 RMU / ♂ 3 RMU'];
    const a = parseDocument(pages(...src), kplusPerf, '2026-10-05').entries[0];
    const b = parseDocument(pages(...src), kplusPerf, '2026-10-05').entries[0];
    expect(a.notes_coach).toBe('Ring Muscle-ups : ♀ 2 reps');
    expect(b.notes_coach).toBe(a.notes_coach);
  });
});

describe('quantités cardio sans symbole', () => {
  it.each([
    ['- 15/12 cal Row', '15/12 cal Row'],
    ['- 12/15 cal Row', '15/12 cal Row'],
    ['- 400/500 m Run', '500/400 m Run'],
    ['- 500/400m Run', '500/400 m Run'],
  ])('%s → la plus grande à ♂', (src, ligne) => {
    const r = parse(src);
    expect(serializeImportMovement(r.movement)).toBe(ligne);
    expect(r.quantityAmbiguous).toBe(true);
  });

  it('signalée « à vérifier » dans la preview (même signal que les charges ambiguës)', () => {
    expect(day('- 15/12 cal Row').warnings).toContain('charge-order-ambiguous');
  });

  it('deux valeurs égales : une seule quantité, sans signalement', () => {
    const r = parse('- 20/20 cal Bike');
    expect(serializeImportMovement(r.movement)).toBe('20 cal Bike Erg');
    expect(r.quantityAmbiguous).toBe(false);
    expect(day('- 20/20 cal Bike').warnings).not.toContain('charge-order-ambiguous');
  });

  it('sans unité m/cal, rien ne change (`8/8`, `8/bras`)', () => {
    expect(parse('- 8/8 Single leg deadlift').movement.reps).toBe('8/8');
    expect(parse('- 8/bras Tirage').quantityAmbiguous).toBe(false);
  });
});
