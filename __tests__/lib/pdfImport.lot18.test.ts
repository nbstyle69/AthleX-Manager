import { parseMovementLine, resolveMovementName, splitImplements } from '@/lib/pdfImport/movements';
import { parseStrengthLine } from '@/lib/pdfImport/strength';
import { detectComposite } from '@/lib/pdfImport/composite';
import { kplusPerf } from '@/lib/pdfImport/profiles/kplus-perf';

/** nbstyle69/AthleX-Manager#543 (lot 18), valeurs fictives : ce que les cas du banc ne montrent pas. */
const opts = { chargeOrder: 'FH' as const, synonyms: kplusPerf.synonyms, typoFixes: kplusPerf.typoFixes };

describe('rounds impairs / pairs', () => {
  const block = (head: string) => detectComposite([head, 'ROUNDS IMPAIRES :', 'AMRAP', '- 7 Sit-ups', 'ROUNDS PAIRES :', '- 9 Box Jumps']);
  it("fourchette : borne haute, en-tête en note ; nombre seul : pas de note d'en-tête", () => {
    expect(block("5 à 7 Rounds de 2' ON :")).toMatchObject({ rounds: 7, roundSec: 120, range: { label: '5 à 7', note: "5 à 7 Rounds de 2' ON" } });
    expect(block("5 Rounds de 2' ON :")).toMatchObject({ rounds: 5, roundSec: 120, range: null });
  });
});

describe('matériel au choix', () => {
  it.each([
    ['DB/KB Thruster'],               // barre seule : comportement actuel
    ['KB or DB Thruster or Burpees'], // une autre alternative suit
    ['KB Swing or DB Thruster'],      // deux mouvements : règle du lot 12
    ['Alt KB or DB Thruster'],        // autre qualificatif devant
  ])('forme non reconnue : %s', name => expect(splitImplements(name)).toBeNull());
  it('jamais une entrée DB si DB n\'est pas écrit', () => {
    expect(splitImplements('KB ou objet Strict Press')).toEqual({ name: 'Strict Press', note: 'KB ou objet' });
  });
  it('musculation : même règle, charge gardée', () => {
    expect(parseStrengthLine('- 4X6 KB or DB Thruster @RPE 7', opts)).toMatchObject({ exercise: 'DB Thruster', sets: 4, reps: 6, rpe: '7', alt_note: 'DB Thruster : KB ou DB' });
  });
});

describe('résolution', () => {
  it('KB ne va jamais vers DB, ni DB vers KB ; les entrées KB et le flou restent', () => {
    expect(resolveMovementName('KB Push Press')).toEqual({ name: 'KB Push Press', resolved: false });
    expect(resolveMovementName('DB Cyclist Squat').name).not.toBe('KB Cyclist Squat');
    expect(resolveMovementName('KB Cyclist Squats')).toEqual({ name: 'KB Cyclist Squat', resolved: true });
    expect(resolveMovementName('DB Push Pres')).toEqual({ name: 'DB Push Press', resolved: true });
  });
  it('pluriel d\'un synonyme français, accents compris', () => {
    for (const n of ['Élévation latérale', 'Élévations latérales', 'élévation latérales']) {
      expect(resolveMovementName(n)).toEqual({ name: 'Lateral Raise', resolved: true });
    }
    expect(resolveMovementName('Développés couchés').name).toBe('Bench Press');
  });
  it('mot répété écrit une fois ; mots différents inchangés', () => {
    expect(parseMovementLine('- 8 Deadlift deadlift', opts)!.movement.name).toBe('Deadlift');
    expect(resolveMovementName('Sumo Deadlift deadlift').name).toBe('Sumo Deadlift');
    expect(resolveMovementName('Push Press').name).toBe('Push Press');
    expect(resolveMovementName('Zig Zigzag')).toEqual({ name: 'Zig Zigzag', resolved: false });
  });
});
