import { buildTitle, parseDocument } from '@/lib/pdfImport/core';
import { entryToBoxWod } from '@/lib/pdfImport/serialize';
import { kplusPerf } from '@/lib/pdfImport/profiles/kplus-perf';
import { lostText } from '@/lib/importEval/score';
import type { FormatDetection } from '@/lib/pdfImport/formats';

/**
 * Lot 10 de nbstyle69/AthleX-Manager#521 — titres et intitulés de sous-bloc
 * (valeurs fictives).
 */

const day = (section: string, ...lines: string[]) => parseDocument([
  { index: 1, text: 'K+ PERF\nPROGRAMMATION S41' },
  { index: 2, text: `LUNDI | S41\n🎯 ${section}\n${lines.join('\n')}` },
], kplusPerf, '2026-10-05').entries.map(e => ({ e, row: entryToBoxWod(e, { boxId: 'b', userId: 'u', sourcePdfUrl: null, sortOrder: 0 }) }));

describe('décision 1 — suffixe du format de la séance importée', () => {
  it("fenêtre : « (Fenêtre N') », jamais le format de sa première partie", () => {
    const [{ row }] = day('METCON', "Dans une fenêtre de 20' :", "AMRAP 6' :", '- 8 Burpees', "3' REST", "EMOM 6' :", '- 10 Air Squats');
    expect(row.title).toBe("METCON — Burpees & Air Squats (Fenêtre 20')");
    expect(row.title).not.toMatch(/AMRAP/);
  });
  it("rounds impairs / pairs sans format écrit : « (N × D' ON) »", () => {
    const [{ row }] = day('METCON', "8 Rounds de 2' ON :", 'Rounds impairs :', "AMRAP 2'", '- 10 Box Jumps', 'Rounds pairs :', '- 12 Cal Bike');
    expect(row.title).toBe("METCON — Box Jumps & Bike Erg (8 × 2' ON)");
  });
  it('rounds impairs / pairs avec un format écrit : suffixe de ce format', () => {
    const [{ row }] = day('METCON', '6 Rounds For Time', 'Rounds impairs :', '- 12 Burpees', 'Rounds pairs :', '- 15 Air Squats');
    expect(row.title).toBe('METCON — Burpees & Air Squats (6 Rounds For Time)');
  });
  it('intervalles en Tabata : « (Tabata W/R × N) », avec ses valeurs', () => {
    const [{ row }] = day('METCON', '40" ON / 20" OFF X 24 Rounds :', 'INT 1 : Row', 'INT 2 : Air Squats');
    expect(row.title).toBe('METCON — Row & Air Squats (Tabata 40/20 × 24)');
  });
  it('autres formats : suffixe inchangé', () => {
    expect(day('METCON', "AMRAP 12'", '- 10 Burpees')[0].row.title).toBe("METCON — Burpees (AMRAP 12')");
  });
});

describe('décision 2 — intitulés de sous-bloc', () => {
  it('chaque sous-bloc qui ouvre une séance lui donne son titre', () => {
    const out = day('GYM', '1) PULL-UPS', "EMOM 8'", '- 5 Pull-ups', '2) DIPS', "EMOM 6'", '- 8 Ring Dips');
    expect(out.map(o => o.row.title)).toEqual(["GYM — PULL-UPS (EMOM 8')", "GYM — DIPS (EMOM 6')"]);
  });
  it('un intitulé suivi d’un autre, sans contenu : en notes de la séance suivante, tel qu’écrit, sans séance vide', () => {
    const out = day('GYM', '1) PULL-UPS', "EMOM 8'", '- 5 Pull-ups', '2) CORE', '3) T2B', "AMRAP 5'", '- 10 Toes to Bar');
    expect(out).toHaveLength(2);
    expect(out[1].row).toMatchObject({ title: "GYM — T2B (AMRAP 5')", notes: '2) CORE' });
    expect(lostText(out[1].e, out[1].row)).toEqual([]);
  });
  it('sous-blocs regroupés en une séance : leurs intitulés dans le titre, à la place des noms de mouvements', () => {
    const [{ e, row }] = day('HALTERO', '1) PUSH PRESS', '- 5X3 Push Press @70%', '2) STRICT PRESS', '- 4X5 Strict Press @60%');
    expect(row.title).toBe('HALTERO — PUSH PRESS & STRICT PRESS');
    expect(lostText(e, row)).toEqual([]);
  });
  it('un sous-bloc vide dans une séance regroupée : en notes, pas dans le titre', () => {
    const [{ row }] = day('HALTERO', '1) PUSH PRESS', '- 5X3 Push Press @70%', '2) MOBILITE', '3) STRICT PRESS', '- 4X5 Strict Press @60%');
    expect(row).toMatchObject({ title: 'HALTERO — PUSH PRESS & STRICT PRESS', notes: '2) MOBILITE' });
  });
});

describe('décision 3 — jamais de titre inventé, jamais de doublon', () => {
  const fmt = { type: null, timecapSec: null, rounds: null, emomIntervalMin: null, tabataWorkSec: null, tabataRestSec: null, intervalNote: null, rests: [], warnings: [], matched: false, scored: false } as FormatDetection;
  const base: Omit<Parameters<typeof buildTitle>[0], 'section' | 'subTitle'> = {
    block: null, movements: [], musculation: [], format: fmt, formatLabel: null, bodyText: '', option: null,
  };
  it('un titre qui contient déjà l’intitulé ne le répète pas', () => {
    expect(buildTitle({ ...base, section: 'GYM T2B', subTitle: 'T2B' })).toBe('GYM T2B');
    expect(buildTitle({ ...base, section: 'HALTERO', subTitle: null, subTitles: ['HALTERO', 'JERK', 'JERK'] })).toBe('HALTERO — JERK');
  });
  it('seuls les mots écrits : la consigne entre parenthèses d’un intitulé reste hors du titre', () => {
    expect(buildTitle({ ...base, section: 'HALTERO', subTitle: null, subTitles: ['SNATCH', 'SNATCH RENFO (si temps)'] }))
      .toBe('HALTERO — SNATCH & SNATCH RENFO');
  });
});
