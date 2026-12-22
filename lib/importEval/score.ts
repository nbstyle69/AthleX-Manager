/**
 * Banc de mesure de l'import PDF du Whiteboard (#521). Pur : aucune lecture de
 * fichier, aucun réseau. Un cas fictif passe par le même chemin que la modale
 * (`detectProfile` → `parseDocument` → `entryToBoxWod` → `withWodJson`), puis
 * chaque séance est notée :
 *
 * A. forme de l'éditeur, ligne par ligne : relue par le lecteur de sa sorte puis
 *    réécrite par son écrivain, la ligne revient-elle à l'identique ?
 * B. lignes rangées dans les notes (musculation non structurée, charges, gym, % de complexe sans référence) ;
 * C. colonnes que l'éditeur écrit toujours (`score_type`, `text_mode`) ;
 * D. sens, contre l'attendu écrit à la main.
 */
import { parseDocument } from '@/lib/pdfImport/core';
import { detectProfile, profileBySlug } from '@/lib/pdfImport/profiles';
import { parsePauseSequence, resolveMovementName } from '@/lib/pdfImport/movements';
import { normalizeQuotes, stripAccents } from '@/lib/pdfImport/text';
import { alternativeNotes, entryToBoxWod, serializeImportStrength } from '@/lib/pdfImport/serialize';
import type { DayPage, ImportEntry, PdfPage } from '@/lib/pdfImport/types';
import { buildWodJson, withWodJson } from '@/lib/wodJson';
import { parseStrengthLine, serializeStrength } from '@/lib/strengthBlock';
import { parseCardioLine, serializeCardio } from '@/lib/cardioBlock';
import { serializeMovementRow } from '@/lib/wodMovementRows';
import { proposedScoreType } from '@/lib/wodScoreType';

// ── Cas ────────────────────────────────────────────────────────────────────

export interface ExpectedWod {
  scheduled_date: string;
  block_name: string | null;
  wod_type: string | null;
  title: string;
  time_cap_seconds: number | null;
  rounds: number | null;
  emom_interval_minutes: number | null;
  tabata_work_seconds: number | null;
  tabata_rest_seconds: number | null;
  leaderboard_enabled: boolean;
  score_type: string | null;
  text_mode: 'lines' | 'free';
  /** Lignes exactes que l'éditeur écrirait, dans son ordre. */
  description: string[];
  notes: string | null;
  /**
   * Carte signalée « à vérifier » dans la preview (ordre H/F ambigu). Facultatif :
   * absent, le signalement n'est pas contrôlé (lot 4 de #521).
   */
  a_verifier?: boolean;
}

export interface EvalCase {
  id: string;
  ce_que_le_cas_teste: string;
  /** Numéro du piège de #521 (1 à 11), `null` pour un cas de base. */
  piege: number | null;
  profile: 'kplus-perf' | 'generic';
  week_start: string;
  pages: PdfPage[];
  /** `generic` seulement : le découpage que l'IA aurait rendu. */
  llm_days?: DayPage[];
  expected: ExpectedWod[];
  /** Deuxième lecture défendable d'un coach : la meilleure des deux compte. */
  expected_alternatif?: ExpectedWod[];
  lectures?: string;
}

/** Contexte fictif fixe (aucune box réelle). */
export const EVAL_CTX = { boxId: 'box-demo', userId: 'coach-demo', sourcePdfUrl: null } as const;

export type ImportedRow = ReturnType<typeof entryToBoxWod> & {
  wod_json: ReturnType<typeof buildWodJson>;
  score_type?: string | null;
  text_mode?: string;
};

export interface ImportRun { profile: string; entries: ImportEntry[]; rows: ImportedRow[] }

/** Chemin de la modale : `sort_order` compté par jour, comme `insertAll`. */
export function runImport(pages: PdfPage[], weekStart: string, llmDays?: DayPage[]): ImportRun {
  // Comme la route : le découpage de l'IA ne sert qu'au profil `generic`.
  const { profile, scores } = detectProfile(pages);
  const days = profile.slug === 'generic' ? llmDays : undefined;
  const result = parseDocument(pages, profile, weekStart, scores, days);
  const perDay: Record<string, number> = {};
  const rows = result.entries.map(e => {
    const n = perDay[e.date] ?? 0;
    perDay[e.date] = n + 1;
    return withWodJson(entryToBoxWod(e, { ...EVAL_CTX, sortOrder: n })) as ImportedRow;
  });
  return { profile: profile.slug, entries: result.entries, rows };
}

// ── A. Forme de l'éditeur ──────────────────────────────────────────────────

export type LineKind = 'musculation' | 'complexe' | 'gymnastique' | 'cardio' | 'mouvement';
export type LineClass = 'canonique' | 'structurée' | 'brute';

export interface LineVerdict {
  line: string;
  kind: LineKind | null;
  verdict: LineClass;
  /** Ce que l'éditeur réécrirait (`null` pour une ligne brute). */
  rewritten: string | null;
  /** Mouvement lu mais absent du catalogue (édité en texte libre par l'éditeur). */
  horsCatalogue: boolean;
}

/** Une ligne : même lecteur que `wod_json` (`buildWodJson`), puis l'écrivain de l'éditeur. */
export function classifyLine(line: string): LineVerdict {
  const json = buildWodJson({ description: line, wod_type: null, time_cap_seconds: null, rounds: null });
  let kind: LineKind | null = null;
  let rewritten: string | null = null;
  let horsCatalogue = false;
  if (json.strength.length) {
    const s = parseStrengthLine(line)!;
    kind = s.complex ? 'complexe' : s.pctOfMax != null ? 'gymnastique' : 'musculation';
    rewritten = serializeStrength(s);
  } else if (json.cardio.length) {
    kind = 'cardio';
    rewritten = serializeCardio(parseCardioLine(line)!);
  } else if (json.movements.length) {
    const { catalogId, ...row } = json.movements[0];
    kind = 'mouvement';
    rewritten = serializeMovementRow(row);
    horsCatalogue = catalogId == null;
  }
  const verdict: LineClass = rewritten == null ? 'brute' : rewritten === line ? 'canonique' : 'structurée';
  return { line, kind, verdict, rewritten, horsCatalogue };
}

const KIND_RANK: Record<LineKind, number> = { musculation: 0, complexe: 0, gymnastique: 0, cardio: 1, mouvement: 2 };

/** L'éditeur écrit la musculation, puis le cardio, puis le metcon (`composeMovements`). */
export function editorOrderOk(verdicts: LineVerdict[]): boolean {
  const ranks = verdicts.map(v => (v.kind ? KIND_RANK[v.kind] : 2));
  return ranks.every((r, i) => i === 0 || ranks[i - 1] <= r);
}

export function descriptionLines(description: string | null): string[] {
  return (description ?? '').split('\n').map(l => l.trim()).filter(Boolean);
}

// ── B. Rangé dans les notes ────────────────────────────────────────────────

export function notesLines(entry: ImportEntry): number {
  const s = serializeImportStrength(entry.musculation);
  return s.unstructured.length + s.chargeNotes.length + s.gymNotes.length + s.complexNotes.length + s.instructionNotes.length
    + alternativeNotes(entry).length;
}

// ── C. Colonnes de l'éditeur ───────────────────────────────────────────────

export function columnsOk(row: ImportedRow): { score_type: boolean; text_mode: boolean } {
  return {
    // Absent (`undefined`) n'est jamais égal à la proposition, même `null`.
    score_type: row.score_type === (proposedScoreType(row.wod_type) || null),
    text_mode: row.text_mode === 'lines',
  };
}

// ── D. Sens ────────────────────────────────────────────────────────────────

export const D_COLUMNS = [
  'block_name', 'wod_type', 'title', 'time_cap_seconds', 'rounds', 'emom_interval_minutes',
  'tabata_work_seconds', 'tabata_rest_seconds', 'leaderboard_enabled', 'score_type', 'text_mode',
  'description', 'notes',
] as const;
export type DColumn = (typeof D_COLUMNS)[number];

function normNotes(n: string | null | undefined): string {
  return (n ?? '').split('\n').map(l => l.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export interface DescriptionDiff { equal: number; total: number; first: { expected: string | null; actual: string | null } | null }

export function compareDescription(expected: string[], actual: string[]): DescriptionDiff {
  const total = Math.max(expected.length, actual.length);
  let equal = 0;
  let first: DescriptionDiff['first'] = null;
  for (let i = 0; i < total; i++) {
    if (expected[i] === actual[i]) equal++;
    else if (!first) first = { expected: expected[i] ?? null, actual: actual[i] ?? null };
  }
  return { equal, total, first };
}

export function compareColumns(exp: ExpectedWod, row: ImportedRow): Record<DColumn, boolean> {
  const out = {} as Record<DColumn, boolean>;
  for (const c of D_COLUMNS) {
    if (c === 'description') {
      const d = compareDescription(exp.description, descriptionLines(row.description));
      out[c] = d.equal === d.total;
    } else if (c === 'notes') out[c] = normNotes(exp.notes) === normNotes(row.notes);
    else out[c] = (exp[c] ?? null) === (row[c] ?? null);
  }
  return out;
}

/** Date + bloc d'abord, puis date + ordre pour le reste. Rend les paires d'indices. */
export function pairSessions(expected: ExpectedWod[], rows: ImportedRow[]): { pairs: [number, number][]; missing: number[]; invented: number[] } {
  const used = new Set<number>();
  const pairs: [number, number][] = [];
  const left: number[] = [];
  expected.forEach((e, i) => {
    const j = rows.findIndex((r, k) => !used.has(k) && r.scheduled_date === e.scheduled_date && r.block_name === e.block_name);
    if (j >= 0) { used.add(j); pairs.push([i, j]); } else left.push(i);
  });
  const missing: number[] = [];
  for (const i of left) {
    const j = rows.findIndex((r, k) => !used.has(k) && r.scheduled_date === expected[i].scheduled_date);
    if (j >= 0) { used.add(j); pairs.push([i, j]); } else missing.push(i);
  }
  const invented = rows.map((_, k) => k).filter(k => !used.has(k));
  pairs.sort((a, b) => a[0] - b[0]);
  return { pairs, missing, invented };
}

/** Motifs « à vérifier » de la preview contrôlés par `a_verifier`. */
export const A_VERIFIER: readonly string[] = ['charge-order-ambiguous', 'complex-reference-missing', 'complex-definition-missing'];

// ── E. Conservation (lot 8) ─────────────────────────────────────────────────
// Tout ce qui est écrit dans le PDF se retrouve dans la sortie (titre,
// description, notes). Aucun attendu : vaut aussi pour le vrai PDF.

/** Mots vides et marques de mise en forme : jamais porteurs de sens à eux seuls. */
const STOP_WORDS = new Set([
  'de', 'du', 'des', 'le', 'la', 'les', 'un', 'une', 'et', 'en', 'au', 'aux', 'sur', 'par', 'pour', 'avec',
  'puis', 'ou', 'si', 'ce', 'ces', 'son', 'sa', 'ses', 'the', 'of', 'and', 'to', 'on', 'in', 'at', 'or',
]);

/** Casse, accents, ponctuation, espaces ; chiffres et lettres collés séparés (`500m` → `500 m`). */
export function conservationTokens(s: string): string[] {
  return stripAccents(s).toLowerCase()
    // `20/20 cal`, `24/24kg` : deux valeurs égales s'écrivent une fois.
    .replace(/(\d+(?:[.,]\d+)?)\s*\/\s*\1(?![\d.,])/g, '$1')
    // Matériel au choix : `ODD objects` s'écrit « objet » dans la note (lot 18).
    .replace(/\b(?:odd\s+)?objects?\b/g, 'objet')
    .replace(/%/g, ' % ')
    .replace(/(\d)([a-z])/g, '$1 $2').replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/[^a-z0-9%]+/g, ' ')
    .trim().split(/\s+/).filter(Boolean);
}

/** Élément porteur de sens : nombre, %, ou mot de 2 lettres ou plus hors mots vides. */
function meaningful(t: string): boolean {
  return /^\d+$/.test(t) || t === '%' || (t.length >= 2 && /^[a-z]+$/.test(t) && !STOP_WORDS.has(t));
}

export type LostKind = 'nombre' | '%' | 'mot';
export const lostKind = (t: string): LostKind => (/^\d+$/.test(t) ? 'nombre' : t === '%' ? '%' : 'mot');

export interface LostLine { line: number; missing: string[] }

/** Même mot écrit autrement par la sortie (`2' REST` → « Repos : 2' »). */
const EQUIVALENT: Record<string, string> = { rest: 'repos', serie: 'max', each: 'entre', impaires: 'impairs', paires: 'pairs', chaque: 'par' };

type ConservedRow = Pick<ImportedRow, 'title' | 'description' | 'notes' | 'time_cap_seconds' | 'rounds'
  | 'emom_interval_minutes' | 'tabata_work_seconds' | 'tabata_rest_seconds'>;

/**
 * Sortie : titre, description, notes, et les colonnes qui portent le format
 * (time cap, rounds, EMOM, tabata), comptées par occurrence : un élément de la
 * sortie ne couvre qu'un élément source (un RPE perdu n'est pas masqué par le
 * RPE d'une autre ligne).
 */
function outputTokens(row: ConservedRow): Map<string, number> {
  const cols = [
    row.time_cap_seconds != null ? `tc time cap ${row.time_cap_seconds / 60}` : '',
    row.rounds != null ? `${row.rounds} rounds tours` : '',
    row.emom_interval_minutes != null ? `emom ${row.emom_interval_minutes}` : '',
    row.tabata_work_seconds != null ? `tabata on off ${row.tabata_work_seconds} ${row.tabata_rest_seconds ?? ''}` : '',
  ];
  const counts = new Map<string, number>();
  for (const t of conservationTokens([row.title, row.description ?? '', row.notes ?? '', ...cols].join('\n'))) {
    counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  return counts;
}

/**
 * Comptés par présence : unités mises en facteur par la sortie (`♀60kg / ♂90kg` → `(90/60 kg)`),
 * et le mot « complexe », écrit dans la définition (`Complexe = …`) et dans l'usage d'un même complexe.
 */
const UNITS = new Set(['kg', 'lbs', 'lb', 'cal', 'km', '%', 'complexe']);

/** Retire une occurrence de `t` (ou de son équivalent) ; `false` si la sortie n'en a plus. */
function take(out: Map<string, number>, t: string): boolean {
  if (UNITS.has(t)) return out.has(t);
  for (const k of [t, EQUIVALENT[t]]) {
    const n = k ? out.get(k) ?? 0 : 0;
    if (n > 0) { out.set(k!, n - 1); return true; }
  }
  return false;
}

/**
 * Lignes source dont au moins un élément porteur de sens manque dans la sortie.
 * Un nom de mouvement (1 à 4 mots) résolu par le catalogue ou un synonyme du
 * profil est conservé si son nom résolu est dans la sortie.
 */
export function lostText(entry: ImportEntry, row: ConservedRow): LostLine[] {
  const out = outputTokens(row);
  /** Noms résolus : présents dans la sortie, même déjà comptés (un titre répète les noms). */
  const present = new Set(out.keys());
  const synonyms = profileBySlug(entry.source_profile)?.synonyms ?? {};
  const lost: LostLine[] = [];
  (entry.source_lines ?? []).forEach((raw, i) => {
    // `2) SNATCH PULL`, `INT 3 : Row` : numéro de sous-bloc ou d'intervalle, marque de mise en forme.
    const all = conservationTokens(raw.replace(/^\s*[-•·*]?\s*(?:\d{1,2}\s*[).]|INT\s*\d{1,2}\s*:)\s+/i, ''));
    // Séquence identique avec pauses (lot 14) : la sortie écrit « N × Q » une fois, pas N fois.
    const toks = parsePauseSequence(normalizeQuotes(raw).replace(/^\s*[-•·*]\s*/, '').trim()) ? [...new Set(all)] : all;
    const kept = toks.map(t => !meaningful(t) || take(out, t));
    for (let a = 0; a < toks.length; a++) {
      for (let b = Math.min(toks.length, a + 4); b > a; b--) {
        const span = toks.slice(a, b);
        if (kept.slice(a, b).every(Boolean) || !span.some(t => /[a-z]/.test(t)) || span.join('').length < 3) continue;
        const joined = resolveMovementName(span.join(' '), synonyms);
        const r = joined.resolved ? joined : resolveMovementName(span.join(''), synonyms);
        if (r.resolved && conservationTokens(r.name).every(t => (out.get(t) ?? 0) > 0 || present.has(t))) {
          // Un chiffre à l'intérieur du nom (`T2B` → t 2 b) appartient au nom.
          const inner = /[a-z]/.test(span[0]) && /[a-z]/.test(span[span.length - 1]);
          for (let k = a; k < b; k++) if (/[a-z]/.test(toks[k]) || inner) kept[k] = true;
        }
      }
    }
    const missing = [...new Set(toks.filter((_, k) => !kept[k]))];
    if (missing.length) lost.push({ line: i + 1, missing });
  });
  return lost;
}

// ── Séance ─────────────────────────────────────────────────────────────────

export interface SessionScore {
  /** `<cas>/<n>` : n = rang de la séance attendue (1-based) ; `<cas>/+<n>` pour une inventée. */
  id: string;
  caseId: string;
  piege: number | null;
  date: string;
  /** Page du PDF d'où vient la séance (rapport local : jamais le texte). */
  page: number;
  lines: LineVerdict[];
  orderOk: boolean;
  notesLines: number;
  columns: { score_type: boolean; text_mode: boolean };
  /** `null` pour une séance inventée (aucun attendu). */
  d: Record<DColumn, boolean> | null;
  descriptionDiff: DescriptionDiff | null;
  ready: boolean;
  /** Prête si seules les colonnes C étaient fausses (signal des premiers lots). */
  readyButC: boolean;
  /** Signalement « à vérifier » conforme à `a_verifier` ; `null` si l'attendu ne le fixe pas. */
  flag: boolean | null;
  /** Lignes source au texte perdu (contrôle de conservation, lot 8). */
  lost: LostLine[];
}

export function scoreSession(
  id: string, c: Pick<EvalCase, 'id' | 'piege'>, entry: ImportEntry, row: ImportedRow, exp: ExpectedWod | null,
): SessionScore {
  const lines = descriptionLines(row.description).map(classifyLine);
  const orderOk = editorOrderOk(lines);
  const columns = columnsOk(row);
  const d = exp ? compareColumns(exp, row) : null;
  const aOk = orderOk && lines.every(l => l.verdict === 'canonique');
  const bOk = notesLines(entry) === 0;
  const cOk = columns.score_type && columns.text_mode;
  const dOk = !!d && Object.values(d).every(Boolean);
  const dButC = !!d && D_COLUMNS.every(k => d[k] || k === 'score_type' || k === 'text_mode');
  const flagged = entry.warnings.some(w => A_VERIFIER.includes(w));
  const flagOk = exp?.a_verifier === undefined || exp.a_verifier === flagged;
  return {
    id, caseId: c.id, piege: c.piege, date: row.scheduled_date, page: row.source_page,
    lines, orderOk, notesLines: notesLines(entry), columns, d,
    descriptionDiff: exp ? compareDescription(exp.description, descriptionLines(row.description)) : null,
    ready: aOk && bOk && cOk && dOk && flagOk,
    readyButC: aOk && bOk && dButC && flagOk,
    flag: exp?.a_verifier === undefined ? null : flagOk,
    lost: lostText(entry, row),
  };
}

export interface CaseScore {
  id: string;
  piege: number | null;
  profileOk: boolean;
  sessions: SessionScore[];
  missing: string[];
}

function scoreAgainst(c: EvalCase, run: ImportRun, expected: ExpectedWod[]): CaseScore {
  const { pairs, missing, invented } = pairSessions(expected, run.rows);
  const sessions = [
    ...pairs.map(([i, j]) => scoreSession(`${c.id}/${i + 1}`, c, run.entries[j], run.rows[j], expected[i])),
    ...invented.map((j, n) => scoreSession(`${c.id}/+${n + 1}`, c, run.entries[j], run.rows[j], null)),
  ];
  return { id: c.id, piege: c.piege, profileOk: run.profile === c.profile, sessions, missing: missing.map(i => `${c.id}/${i + 1}`) };
}

/** Vrai PDF, sans attendu : A, B et C seulement. */
export function scoreWithoutExpected(id: string, run: ImportRun): SessionScore[] {
  return run.rows.map((r, j) => scoreSession(`${id}/${j + 1}`, { id, piege: null }, run.entries[j], r, null));
}

function goodness(s: CaseScore): number {
  return s.sessions.filter(x => x.ready).length * 1000
    + s.sessions.filter(x => x.readyButC).length * 100
    + s.sessions.reduce((n, x) => n + (x.d ? Object.values(x.d).filter(Boolean).length : 0), 0)
    - s.missing.length * 50;
}

export function scoreCase(c: EvalCase): CaseScore {
  const run = runImport(c.pages, c.week_start, c.llm_days);
  const main = scoreAgainst(c, run, c.expected);
  if (!c.expected_alternatif) return main;
  const alt = scoreAgainst(c, run, c.expected_alternatif);
  return goodness(alt) > goodness(main) ? alt : main;
}

// ── Indicateurs ────────────────────────────────────────────────────────────

export interface Indicators {
  seances: number;
  pct_pretes: number;
  pct_pretes_hors_C: number;
  lignes: number;
  pct_canoniques: number;
  pct_structurees: number;
  pct_brutes: number;
  lignes_notes: number;
  pct_score_type: number;
  pct_text_mode: number;
  /** Séances dont l'attendu fixe `a_verifier` et dont le signalement correspond. */
  pct_a_verifier: number;
  /** Lignes source dont au moins un élément manque dans la sortie (lot 8). */
  lignes_texte_perdu: number;
  exactitude: Record<DColumn, number>;
  manquantes: number;
  inventees: number;
  profil_faux: number;
}

/** Sens de chaque indicateur : +1 plus haut = mieux, -1 plus bas = mieux, 0 descriptif. */
export const DIRECTION: Record<Exclude<keyof Indicators, 'exactitude'>, 1 | -1 | 0> = {
  seances: 0, pct_pretes: 1, pct_pretes_hors_C: 1, lignes: 0, pct_canoniques: 1, pct_structurees: -1, pct_brutes: -1,
  lignes_notes: -1, pct_score_type: 1, pct_text_mode: 1, pct_a_verifier: 1, lignes_texte_perdu: -1, manquantes: -1, inventees: -1, profil_faux: -1,
};

const pct = (n: number, d: number) => (d === 0 ? 0 : Math.round((n / d) * 1000) / 10);

export function indicators(cases: CaseScore[]): Indicators {
  const sessions = cases.flatMap(c => c.sessions);
  const expectedSessions = sessions.filter(s => s.d);
  const lines = sessions.flatMap(s => s.lines);
  const exactitude = {} as Record<DColumn, number>;
  for (const col of D_COLUMNS) exactitude[col] = pct(expectedSessions.filter(s => s.d![col]).length, expectedSessions.length);
  const nMissing = cases.reduce((n, c) => n + c.missing.length, 0);
  // Une séance manquante compte comme non prête : le dénominateur est l'attendu.
  const nExpected = expectedSessions.length + nMissing;
  return {
    seances: nExpected,
    pct_pretes: pct(sessions.filter(s => s.ready).length, nExpected),
    pct_pretes_hors_C: pct(sessions.filter(s => s.readyButC).length, nExpected),
    lignes: lines.length,
    pct_canoniques: pct(lines.filter(l => l.verdict === 'canonique').length, lines.length),
    pct_structurees: pct(lines.filter(l => l.verdict === 'structurée').length, lines.length),
    pct_brutes: pct(lines.filter(l => l.verdict === 'brute').length, lines.length),
    lignes_notes: sessions.reduce((n, s) => n + s.notesLines, 0),
    pct_score_type: pct(sessions.filter(s => s.columns.score_type).length, sessions.length),
    pct_text_mode: pct(sessions.filter(s => s.columns.text_mode).length, sessions.length),
    pct_a_verifier: pct(sessions.filter(s => s.flag === true).length, sessions.filter(s => s.flag !== null).length),
    lignes_texte_perdu: sessions.reduce((n, s) => n + s.lost.length, 0),
    exactitude,
    manquantes: nMissing,
    inventees: sessions.filter(s => !s.d).length,
    profil_faux: cases.filter(c => !c.profileOk).length,
  };
}

// ── Cliquet cas par cas (lot 13) ────────────────────────────────────────────
// La référence décrit chaque séance et chaque ligne du banc. Seule une séance ou
// une ligne déjà présente peut régresser ; un cas ajouté n'est jamais une baisse.
// Les pourcentages globaux restent dans la référence, à titre d'information.

/** État d'une séance dans la référence. */
export interface SessionRef {
  prete: boolean;
  /** Sorte de chaque ligne de description, par index. */
  lignes: LineClass[];
  /** Lignes rangées dans les notes. */
  notes: number;
  /** Éléments au texte perdu (somme sur les lignes source). */
  texte_perdu: number;
  /** Signalement « à vérifier » conforme ; `null` si l'attendu ne le fixe pas. */
  a_verifier: boolean | null;
  /** Exactitude par colonne ; `null` pour une séance inventée (aucun attendu). */
  colonnes: Record<DColumn, boolean> | null;
}

export type RefIndicator = 'prete' | 'ligne' | 'notes' | 'texte_perdu' | 'colonne' | 'a_verifier' | 'absente';

/**
 * Baisse voulue sur une séance existante, relue en PR : `seance`, `indicateur`
 * (et `ligne` / `colonne` si besoin), `raison` en une phrase. `valeur` est posée
 * par `import-eval:update` : l'exception ne couvre que cette valeur-là.
 */
export interface RefException {
  seance: string;
  indicateur: RefIndicator;
  raison: string;
  ligne?: number;
  colonne?: DColumn;
  valeur?: number | string | boolean | null;
}

/** Cas ou séance retirés exprès du banc (`seance` = id de séance ou de cas), avec la raison. */
export interface RefRemoval { seance: string; raison: string }

export interface Baseline {
  version: 2;
  /** Par séance : clé = id du cas + index de séance (`base-02-amrap/1`). */
  seances: Record<string, SessionRef>;
  exceptions: RefException[];
  retraits: RefRemoval[];
  /** Information seulement : le cliquet ne les compare pas. */
  indicateurs: Indicators;
}

export function sessionRef(s: SessionScore): SessionRef {
  return {
    prete: s.ready,
    lignes: s.lines.map(l => l.verdict),
    notes: s.notesLines,
    texte_perdu: s.lost.reduce((n, l) => n + l.missing.length, 0),
    a_verifier: s.flag,
    colonnes: s.d,
  };
}

export function baselineOf(cases: CaseScore[], keep: Pick<Baseline, 'exceptions' | 'retraits'> = { exceptions: [], retraits: [] }): Baseline {
  const seances: Record<string, SessionRef> = {};
  for (const s of cases.flatMap(c => c.sessions)) seances[s.id] = sessionRef(s);
  return { version: 2, seances, exceptions: keep.exceptions, retraits: keep.retraits, indicateurs: indicators(cases) };
}

/** Séances prêtes de la référence (rapport, preuve de migration). */
export const readyIds = (b: Baseline) => Object.entries(b.seances).filter(([, r]) => r.prete).map(([id]) => id).sort();

const CLASS_RANK: Record<LineClass, number> = { canonique: 0, 'structurée': 1, brute: 2 };

export interface Regression {
  seance: string;
  indicateur: RefIndicator;
  ligne?: number;
  colonne?: DColumn;
  /** Valeur actuelle (celle qu'une exception doit accepter). */
  valeur: number | string | boolean | null;
  message: string;
}

const removed = (b: Baseline, id: string) => b.retraits.some(r => r.seance === id || id.startsWith(`${r.seance}/`));

/** Toutes les baisses d'une séance ou d'une ligne déjà dans la référence, exceptions non appliquées. */
export function rawRegressions(base: Baseline, now: Baseline): Regression[] {
  const out: Regression[] = [];
  for (const [id, b] of Object.entries(base.seances)) {
    const n = now.seances[id];
    if (!n) {
      if (!removed(base, id)) out.push({ seance: id, indicateur: 'absente', valeur: null, message: `séance ${id} absente du banc${b.prete ? ' (prête dans la référence)' : ''}` });
      continue;
    }
    if (b.prete && !n.prete) out.push({ seance: id, indicateur: 'prete', valeur: false, message: `séance ${id} n'est plus prête sans Modifier` });
    b.lignes.forEach((cls, i) => {
      const now_ = n.lignes[i];
      if (now_ && CLASS_RANK[now_] > CLASS_RANK[cls]) {
        out.push({ seance: id, indicateur: 'ligne', ligne: i + 1, valeur: now_, message: `séance ${id}, ligne ${i + 1} : ${cls} → ${now_}` });
      }
    });
    if (n.notes > b.notes) out.push({ seance: id, indicateur: 'notes', valeur: n.notes, message: `séance ${id} : lignes rangées dans les notes ${b.notes} → ${n.notes}` });
    if (n.texte_perdu > b.texte_perdu) out.push({ seance: id, indicateur: 'texte_perdu', valeur: n.texte_perdu, message: `séance ${id} : texte perdu ${b.texte_perdu} → ${n.texte_perdu}` });
    if (b.a_verifier === true && n.a_verifier !== true) out.push({ seance: id, indicateur: 'a_verifier', valeur: n.a_verifier, message: `séance ${id} : signalement « à vérifier » plus conforme` });
    if (b.colonnes) {
      for (const col of D_COLUMNS) {
        if (b.colonnes[col] && !n.colonnes?.[col]) out.push({ seance: id, indicateur: 'colonne', colonne: col, valeur: false, message: `séance ${id} : colonne ${col} juste → fausse` });
      }
    }
  }
  return out;
}

/** L'exception qui couvre une baisse : même séance, indicateur, ligne / colonne, et même valeur une fois posée. */
export function coveringException(base: Baseline, r: Regression): RefException | undefined {
  return base.exceptions.find(e => e.seance === r.seance && e.indicateur === r.indicateur
    && (e.ligne ?? null) === (r.ligne ?? null) && (e.colonne ?? null) === (r.colonne ?? null)
    && (e.valeur === undefined || e.valeur === r.valeur));
}

/** Baisses non couvertes par une exception nommée : ce que le cliquet refuse. */
export function regressions(base: Baseline, now: Baseline): string[] {
  return rawRegressions(base, now).filter(r => !coveringException(base, r)).map(r => r.message);
}
