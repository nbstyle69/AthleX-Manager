// Import PDF : un % du 1RM par série (nbstyle69/athlex-app#746), valeurs fictives.
// Ce que le cas base-34 du banc ne montre pas, puis le bout en bout jusqu'à l'éditeur.
import { runImport } from '@/lib/importEval/score';
import { hasUnstructuredStrength, importPctPatch, importPctText, serializeImportStrength } from '@/lib/pdfImport/serialize';
import { parseStrengthLine } from '@/lib/pdfImport/strength';
import type { ParsedStrength } from '@/lib/pdfImport/types';
import { strengthPctError, strengthPctText, strengthRowError, strengthRowsFromLines, serializeStrengthRow, setStrengthPct } from '@/lib/wodEditorLines';

const opts = { synonyms: {}, typoFixes: {} };
const lu = (l: string, o = {}) => parseStrengthLine(l, { ...opts, ...o })!;
const ecrit = (s: ParsedStrength) => serializeImportStrength([s]);
const semaine = (...lignes: string[]) => runImport([
  { index: 1, text: 'PROFIL B\nBox Démo — semaine type\n« Un pas après l\'autre »' },
  { index: 2, text: ['DELOAD', 'lundi', '🎯 SQUAT X PAG', ...lignes].join('\n') },
], '2027-01-04');

describe('lecture', () => {
  it('S = 1 : une série par % ; percent reste null, rien en note', () => {
    expect(lu('- 1X2 Push Press @35% / 55% / 65%')).toMatchObject({ exercise: 'Push Press', sets: 3, reps: 2, percent: null, loads: [35, 55, 65], charge_note: null });
  });
  it('S = N, « % » seul en fin, virgule', () => {
    expect(lu('- 2X4 Push Press @52,5/62%')).toMatchObject({ sets: 2, reps: 4, loads: [52.5, 62] });
  });
  it.each([
    ['compte faux', '- 4X2 Push Press @52%/62%', 4, '52%/62%'],
    ['sans % en fin', '- 1X2 Push Press @52%/62', 1, '52%/62'],
    ['valeur nulle', '- 1X2 Push Press @0%/62%', 1, '0%/62%'],
    ['fourchette de séries', '- 2 à 3X2 Push Press @52%/62%/72%', 3, '2 à 3 séries'],
    ['gymnastique', '- 1X5 Toes-to-Bar @25%/35%', 1, '25%/35%'],
    ['complexe', '- 1X1 Push Press + Mouvement Inconnu @52%/62%', 1, '52%/62%'],
    ['kg ♀ / ♂', '- 1X2 Push Press @15/20kg', 1, '15/20kg'],
  ])('%s : comportement actuel, en note', (_, l, sets, note) => {
    const s = lu(l);
    expect(s).not.toHaveProperty('loads');
    expect(s.sets).toBe(sets);
    expect(s.charge_note).toContain(note);
    expect(ecrit(s)).toMatchObject({ lines: [], unstructured: [expect.stringContaining(note)] });
  });
  it('sans S X R écrit : rien n\'est deviné, même avec les rounds du format', () => {
    expect(lu('- 1 Push Press @52%/62%', { defaultSets: 2 })).not.toHaveProperty('loads');
  });
  it('RM d\'un autre mouvement : en note ; RM du mouvement lui-même : liste', () => {
    expect(lu('- 1X1 Push Press @52%/62% (RM Push Jerk)')).not.toHaveProperty('loads');
    expect(lu('- 1X1 Push Press @52%/62% (RM Push Press)')).toMatchObject({ sets: 2, loads: [52, 62], charge_note: null });
  });
  it('mouvement écrit en titre de sous-bloc : lu, sauf complexe ou gymnastique', () => {
    const d = (titre: string) => semaine(`2) ${titre}`, '- 1X1 @52%/62%').rows[0];
    expect(d('PUSH PRESS').description).toBe('Push Press — 2 × 1 @ 52 / 62 %1RM');
    for (const t of ['COMPLEXE', 'TOES-TO-BAR']) {
      expect(d(t).description).toBeNull();
      expect(d(t).notes).toMatch(/- 1×1 .+ \(52%\/62%\)$/);
    }
  });
});

describe('écriture', () => {
  it('consigne sur la ligne : gardée en note, sans la liste', () => {
    expect(ecrit(lu('- 1X2 Push Press (+ lourd) @52%/62%'))).toMatchObject({
      lines: ['Push Press — 2 × 2 @ 52 / 62 %1RM'], unstructured: [], instructionNotes: ['Push Press : + lourd'],
    });
  });
  it('séries ou mouvement changés dans la preview : la liste entière part en notes', () => {
    const s = lu('- 1X2 Push Press @52%/62%');
    expect(ecrit({ ...s, sets: 3 })).toMatchObject({ lines: [], unstructured: ['3×2 Push Press @ 52 / 62 %'] });
    expect(ecrit({ ...s, exercise: 'Toes-to-Bar' })).toMatchObject({ lines: [], unstructured: ['2×2 Toes-to-Bar @ 52 / 62 %'] });
  });
  it('champ % de la preview : montre la liste, se modifie, ignore une saisie illisible', () => {
    const s = lu('- 1X2 Push Press @52%/62%');
    expect(importPctText(s)).toBe('52 / 62');
    expect(importPctText({ percent: 72.5 })).toBe('72.5');
    expect(importPctText({ percent: null })).toBe('');
    expect(importPctPatch('52 / 67')).toEqual({ percent: null, loads: [52, 67] });
    expect(importPctPatch('70')).toEqual({ percent: 70, loads: undefined });
    expect(importPctPatch('')).toEqual({ percent: null, loads: undefined });
    expect(importPctPatch('52 / ')).toBeNull();
    expect(ecrit({ ...s, ...importPctPatch('70') }).lines).toEqual(['Push Press — 2 × 2 @ 70 %1RM']);
  });
});

describe('bout en bout : PDF → box_wods → éditeur', () => {
  it('trois montées du même mouvement : trois lignes dans l\'ordre, listes affichées sans erreur, réécrites à l\'identique', () => {
    const { rows, entries } = semaine('- 1X3 Push Press @35% / 45% / 55%', '- 1X2 Push Press @55% / 65% / 75% / 78%', '- 1X1 Push Press @78% / 83% RPE 9');
    expect(rows).toHaveLength(1);
    const lignes = rows[0].description!.split('\n');
    expect(lignes).toEqual([
      'Push Press — 3 × 3 @ 35 / 45 / 55 %1RM',
      'Push Press — 4 × 2 @ 55 / 65 / 75 / 78 %1RM',
      'Push Press — 2 × 1 @ 78 / 83 %1RM — charge RPE 9',
    ]);
    expect(rows[0].notes).toBeNull();
    expect(hasUnstructuredStrength(entries[0])).toBe(false);
    expect(entries[0].warnings).toEqual([]);
    expect(rows[0].wod_json.strength.map(s => s.loads)).toEqual([[35, 45, 55], [55, 65, 75, 78], [78, 83]]);
    expect(rows[0].wod_json.free_text).toEqual([]);

    const champs = strengthRowsFromLines(lignes);
    expect(champs.map(strengthPctText)).toEqual(['35 / 45 / 55', '55 / 65 / 75 / 78', '78 / 83']);
    champs.forEach((r, i) => {
      // Ligne touchée (le texte d'origine n'est plus repris) : ni erreur, ni changement.
      const touche = setStrengthPct(champs, i, strengthPctText(r))[i];
      expect(touche.raw).toBeUndefined();
      expect([strengthPctError(touche), strengthRowError(touche)]).toEqual([null, null]);
      expect(serializeStrengthRow(touche)).toBe(lignes[i]);
    });
    expect(champs.map(serializeStrengthRow)).toEqual(lignes);
  });
});
