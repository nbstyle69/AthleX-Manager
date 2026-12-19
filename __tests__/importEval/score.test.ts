/**
 * Contrôles du banc (`lib/importEval/score.ts`), chacun sur une entrée minimale.
 * Chaque test fait échouer au moins une mutation listée dans la PR #521 lot 1.
 */
import {
  type Baseline, type SessionRef, D_COLUMNS, type ExpectedWod, type ImportedRow, type Indicators, type CaseScore,
  classifyLine, columnsOk, compareColumns, compareDescription, editorOrderOk, indicators, notesLines,
  pairSessions, regressions, scoreCase, scoreSession, descriptionLines, runImport,
} from '@/lib/importEval/score';
import { faultyLine, faults } from '@/lib/importEval/report';
import type { ImportEntry, ParsedStrength } from '@/lib/pdfImport/types';

const strength = (over: Partial<ParsedStrength>): ParsedStrength => ({
  exercise: 'Back Squat', resolved: true, sets: 5, reps: 3, percent: 80, rpe: null, charge_note: null, tempo: null, rest: null, ...over,
});

const entry = (musculation: ParsedStrength[] = []): ImportEntry => ({
  key: 'k', date: '2027-01-04', order: 1, block: 'wod', type: 'for-time', title: 'T', movements: [], musculation,
  timecap: null, rounds: null, emom_interval_minutes: null, tabata_work_seconds: null, tabata_rest_seconds: null,
  notes_coach: '', video_url: null, groups: [], programs: [], published: true, rank: true, source_profile: 'kplus-perf',
  source_page: 2, warnings: [],
});

const row = (over: Partial<ImportedRow> = {}): ImportedRow => ({
  box_id: 'b', created_by: 'u', title: 'T', description: '21 Thruster (43/30 kg)', wod_type: 'for-time', block_name: 'wod',
  scheduled_date: '2027-01-04', time_cap_seconds: 600, rounds: null, notes: null, video_url: null, is_published: true,
  leaderboard_enabled: true, sort_order: 0, emom_interval_minutes: null, tabata_work_seconds: null, tabata_rest_seconds: null,
  source_pdf_url: null, source_page: 2, source_profile: 'kplus-perf', wod_json: {} as ImportedRow['wod_json'],
  score_type: 'time', text_mode: 'lines', ...over,
});

const expected = (over: Partial<ExpectedWod> = {}): ExpectedWod => ({
  scheduled_date: '2027-01-04', block_name: 'wod', wod_type: 'for-time', title: 'T', time_cap_seconds: 600, rounds: null,
  emom_interval_minutes: null, tabata_work_seconds: null, tabata_rest_seconds: null, leaderboard_enabled: true,
  score_type: 'time', text_mode: 'lines', description: ['21 Thruster (43/30 kg)'], notes: null, ...over,
});

describe('A — classifyLine', () => {
  it.each([
    ['Back Squat — 5 × 3 @ 75 %1RM', 'musculation'],
    ['Complexe — 1 Clean Pull + 1 Power Clean — 5 × 1 @ 75 %1RM Power Clean', 'complexe'],
    ['Bar Muscle-ups — 10 × 25 % du max', 'gymnastique'],
    ['Row ~ 2 × 500 m ~ repos 2:00', 'cardio'],
    ['21 Thruster (43/30 kg)', 'mouvement'],
    ['500 m Row', 'mouvement'],
  ])('« %s » est canonique (%s)', (line, kind) => {
    const v = classifyLine(line);
    expect(v).toMatchObject({ verdict: 'canonique', kind, rewritten: line });
  });

  it.each([
    ['21 Thruster (30/43kg)', '21 Thruster (30/43 kg)', 'mouvement'],
    ['200m Run', '200 m Run', 'mouvement'],
    ['Back Squat — 5x3 @75%', 'Back Squat — 5 × 3 @ 75 %1RM', 'musculation'],
    ['Row ~ 2x500 m', 'Row ~ 2 × 500 m', 'cardio'],
  ])('« %s » est structurée (réécrite « %s »)', (line, rewritten, kind) => {
    expect(classifyLine(line)).toMatchObject({ verdict: 'structurée', rewritten, kind });
  });

  it.each(['30" ON / 10" OFF X 40 Rounds', 'Air Squats', '5 rounds :'])('« %s » est brute', line => {
    expect(classifyLine(line)).toMatchObject({ verdict: 'brute', kind: null, rewritten: null });
  });

  it('signale un mouvement lu hors catalogue', () => {
    expect(classifyLine('12 Wall Ball Shots (9/6 kg)').horsCatalogue).toBe(true);
    expect(classifyLine('12 Wall Balls (9/6 kg)').horsCatalogue).toBe(false);
    expect(classifyLine('Back Squat — 5 × 3').horsCatalogue).toBe(false);
  });
});

describe('A — ordre de l\'éditeur (musculation, cardio, metcon)', () => {
  const v = (...lines: string[]) => lines.map(classifyLine);
  it('accepte musculation puis cardio puis metcon', () => {
    expect(editorOrderOk(v('Back Squat — 5 × 3', 'Row ~ 2 × 500 m', '10 Burpees'))).toBe(true);
  });
  it('refuse un metcon avant la musculation, ou le cardio après le metcon', () => {
    expect(editorOrderOk(v('10 Burpees', 'Back Squat — 5 × 3'))).toBe(false);
    expect(editorOrderOk(v('10 Burpees', 'Row ~ 2 × 500 m'))).toBe(false);
  });
  it('compte une ligne brute comme du metcon', () => {
    expect(editorOrderOk(v('Back Squat — 5 × 3', 'Air Squats'))).toBe(true);
    expect(editorOrderOk(v('Air Squats', 'Row ~ 2 × 500 m'))).toBe(false);
  });
});

describe('B — lignes rangées dans les notes', () => {
  it('compte non structurées, charges et notes de gym', () => {
    expect(notesLines(entry([strength({})]))).toBe(0);
    expect(notesLines(entry([strength({ sets: null })]))).toBe(1);                         // non structurée
    expect(notesLines(entry([strength({ percent: null, charge_note: '80-90%' })]))).toBe(0); // fourchette seule : sur la ligne (lot 7)
    expect(notesLines(entry([strength({ percent: null, rpe: '8', charge_note: '80-90%' })]))).toBe(0); // fourchette + RPE : sur la ligne (lot 8)
    expect(notesLines(entry([strength({ charge_note: 'départ du rack' })]))).toBe(1); // consigne (lot 8)
    expect(notesLines(entry([strength({ exercise: 'Toes-to-Bar', reps: 10, percent: 30 })]))).toBe(1); // gym
    expect(notesLines(entry([strength({ sets: null }), strength({ charge_note: 'départ du rack' })]))).toBe(2);
  });
});

describe('C — colonnes de l\'éditeur', () => {
  it('exige score_type présent et égal à la proposition du Type', () => {
    expect(columnsOk(row()).score_type).toBe(true);
    expect(columnsOk(row({ score_type: undefined })).score_type).toBe(false);
    expect(columnsOk(row({ score_type: 'reps' })).score_type).toBe(false);
    expect(columnsOk(row({ wod_type: 'custom', score_type: null })).score_type).toBe(true);
    expect(columnsOk(row({ wod_type: 'custom', score_type: undefined })).score_type).toBe(false); // absente ≠ null
  });
  it('exige text_mode = lines', () => {
    expect(columnsOk(row()).text_mode).toBe(true);
    expect(columnsOk(row({ text_mode: undefined })).text_mode).toBe(false);
    expect(columnsOk(row({ text_mode: 'free' })).text_mode).toBe(false);
  });
});

describe('D — sens', () => {
  it('compare la description ligne à ligne', () => {
    expect(compareDescription(['a', 'b'], ['a', 'b'])).toEqual({ equal: 2, total: 2, first: null });
    expect(compareDescription(['a', 'b'], ['a', 'c'])).toEqual({ equal: 1, total: 2, first: { expected: 'b', actual: 'c' } });
    expect(compareDescription(['a'], ['a', 'b'])).toEqual({ equal: 1, total: 2, first: { expected: null, actual: 'b' } });
  });

  it('juge chaque colonne', () => {
    const ok = compareColumns(expected(), row());
    expect(Object.values(ok).every(Boolean)).toBe(true);
    const cases: [Partial<ImportedRow>, keyof typeof ok][] = [
      [{ block_name: 'post-wod' }, 'block_name'], [{ wod_type: 'amrap' }, 'wod_type'], [{ title: 'X' }, 'title'],
      [{ time_cap_seconds: 1 }, 'time_cap_seconds'], [{ rounds: 3 }, 'rounds'], [{ emom_interval_minutes: 2 }, 'emom_interval_minutes'],
      [{ tabata_work_seconds: 20 }, 'tabata_work_seconds'], [{ tabata_rest_seconds: 10 }, 'tabata_rest_seconds'],
      [{ leaderboard_enabled: false }, 'leaderboard_enabled'], [{ score_type: undefined }, 'score_type'],
      [{ text_mode: undefined }, 'text_mode'], [{ description: '21 Thruster' }, 'description'], [{ notes: 'x' }, 'notes'],
    ];
    for (const [over, col] of cases) {
      const r = compareColumns(expected(), row(over));
      expect([col, r[col]]).toEqual([col, false]);
      expect(Object.values(r).filter(v => !v)).toHaveLength(1);
    }
  });

  it('une seule ligne différente suffit à rendre la description fausse', () => {
    expect(compareColumns(expected({ description: ['10 Burpees', '9 Box Jumps'] }), row({ description: '10 Burpees\n10 Box Jumps' })).description).toBe(false);
  });

  it('ignore les espaces de bord et les lignes vides en trop dans les notes', () => {
    expect(compareColumns(expected({ notes: 'a\n\nb' }), row({ notes: ' a \n\n\n\nb ' })).notes).toBe(true);
    expect(compareColumns(expected({ notes: null }), row({ notes: '' })).notes).toBe(true);
  });

  it('apparie par date et bloc, puis par date et ordre', () => {
    const exp = [expected({ block_name: 'skill-haltero' }), expected({ block_name: 'wod' }), expected({ scheduled_date: '2027-01-05' })];
    const rows = [row({ block_name: 'wod' }), row({ block_name: 'skill-gym' }), row({ scheduled_date: '2027-01-06' })];
    expect(pairSessions(exp, rows)).toEqual({ pairs: [[0, 1], [1, 0]], missing: [2], invented: [2] });
  });
});

describe('Séance prête sans Modifier', () => {
  const c = { id: 'cas', piege: null };
  const good = () => scoreSession('cas/1', c, entry(), row(), expected());

  it('est prête quand A, B, C et D sont justes', () => {
    expect(good()).toMatchObject({ ready: true, readyButC: true, orderOk: true, notesLines: 0 });
  });
  it.each<[string, () => ReturnType<typeof scoreSession>]>([
    ['ligne structurée', () => scoreSession('cas/1', c, entry(), row({ description: '21 Thruster (43/30kg)' }), expected({ description: ['21 Thruster (43/30kg)'] }))],
    ['ligne brute', () => scoreSession('cas/1', c, entry(), row({ description: 'Air Squats' }), expected({ description: ['Air Squats'] }))],
    ['ordre', () => scoreSession('cas/1', c, entry(), row({ description: '10 Burpees\nBack Squat — 5 × 3' }), expected({ description: ['10 Burpees', 'Back Squat — 5 × 3'] }))],
    ['notes', () => scoreSession('cas/1', c, entry([strength({ sets: null })]), row(), expected())],
    ['sens', () => scoreSession('cas/1', c, entry(), row({ title: 'Autre' }), expected())],
    ['inventée', () => scoreSession('cas/+1', c, entry(), row(), null)],
    ['signalement attendu absent', () => scoreSession('cas/1', c, entry(), row(), expected({ a_verifier: true }))],
    ['signalement inattendu', () => scoreSession('cas/1', c, { ...entry(), warnings: ['charge-order-ambiguous'] }, row(), expected({ a_verifier: false }))],
  ])('ne l\'est plus avec une faute de %s', (_, run) => {
    expect(run()).toMatchObject({ ready: false, readyButC: false });
  });
  it('signalement « à vérifier » attendu et présent : prête ; absent de l’attendu : non contrôlé', () => {
    const flagged = { ...entry(), warnings: ['charge-order-ambiguous' as const] };
    expect(scoreSession('cas/1', c, flagged, row(), expected({ a_verifier: true }))).toMatchObject({ ready: true });
    expect(scoreSession('cas/1', c, flagged, row(), expected())).toMatchObject({ ready: true });
  });
  it('a_verifier reconnaît tout motif « à vérifier » : complexe sans référence compris (lot 5)', () => {
    const cx = { ...entry(), warnings: ['complex-reference-missing' as const] };
    expect(scoreSession('cas/1', c, cx, row(), expected({ a_verifier: true }))).toMatchObject({ ready: true });
    expect(scoreSession('cas/1', c, cx, row(), expected({ a_verifier: false }))).toMatchObject({ ready: false });
  });
  it('sans score_type ni text_mode : pas prête, mais prête hors C', () => {
    expect(scoreSession('cas/1', c, entry(), row({ score_type: undefined }), expected({ score_type: undefined as never })))
      .toMatchObject({ ready: false, readyButC: true });
    expect(scoreSession('cas/1', c, entry(), row({ text_mode: undefined }), expected()))
      .toMatchObject({ ready: false, readyButC: true });
  });
});

describe('Indicateurs et cliquet', () => {
  const c = { id: 'cas', piege: null };
  const ready = scoreSession('cas/1', c, entry(), row(), expected());
  const raw = scoreSession('cas/2', c, entry([strength({ sets: null })]), row({ description: 'Air Squats', score_type: undefined }), expected({ description: ['Air Squats'] }));
  const invented = scoreSession('cas/+1', c, entry(), row(), null);
  const cs = (over: Partial<CaseScore> = {}): CaseScore => ({ id: 'cas', piege: null, profileOk: true, sessions: [ready, raw, invented], missing: ['cas/3'], ...over });

  it('calcule chaque indicateur (une manquante compte au dénominateur)', () => {
    const ind = indicators([cs()]);
    expect(ind).toMatchObject({
      seances: 3, pct_pretes: 33.3, pct_pretes_hors_C: 33.3, lignes: 3, pct_canoniques: 66.7, pct_structurees: 0,
      pct_brutes: 33.3, lignes_notes: 1, pct_score_type: 66.7, pct_text_mode: 100, manquantes: 1, inventees: 1, profil_faux: 0,
    });
    expect(ind.exactitude.score_type).toBe(50);
    expect(ind.exactitude.description).toBe(100);
    expect(indicators([cs({ profileOk: false })]).profil_faux).toBe(1);
    const mixed = indicators([cs({ sessions: [ready, raw, scoreSession('x', c, entry(), row({ description: '21 Thruster (43/30kg)' }), expected())] })]);
    expect([mixed.pct_canoniques, mixed.pct_structurees, mixed.pct_brutes]).toEqual([33.3, 33.3, 33.3]);
  });

  // Cliquet cas par cas (lot 13) : une séance de référence, modifiée champ par champ.
  const ref = (over: Partial<SessionRef> = {}): SessionRef => ({
    prete: true, lignes: ['canonique', 'structurée'], notes: 1, texte_perdu: 0, a_verifier: true,
    colonnes: Object.fromEntries(D_COLUMNS.map(c => [c, true])) as SessionRef['colonnes'], ...over,
  });
  const base = (seances: Record<string, SessionRef>, extra: Partial<Baseline> = {}): Baseline => ({
    version: 2, seances, exceptions: [], retraits: [], indicateurs: indicators([cs()]), ...extra,
  });

  it('ne voit aucune baisse à l\'identique ou en mieux', () => {
    expect(regressions(base({ 'cas/1': ref() }), base({ 'cas/1': ref() }))).toEqual([]);
    expect(regressions(base({ 'cas/1': ref({ prete: false, notes: 3 }) }), base({ 'cas/1': ref({ notes: 0 }) }))).toEqual([]);
  });
  it('un cas ajouté n\'est jamais une baisse, même non prêt et brut', () => {
    expect(regressions(base({ 'cas/1': ref() }), base({ 'cas/1': ref(), 'neuf/1': ref({ prete: false, lignes: ['brute'], notes: 9 }) }))).toEqual([]);
  });
  it.each<[string, Partial<SessionRef>, string]>([
    ['séance prête qui ne l\'est plus', { prete: false }, "séance cas/1 n'est plus prête sans Modifier"],
    ['ligne canonique → structurée', { lignes: ['structurée', 'structurée'] }, 'séance cas/1, ligne 1 : canonique → structurée'],
    ['ligne structurée → brute', { lignes: ['canonique', 'brute'] }, 'séance cas/1, ligne 2 : structurée → brute'],
    ['notes en hausse', { notes: 2 }, 'séance cas/1 : lignes rangées dans les notes 1 → 2'],
    ['texte perdu en hausse', { texte_perdu: 1 }, 'séance cas/1 : texte perdu 0 → 1'],
    ['signalement plus conforme', { a_verifier: false }, 'séance cas/1 : signalement « à vérifier » plus conforme'],
  ])('signale : %s', (_, worse, message) => {
    expect(regressions(base({ 'cas/1': ref() }), base({ 'cas/1': ref(worse) }))).toEqual([message]);
  });
  it('signale une colonne juste devenue fausse', () => {
    const colonnes = { ...ref().colonnes!, title: false };
    expect(regressions(base({ 'cas/1': ref() }), base({ 'cas/1': ref({ colonnes }) }))).toEqual(['séance cas/1 : colonne title juste → fausse']);
  });
  it('signale une séance disparue, sauf retrait nommé du cas ou de la séance', () => {
    expect(regressions(base({ 'cas/1': ref() }), base({}))).toEqual(['séance cas/1 absente du banc (prête dans la référence)']);
    expect(regressions(base({ 'cas/1': ref() }, { retraits: [{ seance: 'cas', raison: 'cas retiré exprès' }] }), base({}))).toEqual([]);
    expect(regressions(base({ 'cas/1': ref() }, { retraits: [{ seance: 'cas/1', raison: 'séance retirée exprès' }] }), base({}))).toEqual([]);
  });
  it('une exception nommée couvre la baisse, et seulement la valeur acceptée une fois posée', () => {
    const e = { seance: 'cas/1', indicateur: 'notes' as const, raison: 'note voulue (décision du lot)' };
    expect(regressions(base({ 'cas/1': ref() }, { exceptions: [e] }), base({ 'cas/1': ref({ notes: 2 }) }))).toEqual([]);
    expect(regressions(base({ 'cas/1': ref() }, { exceptions: [{ ...e, valeur: 2 }] }), base({ 'cas/1': ref({ notes: 3 }) })))
      .toEqual(['séance cas/1 : lignes rangées dans les notes 1 → 3']);
    expect(regressions(base({ 'cas/1': ref() }, { exceptions: [{ ...e, seance: 'cas/2' }] }), base({ 'cas/1': ref({ notes: 2 }) })))
      .toEqual(['séance cas/1 : lignes rangées dans les notes 1 → 2']);
  });
  it('ne compare pas les taux globaux', () => {
    const worse = { ...indicators([cs()]), pct_pretes: 0, pct_canoniques: 0 };
    expect(regressions(base({ 'cas/1': ref() }), base({ 'cas/1': ref() }, { indicateurs: worse }))).toEqual([]);
  });
});

describe('Chemin de la modale et lecture alternative', () => {
  const pages = [
    { index: 1, text: 'PROFIL B\nBox Démo' },
    { index: 2, text: 'DELOAD\nlundi\n🎯 METCON\nFor Time (TC 10\')\n- 30 Burpees\n🎯 RENFO\n- 3X10 Back Squat @50%' },
    { index: 3, text: 'mardi\n🎯 METCON\nAMRAP 8\'\n- 10 Burpees' },
  ];

  it('compte sort_order par jour et passe par withWodJson', () => {
    const run = runImport(pages, '2027-01-04');
    expect(run.profile).toBe('kplus-perf');
    expect(run.rows.map(r => [r.scheduled_date, r.sort_order])).toEqual([['2027-01-04', 0], ['2027-01-04', 1], ['2027-01-05', 0]]);
    expect(run.rows[0].wod_json.movements[0]).toMatchObject({ reps: 30, name: 'Burpees' });
  });

  it('ne passe le découpage IA qu\'au profil generic', () => {
    const days = [{ day: 3, pageIndex: 2, lines: ['## WOD ||wod', '- 12 Burpees'] }];
    expect(runImport(pages, '2027-01-04', days).rows[0].scheduled_date).toBe('2027-01-04');
    const generic = runImport([{ index: 1, text: 'x' }, { index: 2, text: 'y' }], '2027-01-04', days);
    expect(generic.profile).toBe('generic');
    expect(generic.rows.map(r => [r.scheduled_date, descriptionLines(r.description)])).toEqual([['2027-01-07', ['12 Burpees']]]);
  });

  it('garde la meilleure des deux lectures et signale le mauvais profil', () => {
    const exp = (title: string): ExpectedWod => expected({ title, time_cap_seconds: 600, description: ['30 Burpees'], leaderboard_enabled: true });
    const base = { id: 'c', ce_que_le_cas_teste: '', piege: null, profile: 'kplus-perf' as const, week_start: '2027-01-04', pages: pages.slice(0, 2) };
    const actualTitle = runImport(base.pages, base.week_start).rows[0].title;
    const main = scoreCase({ ...base, expected: [exp('faux')] });
    const alt = scoreCase({ ...base, expected: [exp('faux')], expected_alternatif: [exp(actualTitle)] });
    expect(main.sessions[0].d!.title).toBe(false);
    expect(alt.sessions[0].d!.title).toBe(true);
    expect(scoreCase({ ...base, expected: [exp(actualTitle)], expected_alternatif: [exp('faux')] }).sessions[0].d!.title).toBe(true);
    expect(main.profileOk).toBe(true);
    expect(scoreCase({ ...base, profile: 'generic', expected: [] }).profileOk).toBe(false);
    expect(main.missing).toEqual([]);
    expect(main.sessions.map(s => s.id)).toEqual(['c/1', 'c/+1']);
  });
});

describe('Rapport', () => {
  const c = { id: 'cas', piege: null };
  it('compte les défauts et cite la ligne fautive, sans texte en mode local', () => {
    const s = scoreSession('cas/1', c, entry(), row({ description: '200m Run', score_type: undefined }), expected({ description: ['200 m Run'] }));
    expect(faults(s)).toBe(1 + 1 + 2); // ligne structurée + score_type (C) + description et score_type (D)
    expect(faultyLine(s)).toBe('`200m Run` → `200 m Run` (structurée)');
    expect(faultyLine(s, true)).toBe('page 2 : ligne mouvement structurée');
    expect(faultyLine(scoreSession('cas/1', c, entry(), row(), expected({ title: 'x' })))).toBe('colonnes : title');
  });
});
