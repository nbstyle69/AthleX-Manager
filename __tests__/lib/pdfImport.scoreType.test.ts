import { entryToBoxWod } from '@/lib/pdfImport/serialize';
import { entryToProgramWod, ANCRE_IMPORT_PROGRAMME } from '@/lib/pdfImport/programme';
import { stripWodJson, withWodJson } from '@/lib/wodJson';
import type { ImportEntry } from '@/lib/pdfImport/types';

/**
 * #521, lot 2 — l'import pose `score_type` et `text_mode` comme l'éditeur à la
 * création (`sharedWodColumns`) : Score proposé selon le Type, lignes structurées.
 */

const ctx = { boxId: 'b', userId: 'u', sourcePdfUrl: null, sortOrder: 0 };

const base: ImportEntry = {
  key: 'k', date: '2026-09-07', order: 1, block: 'wod', type: 'for-time', title: 'METCON',
  movements: [{ name: 'Thruster', resolved: true, reps: '21', charge_h: null, charge_f: null, note: null }],
  musculation: [], timecap: null, rounds: null, emom_interval_minutes: null,
  tabata_work_seconds: null, tabata_rest_seconds: null, notes_coach: '',
  video_url: null, groups: [], programs: [], published: true, rank: false,
  source_profile: 'kplus-perf', source_page: 1, warnings: [],
};

describe('entryToBoxWod — score_type et text_mode', () => {
  it.each([
    ['for-time', 'time'],
    ['amrap', 'rounds_reps'],
    ['emom', 'reps'],
    ['tabata', 'reps'],
    ['strength', 'weight'],
    ['custom', null],
    [null, null],
  ] as const)('Type %s → Score %s, text_mode lines', (type, score) => {
    const row = entryToBoxWod({ ...base, type: type as ImportEntry['type'] }, ctx);
    expect(row.score_type).toBe(score);
    expect(row.text_mode).toBe('lines');
  });

  it('suit le Type final de la preview, pas le Type détecté', () => {
    const detecte: ImportEntry = { ...base, type: 'amrap' };
    const modifie = { ...detecte, type: 'emom' as const }; // `patch(key, { type })` de la modale
    expect(entryToBoxWod(modifie, ctx).score_type).toBe('reps');
    expect(entryToBoxWod({ ...detecte, type: null }, ctx).score_type).toBeNull();
  });

  it('les deux champs survivent à withWodJson et au repli stripWodJson', () => {
    const row = withWodJson(entryToBoxWod(base, ctx));
    expect(stripWodJson(row)).toMatchObject({ score_type: 'time', text_mode: 'lines' });
  });

  it('chemin programme : entryToProgramWod transmet les deux champs', () => {
    const row = entryToProgramWod({ ...base, date: ANCRE_IMPORT_PROGRAMME, type: 'strength' }, ctx);
    expect(row).toMatchObject({ score_type: 'weight', text_mode: 'lines', scheduled_date: null });
  });

  it('ne touche pas leaderboard_enabled', () => {
    expect(entryToBoxWod({ ...base, rank: true }, ctx).leaderboard_enabled).toBe(true);
    expect(entryToBoxWod({ ...base, rank: false }, ctx).leaderboard_enabled).toBe(false);
  });
});
