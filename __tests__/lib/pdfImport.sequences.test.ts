import { parseDocument } from '@/lib/pdfImport/core';
import { parseMovementLine, parsePauseSequence } from '@/lib/pdfImport/movements';
import { entryToBoxWod } from '@/lib/pdfImport/serialize';
import { kplusPerf } from '@/lib/pdfImport/profiles/kplus-perf';
import { lostText, runImport } from '@/lib/importEval/score';

/**
 * Lot 14 de nbstyle69/AthleX-Manager#521 — séquences avec pauses
 * (`Q Mvt / R" Pause / Q Mvt …`), valeurs fictives.
 */

const FH = { chargeOrder: 'FH' as const, synonyms: kplusPerf.synonyms, typoFixes: kplusPerf.typoFixes };
const pages = (section: string, lines: string[]) => [
  { index: 1, text: 'K+ PERF\nPROGRAMMATION S41' },
  { index: 2, text: `LUNDI | S41\n🎯 ${section}\n${lines.join('\n')}` },
];
const day = (section: string, ...lines: string[]) => {
  const e = parseDocument(pages(section, lines), kplusPerf, '2026-10-05').entries[0];
  return entryToBoxWod(e, { boxId: 'b', userId: 'u', sourcePdfUrl: null, sortOrder: 0 });
};
const lost = (section: string, ...lines: string[]) => {
  const r = runImport(pages(section, lines), '2026-10-05');
  return r.entries.flatMap((e, i) => lostText(e, r.rows[i]));
};

describe('décision 1 — gymnastique en % du max : « Mvt — N × P % du max » + note', () => {
  const line = '- 25% RMU / 10" Pause / 25% RMU / 10" Pause / 25% RMU (CAP à 4)';
  it('ligne Musculation de l\'éditeur, pause puis plafond tels qu\'écrits en note', () => {
    const row = day('GYM', '3 Rounds :', line);
    expect(row.description).toBe('Ring Muscle-ups — 3 × 25 % du max');
    expect(row.notes).toBe('Ring Muscle-ups : 10" de pause entre les séries, CAP à 4');
  });
  it('N = nombre de répétitions de la séquence, pas l\'en-tête', () => {
    expect(day('GYM', '5 Rounds :', '- 30% RMU / 15" Pause / 30% RMU').description).toBe('Ring Muscle-ups — 2 × 30 % du max');
  });
  it('plafond dont la parenthèse est coupée par le PDF : la fin `4)` n\'est pas un sous-bloc', () => {
    const row = day('GYM', '2) RMU', '2 Rounds :', '- 20% RMU / 15" Pause / 20% RMU / 15" Pause / 20% RMU (CAP à', '4)');
    expect(row.description).toBe('Ring Muscle-ups — 3 × 20 % du max');
    expect(row.notes).toBe('Ring Muscle-ups : 15" de pause entre les séries, CAP à 4');
  });
  it('% sur un mouvement hors gymnastique : comportement actuel', () => {
    expect(parsePauseSequence('30% Deadlift / 10" Pause / 30% Deadlift')).toBeNull();
  });
});

describe('décision 2 — quantité : N × Q dans la même unité + note', () => {
  it('distance en m, dans le bloc où elle était', () => {
    const row = day('GYM', '3 Rounds', '- 3m HSW / 20" Pause / 3m HSW / 20" Pause / 3m HSW');
    expect(row).toMatchObject({ block_name: 'skill-gym', description: '9 m Handstand Walk', notes: 'Handstand Walk : en 3 × 3 m, 20" de pause' });
  });
  it('calories et reps', () => {
    const row = day('METCON', '4 Rounds', '- 12 Cal Row / 20" Pause / 12 Cal Row', '- 10 Burpees / 10" Pause / 10 Burpees / 10" Pause / 10 Burpees');
    expect(row.description).toBe('24 cal Row\n30 Burpees');
    expect(row.notes).toBe('Row : en 2 × 12 cal, 20" de pause\nBurpees : en 3 × 10 reps, 10" de pause');
  });
  it('« Mvt / » n\'est jamais un nom de mouvement', () => {
    expect(parseMovementLine('- 4m HSW / 15" Pause / 4m HSW', FH)!.movement).toMatchObject({ name: 'Handstand Walk', reps: '8 m', seq_count: 2 });
  });
});

describe('décision 3 — répétitions ou pauses différentes : comportement actuel', () => {
  it.each([
    ['quantités différentes', '12 Cal Row / 20" Pause / 10 Cal Row'],
    ['mouvements différents', '4m HSW / 20" Pause / 4m Bear Crawl'],
    ['pauses différentes', '8 Burpees / 10" Pause / 8 Burpees / 20" Pause / 8 Burpees'],
  ])('%s : pas de séquence, jamais de total', (_, l) => {
    expect(parsePauseSequence(l)).toBeNull();
    const row = day('METCON', '4 Rounds', `- ${l}`);
    expect(row.description).not.toMatch(/^(?:22|20|24|10 m) /);
    expect(row.notes ?? '').not.toMatch(/de pause/);
  });
});

describe('décision 4 — deux en-têtes `N Rounds :` successifs', () => {
  it('le second ouvre une séquence traitée : structure en notes, telle qu\'écrite', () => {
    const row = day('GYM', '3 Rounds :', '- 6m HSW / 10" Pause / 6m HSW', '1 Round :', '- 30% RMU / 15" Pause / 30% RMU / 15" Pause / 30% RMU');
    expect(row.description).toBe('Ring Muscle-ups — 3 × 30 % du max\n12 m Handstand Walk');
    expect(row.notes).toBe('1 Round : Ring Muscle-ups\nRing Muscle-ups : 15" de pause entre les séries\nHandstand Walk : en 2 × 6 m, 10" de pause');
  });
  it('lignes ordinaires : en-tête gardé en note avec ses mouvements (lot 16)', () => {
    expect(day('GYM', '3 Rounds :', '- 10 Burpees', '2 Rounds :', '- 10 Air Squats', '- 8 Sit-ups').notes).toBe('2 Rounds : Air Squats, Sit-ups');
    expect(lost('GYM', '3 Rounds :', '- 10 Burpees', '2 Rounds :', '- 10 Air Squats')).toEqual([]);
  });
});

describe('décision 5 — rien du PDF ne se perd', () => {
  it('séquences traitées et non traitées : contrôle de conservation à 0', () => {
    expect(lost('GYM', '3 Rounds :', '- 4m HSW / 15" Pause / 4m HSW / 15" Pause / 4m HSW', '1 Round :', '- 25% RMU / 10" Pause / 25% RMU (CAP à 4)')).toEqual([]);
    expect(lost('METCON', '4 Rounds', '- 4m HSW / 20" Pause / 4m Bear Crawl', '- 8 Burpees / 10" Pause / 8 Burpees / 20" Pause / 8 Burpees')).toEqual([]);
  });
});
