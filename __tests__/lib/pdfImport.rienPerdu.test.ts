import { parseDocument } from '@/lib/pdfImport/core';
import { parseStrengthLine } from '@/lib/pdfImport/strength';
import { entryToBoxWod, serializeImportStrength } from '@/lib/pdfImport/serialize';
import { kplusPerf } from '@/lib/pdfImport/profiles/kplus-perf';
import { lostText, conservationTokens } from '@/lib/importEval/score';
import type { ImportEntry } from '@/lib/pdfImport/types';

/**
 * Lot 8 de nbstyle69/AthleX-Manager#521 — aucune information du PDF perdue :
 * ce qui est écrit se retrouve sur la ligne ou dans les notes coach.
 */

const opts = { synonyms: kplusPerf.synonyms, typoFixes: kplusPerf.typoFixes, defaultSets: null };
const write = (l: string) => serializeImportStrength([parseStrengthLine(l, opts)!]);
const day = (section: string, ...lines: string[]) => {
  const e = parseDocument([
    { index: 1, text: 'K+ PERF\nPROGRAMMATION S41' },
    { index: 2, text: `LUNDI | S41\n🎯 ${section}\n${lines.join('\n')}` },
  ], kplusPerf, '2026-10-05').entries[0];
  return { e, row: entryToBoxWod(e, { boxId: 'b', userId: 'u', sourcePdfUrl: null, sortOrder: 0 }) };
};

describe('décision 1 — RPE avec une charge : la charge libre réunit tout', () => {
  it.each([
    ['- 4X2 Power Clean @75-80% RPE 8', 'Power Clean — 4 × 2 @ 80 %1RM — charge 75-80 % · RPE 8'],
    ['- 4X2 Power Clean @75-80% (RPE 8)', 'Power Clean — 4 × 2 @ 80 %1RM — charge 75-80 % · RPE 8'],
    ['- 3X3 Back Squat @80% RPE 7', 'Back Squat — 3 × 3 @ 80 %1RM — charge RPE 7'],
  ])('%s', (src, ligne) => {
    const out = write(src);
    expect(out.lines).toEqual([ligne]);
    expect([...out.chargeNotes, ...out.instructionNotes, ...out.unstructured]).toEqual([]);
  });
  it('un RPE seul après le @ reste lu comme avant', () => {
    expect(write('- 5X3 Back Squat @RPE 9').lines).toEqual(['Back Squat — 5 × 3 — charge RPE 9']);
  });
});

describe('décision 2 — autre consigne : « <Mouvement> : <consigne> » en notes', () => {
  it('avec une fourchette', () => {
    expect(write('- 4X2 Hang Clean @75-85% (départ du rack)')).toMatchObject({
      lines: ['Hang Clean — 4 × 2 @ 85 %1RM — charge 75-85 %'], instructionNotes: ['Hang Clean : départ du rack'],
    });
  });
  it('avec un % simple', () => {
    expect(write('- 4X3 Front Squat @70% (pause 2" en bas)')).toMatchObject({
      lines: ['Front Squat — 4 × 3 @ 70 %1RM'], instructionNotes: ['Front Squat : pause 2" en bas'], chargeNotes: [],
    });
  });
  it('une ligne de notes par consigne dans la séance', () => {
    const { row } = day('HALTERO', '- 4X2 Hang Clean @75-85% (départ du rack)', '- 4X3 Front Squat @70% (pause 2" en bas)');
    expect(row.notes).toBe('Hang Clean : départ du rack\nFront Squat : pause 2" en bas');
  });
  it('consigne d’un en-tête de sous-bloc : jamais effacée', () => {
    const { e, row } = day('HALTERO', '1) SNATCH (montée progressive)', '- 5X2 Power Snatch @70%');
    expect(row.notes).toContain('Snatch : montée progressive');
    expect(lostText(e, row)).toEqual([]);
  });
});

describe('décision 3 — qualificatif de gymnastique dans la charge libre', () => {
  it('fourchette + UBK', () => {
    expect(day('GYM', "EMOM 8'", '- 20-25% T2B (série max UBK)').row)
      .toMatchObject({ description: 'Toes-to-Bar — 8 × 25 % du max — charge 20-25 % du max UBK', notes: null });
  });
  it('% simple + strict', () => {
    expect(day('GYM', "EMOM 8'", '- 30% HSPU (série max strict)').row)
      .toMatchObject({ description: 'Handstand Push-ups — 8 × 30 % du max — charge 30 % du max strict', notes: null });
  });
});

describe('contrôle de conservation (banc)', () => {
  const entry = (source_lines: string[]): ImportEntry => ({
    key: 'k', date: '2026-10-05', order: 1, block: 'skill-haltero', type: 'strength', title: 'T', movements: [], musculation: [],
    timecap: null, rounds: null, emom_interval_minutes: null, tabata_work_seconds: null, tabata_rest_seconds: null,
    notes_coach: '', video_url: null, groups: [], programs: [], published: true, rank: false,
    source_profile: 'kplus-perf', source_page: 1, warnings: [], source_lines,
  });
  const out = (description: string, notes: string | null = null, extra: Record<string, number | null> = {}) => ({
    title: 'HALTERO', description, notes, time_cap_seconds: null, rounds: null, emom_interval_minutes: null,
    tabata_work_seconds: null, tabata_rest_seconds: null, ...extra,
  });

  it('les trois pertes connues sont détectées', () => {
    expect(lostText(entry(['- 4X2 Power Clean @75-80% RPE 8']), out('Power Clean — 4 × 2 @ 80 %1RM', 'Charges : Power Clean 4×2 : 75-80 %')))
      .toEqual([{ line: 1, missing: ['rpe', '8'] }]);
    expect(lostText(entry(['- 4X2 Hang Clean @75-85% (départ du rack)']), out('Hang Clean — 4 × 2 @ 85 %1RM', 'Charges : Hang Clean 4×2 : 75-85 %')))
      .toEqual([{ line: 1, missing: ['depart', 'rack'] }]);
    expect(lostText(entry(['- 20-25% T2B (série max UBK)']), out('Toes-to-Bar — 8 × 25 % du max', 'Toes-to-Bar : 20-25 % du max')))
      .toEqual([{ line: 1, missing: ['ubk'] }]);
  });
  it('un RPE perdu n’est pas masqué par le RPE d’une autre ligne (comptage par occurrence)', () => {
    const lost = lostText(entry(['- 4X2 Power Clean @75-80% RPE 8', '- 4X2 Squat Clean @80% (RPE 8)']),
      out('Power Clean — 4 × 2 @ 80 %1RM\nSquat Clean — 4 × 2 @ 80 %1RM — charge RPE 8', 'Charges : Power Clean 4×2 : 75-80 %'));
    expect(lost).toHaveLength(1);
  });
  it('normalisation : colonnes du format, repos, numéro de sous-bloc, unités, paires égales, noms résolus', () => {
    expect(lostText(entry(["For Time (TC 12')", "2' REST", '2) SNATCH PULL', '- 12 Deadlifts ♀60kg / ♂90kg', '- 20/20 cal Bike', '- 10 T2B']),
      { ...out('Snatch High Pull — 4 × 3\n12 Deadlift (90/60 kg)\n20 cal Bike Erg\n10 Toes-to-Bar', "Repos : 2'", { time_cap_seconds: 720 }), title: 'METCON — Deadlift (For Time)' }))
      .toEqual([]);
  });
  it('accents, casse et ponctuation ignorés', () => {
    expect(conservationTokens('Départ du RACK !')).toEqual(['depart', 'du', 'rack']);
  });
});
