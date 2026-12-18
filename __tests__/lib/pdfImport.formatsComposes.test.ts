import { parseDocument } from '@/lib/pdfImport/core';
import { detectComposite } from '@/lib/pdfImport/composite';
import { extractRests } from '@/lib/pdfImport/formats';
import { entryToBoxWod } from '@/lib/pdfImport/serialize';
import { kplusPerf } from '@/lib/pdfImport/profiles/kplus-perf';
import { lostText } from '@/lib/importEval/score';

/**
 * Lot 9 de nbstyle69/AthleX-Manager#521 — formats composés (valeurs fictives).
 */

const day = (section: string, ...lines: string[]) => parseDocument([
  { index: 1, text: 'K+ PERF\nPROGRAMMATION S41' },
  { index: 2, text: `LUNDI | S41\n🎯 ${section}\n${lines.join('\n')}` },
], kplusPerf, '2026-10-05').entries.map(e => ({ e, row: entryToBoxWod(e, { boxId: 'b', userId: 'u', sourcePdfUrl: null, sortOrder: 0 }) }));

describe('décision 1 — fenêtre en plusieurs parties', () => {
  const src = ["Dans une fenêtre de 20' :", "AMRAP 6' :", '- 10 Wall Balls (6/9kg)', '- 8 Burpees', "3' REST",
    "5 Rounds de 1' ON / 20\" OFF :", '- 12 Cal Row', '- 6 Thrusters (30/43kg)'];
  it('une séance Personnalisé, time cap = fenêtre, sans classement ni score', () => {
    const out = day('METCON', ...src);
    expect(out).toHaveLength(1);
    expect(out[0].row).toMatchObject({ wod_type: 'custom', time_cap_seconds: 1200, rounds: null, leaderboard_enabled: false, score_type: null });
  });
  it('toutes les lignes de mouvement par l’éditeur, dans l’ordre', () => {
    expect(day('METCON', ...src)[0].row.description)
      .toBe('10 Wall Balls (9/6 kg)\n8 Burpees\n12 cal Row\n6 Thruster (43/30 kg)');
  });
  it('la structure en notes, une ligne par partie, repos entre les parties', () => {
    expect(day('METCON', ...src)[0].row.notes)
      .toBe("Dans une fenêtre de 20'\nPartie 1 : AMRAP 6'\nRepos 3'\nPartie 2 : 5 Rounds de 1' ON / 20\" OFF");
  });
  it('durées sans mouvement : en notes, telles qu’écrites', () => {
    const [{ e, row }] = day('RUN', "Dans une fenêtre de 18' :", "10' lent", "8' rapide");
    expect(row).toMatchObject({ wod_type: 'custom', time_cap_seconds: 1080, description: null, notes: "Dans une fenêtre de 18'\n10' lent\n8' rapide" });
    expect(lostText(e, row)).toEqual([]);
  });
  it('« Partie N : » sans format : la partie porte ses mouvements tels qu’écrits', () => {
    const [{ row }] = day('METCON', "Dans une fenêtre de 12' :", 'Partie 1 :', '- 1000m Row', 'Partie 2 : AMRAP du temps restant', '- 5 Pull-ups');
    expect(row.notes).toBe("Dans une fenêtre de 12'\nPartie 1 : 1000m Row\nPartie 2 : AMRAP du temps restant");
  });
  it('une fenêtre à une seule partie n’est pas un format composé', () => {
    expect(detectComposite(["Dans une fenêtre de 12' :", '- 1000m Row'])).toBeNull();
  });
});

describe('décision 2 — rounds impairs / pairs', () => {
  const src = ["8 Rounds de 2' ON :", 'Rounds impairs :', "AMRAP 2'", '- 8 Hang Power Clean @40/60kg', '- 10 Box Jumps',
    'Rounds pairs :', 'AMRAP :', '- 12 Cal Bike', 'ATTENTION : garder le même rythme'];
  it('une séance Personnalisé, rounds = N, time cap = rounds × durée', () => {
    const out = day('METCON', ...src);
    expect(out).toHaveLength(1);
    expect(out[0].row).toMatchObject({ wod_type: 'custom', rounds: 8, time_cap_seconds: 960, leaderboard_enabled: false });
  });
  it('mouvements impairs puis pairs ; sous-en-têtes hors de la description', () => {
    const { row } = day('METCON', ...src)[0];
    expect(row.description).toBe('8 Hang Power Clean (60/40 kg)\n10 Box Jumps\n12 cal Bike Erg');
    expect(row.description).not.toMatch(/AMRAP/);
  });
  it('notes : impairs, pairs, puis la consigne', () => {
    expect(day('METCON', ...src)[0].row.notes).toBe(
      "Rounds impairs : AMRAP 2' · 8 Hang Power Clean @40/60kg · 10 Box Jumps\nRounds pairs : AMRAP · 12 Cal Bike\n\nATTENTION : garder le même rythme");
  });
  it('« N Rounds For Time » + impairs / pairs : le format écrit garde son Type, la structure va en notes', () => {
    const { row } = day('METCON', "6 Rounds For Time (TC 18')", 'Rounds impairs :', '- 12 Burpees', 'Rounds pairs :', '- 15 Air Squats')[0];
    expect(row).toMatchObject({ wod_type: 'for-time', rounds: 6, time_cap_seconds: 1080, notes: 'Rounds impairs : 12 Burpees\nRounds pairs : 15 Air Squats' });
  });
});

describe('décision 3 — intervalles en Tabata', () => {
  const src = ['40" ON / 20" OFF X 24 Rounds :', 'INT 1 : Cal Row', 'INT 2 : Dumbbell Snatch (50/35 lbs)', 'INT 3 : Air Squats', 'INT 4 : Bike (CAP à 12)'];
  it('Tabata W/R × N, time cap = N × (W + R)', () => {
    expect(day('METCON', ...src)[0].row).toMatchObject({
      wod_type: 'tabata', tabata_work_seconds: 40, tabata_rest_seconds: 20, rounds: 24, time_cap_seconds: 1440, score_type: 'reps',
    });
  });
  it('mouvements des INT par l’éditeur, dans l’ordre, durée de travail en quantité', () => {
    expect(day('METCON', ...src)[0].row.description).toBe('40 s Row\n40 s Dumbbell Snatch\n40 s Air Squats\n40 s Bike Erg');
  });
  it('rotation et éléments non portés en notes ; jamais de conversion lbs → kg', () => {
    const { e, row } = day('METCON', ...src)[0];
    expect(row.notes).toBe('Rotation : INT 1 à INT 4, un intervalle par mouvement\nRow : Cal\nDumbbell Snatch : 50/35 lbs\nBike Erg : CAP à 12');
    expect(`${row.description}\n${row.notes}`).not.toMatch(/kg/);
    expect(lostText(e, row)).toEqual([]);
  });
  it('INT de repos : en notes', () => {
    expect(day('METCON', '30" ON / 10" OFF X 40 Rounds', 'INT 1 : Row', 'INT 2 : Rest')[0].row.notes)
      .toBe('Rotation : INT 1 à INT 2, un intervalle par mouvement\nINT 2 : repos');
  });
  it('ON / OFF sans INT : pas un format composé (comportement actuel)', () => {
    expect(detectComposite(['30" ON / 10" OFF X 8', '- 10 Burpees'])).toBeNull();
  });
});

describe('décision 4 — fourchette de repos', () => {
  it('les deux bornes', () => {
    expect(extractRests("1' à 2' Rest Each Rounds")).toEqual(["1' à 2' entre les rounds"]);
    expect(extractRests("2' Rest Each Rounds")).toEqual(["2' entre rounds"]);
  });
  it('dans les notes de la séance', () => {
    expect(day('METCON', '5 Rounds For Time', '- 10 Burpees', "1' à 2' Rest Each Rounds")[0].row.notes)
      .toBe("Repos : 1' à 2' entre les rounds");
  });
});
