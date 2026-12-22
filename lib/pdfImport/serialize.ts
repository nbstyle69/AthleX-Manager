import { z } from 'zod';
import { COMPLEX_NAME, serializeStrength, type StrengthEntry } from '@/lib/strengthBlock';
import type { ImportEntry, ParsedMovement, ParsedStrength } from './types';
import { timecapToSeconds } from './text';
import { gymPrLabel } from '@/lib/gymMovements';
import { proposedScoreType, type ScoreType } from '@/lib/wodScoreType';
import { isCardioMovement } from '@/lib/movements';
import { countOf } from '@/lib/plural';
import { parsePctText } from '@/lib/wodEditorLines';
import { takesPctList } from './strength';
import { serializeMovementRow, type MovementRow } from '@/lib/wodMovementRows';

/**
 * Passage d'une entrée de preview à une ligne `box_wods`. Les mouvements sont
 * sérialisés « reps d'abord » (forme lue par le crédit de badges de l'app),
 * la musculation « nom d'abord » via `serializeStrength` — jamais modifié ici.
 *
 * Règles arrêtées (réponse reco, décision C) :
 * - fourchette `85-90%` → charge structurée = borne haute, et la fourchette en
 *   charge libre sur la même ligne (`Back Squat — 5 × 3 @ 90 %1RM — charge 85-90 %`,
 *   lot 7 de #521) ; en gymnastique `Mvt — S × 25 % du max — charge 20-25 % du max`.
 *   Lot 8 : la charge libre réunit fourchette et RPE (`— charge 75-80 % · RPE 8`),
 *   le qualificatif d'une gymnastique en % du max y va aussi (`… % du max UBK`),
 *   et toute autre consigne devient une ligne de notes « <Mvt> : <consigne> » ;
 * - un % par série (`loads`, nbstyle69/athlex-app#746) → `Mvt — 3 × 1 @ 30 / 50 / 60 %1RM`,
 *   jamais répété dans les notes ;
 * - RM du jour / charge relative → pas de ligne structurée, ligne complète en
 *   notes sous `Musculation (non structurée) :`, carte orange ;
 * - RPE (décision de Nab, option A) : `Mvt — S × R — charge RPE N`, la
 *   fourchette telle quelle (`charge RPE 7/8`) ; sur de la gymnastique, les reps
 *   seules et le RPE en notes. Sans séries ou reps : non structurée, comme avant.
 * - gymnastique (11 mouvements de `lib/gymMovements.ts`, retour R2) : jamais de
 *   %1RM ni de `charge`. Un % sans reps → `Mvt — S × P % du max` (sans séries
 *   connues : non structurée) ; des reps écrites gagnent → `Mvt — N × M` et le
 *   % passe en notes (`Mvt : P % du max`).
 */

const TIMECAP_RE = /^\d{2}:\d{2}$/;

export const importEntrySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date attendue au format AAAA-MM-JJ'),
  title: z.string().trim().min(1, 'Titre requis'),
  block: z.enum(['skill-gym', 'skill-haltero', 'wod', 'pre-wod', 'post-wod']).nullable(),
  type: z.enum(['for-time', 'amrap', 'emom', 'tabata', 'strength', 'custom']).nullable(),
  timecap: z.string().regex(TIMECAP_RE, 'Time cap attendu en MM:SS').nullable(),
  rounds: z.number().int().positive().nullable(),
  emom_interval_minutes: z.number().int().positive().nullable(),
  tabata_work_seconds: z.number().int().positive().nullable(),
  tabata_rest_seconds: z.number().int().nonnegative().nullable(),
  notes_coach: z.string(),
  rank: z.boolean(),
  source_profile: z.string().min(1),
  source_page: z.number().int().positive(),
  movements: z.array(z.object({ name: z.string().trim().min(1, 'Nom de mouvement requis') })).default([]),
  musculation: z.array(z.object({ exercise: z.string().trim().min(1, 'Nom d\'exercice requis') })).default([]),
});

export function validateEntry(entry: ImportEntry): string[] {
  const r = importEntrySchema.safeParse(entry);
  if (r.success) return [];
  return r.error.issues.map(i => `${i.path.join('.') || 'entrée'} : ${i.message}`);
}

/** `6×1` → 6 séries de 1 ; `21` → 21 ; `500 m` → 500 ; sinon null. */
function leadingNumber(reps: string | null): number | null {
  if (!reps) return null;
  const m = reps.match(/^(\d+)/);
  return m ? parseInt(m[1], 10) : null;
}

/** Charge H/F en `(43/30 kg)` si numérique en kg, sinon en parenthèse libre. */
function chargeSuffix(m: ParsedMovement): string {
  const h = m.charge_h?.trim() ?? '';
  const f = m.charge_f?.trim() ?? '';
  if (!h && !f) return '';
  const kg = (s: string) => s.match(/^(\d+(?:[.,]\d+)?)\s*kg$/i)?.[1]?.replace(',', '.') ?? null;
  const hk = kg(h), fk = kg(f);
  if (hk && fk) return hk === fk ? ` (${hk} kg)` : ` (${hk}/${fk} kg)`;
  if (h === f || !f) return ` (${h})`;
  if (!h) return ` (${f})`;
  return ` (♂ ${h} / ♀ ${f})`;
}

const KG_RE = /^(\d+(?:[.,]\d+)?)\s*kg$/i;
const kgOf = (s: string) => parseFloat(s.replace(',', '.'));

/**
 * Le mouvement tel que l'éditeur le manipule (#521, lot 3), écrit ensuite par
 * `serializeMovementRow`. `null` pour toute forme que l'éditeur ne sait pas
 * écrire : note, niveau, reps non numériques (`6×1`, `8/bras`, `10-12`,
 * `selon niveau`, `35%`, durée, km), split de quantité sans symbole
 * (`15/12 cal`), reps ♂/♀ hors cardio, charge non numérique ou hors kg.
 */
export function parsedToMovementRow(m: ParsedMovement): MovementRow | null {
  if (m.note || m.level) return null;
  const reps = m.reps?.trim() ?? '';
  // `30 s` : durée d'un intervalle (lot 9), unité `s` de l'éditeur ; `30"` écrit tel quel reste hors du lot.
  const q = reps.match(/^(\d+)\s*(m|cal|s)?$/i);
  if (reps && !q) return null;
  const unit = (q?.[2]?.toLowerCase() ?? 'reps') as MovementRow['unit'];
  let men = q ? parseInt(q[1], 10) : null;
  let women: number | null = null;
  if (m.reps_h || m.reps_f) {
    if (!/^\d+$/.test(m.reps_h ?? '') || !/^\d+$/.test(m.reps_f ?? '')) return null;
    if (unit === 'reps' && !isCardioMovement(m.name)) return null;
    men = parseInt(m.reps_h as string, 10);
    women = parseInt(m.reps_f as string, 10);
  }
  const h = m.charge_h?.trim() ?? '', f = m.charge_f?.trim() ?? '';
  if ((h || f) && !(KG_RE.test(h) && KG_RE.test(f))) return null;
  const weightKg = h ? kgOf(h) : null;
  const weightKgWomen = f && kgOf(f) !== weightKg ? kgOf(f) : null;
  return { reps: men, repsWomen: women, unit, name: m.name, weightKg, weightKgWomen };
}

/**
 * Reps ♀ d'un mouvement hors cardio (`♀ 2 RMU / ♂ 3 RMU`) : l'éditeur n'en a
 * pas le champ. La ligne garde les reps ♂ et la note coach porte les reps ♀
 * (« Ring Muscle-ups : ♀ 2 reps », lot 4 de #521). Rend le mouvement à
 * écrire et la note, `null` quand il n'y a rien à séparer.
 */
/** Notes d'alternative d'une séance, dans l'ordre des lignes (Musculation puis metcon). */
export function alternativeNotes(entry: Pick<ImportEntry, 'musculation' | 'movements'>): string[] {
  return [...entry.musculation, ...entry.movements].flatMap(x => (x.alt_note ? [x.alt_note] : []));
}

export function splitFemaleReps(m: ParsedMovement): { movement: ParsedMovement; note: string | null } | null {
  if (!m.reps_h || !m.reps_f || !/^\d+$/.test(m.reps_h) || !/^\d+$/.test(m.reps_f)) return null;
  if (m.reps?.trim() !== m.reps_h || isCardioMovement(m.name)) return null;
  const women = parseInt(m.reps_f, 10);
  const note = m.reps_f === m.reps_h ? null : `${m.name} : ♀ ${countOf(women, 'rep', 'reps')}`;
  return { movement: { ...m, reps: m.reps_h, reps_h: null, reps_f: null }, note };
}

/** Une ligne de metcon : `21 Thruster (43/30 kg)` — jamais de `@` (crédit de badges). */
export function serializeImportMovement(m: ParsedMovement): string {
  const row = parsedToMovementRow(m);
  if (row) return serializeMovementRow(row);
  // Formes que l'éditeur ne sait pas écrire : mise en forme propre à l'import, inchangée.
  const parts: string[] = [];
  const reps = m.reps?.trim() ?? '';
  const n = leadingNumber(reps);
  const setsReps = reps.match(/^(\d+)×(\d+)$/);
  let head: string;
  if (setsReps) head = `${setsReps[1]}×${setsReps[2]} ${m.name}`;
  else if (m.reps_h && m.reps_f) head = `${m.reps_h}/${m.reps_f} ${m.name}`;
  else if (n != null && /^\d+$/.test(reps)) head = `${reps} ${m.name}`;
  else if (n != null) head = `${reps.replace(/^(\d+)\s+/, '$1')} ${m.name}`;
  else head = reps ? `${m.name} (${reps})` : m.name;
  parts.push(head + chargeSuffix(m));
  const extras: string[] = [];
  if (m.reps_h && m.reps_f) extras.push('♂/♀');
  if (m.level) extras.push(`niveau ${m.level}`);
  if (m.note) extras.push(m.note);
  if (extras.length) parts.push(`(${extras.join(' · ')})`);
  return parts.join(' ');
}

export interface StrengthSerialization {
  /** Lignes structurées (`serializeStrength`). */
  lines: string[];
  /** Fourchettes de charge à rappeler dans les notes (`Charges : …`). */
  chargeNotes: string[];
  /** Lignes impossibles à structurer, conservées telles quelles. */
  unstructured: string[];
  /** Gymnastique : % du max et consignes (`Toes-to-Bar : 35 % du max`), une ligne chacune. */
  gymNotes: string[];
  /** Complexe dont la charge n'est pas calculable : `Complexe : 70-75 % (mouvement de référence non précisé)`. */
  complexNotes: string[];
  /** Consignes d'exécution d'un complexe (DROP), hors charges. */
  complexInfo: string[];
  /** Autre consigne sans place sur la ligne : `Front Squat : pause 2" en bas` (lot 8 de #521). */
  instructionNotes: string[];
}

/**
 * Complexe écrit par l'éditeur (lot 5 de #521) : charge structurée en kg, sur le
 * mouvement à 1RM qu'elle nomme, ou sur le moins lourd si elle n'en nomme aucun
 * (nbstyle69/athlex-app#752) ; sinon charge libre ou charge telle qu'écrite en notes.
 */
function complexEntry(s: ParsedStrength, c: NonNullable<ParsedStrength['complex']>): StrengthEntry {
  const pct = c.refName != null || c.lightest ? s.percent : null;
  return {
    name: COMPLEX_NAME,
    sets: s.sets ?? 1,
    reps: s.reps ?? 1,
    load: pct ?? c.loadKg,
    unit: pct != null ? '%1RM' : 'kg',
    restSec: restToSeconds(s.rest),
    tempo: s.tempo,
    ...(c.loadNote ? { loadNote: c.loadNote } : {}),
    complex: { movements: c.movements, refName: pct != null ? c.refName : null, ...(pct != null && c.lightest ? { lightest: true } : {}) },
  };
}

export function complexLoadNote(c: NonNullable<ParsedStrength['complex']>): string | null {
  if (!c.unrefLoad) return null;
  return `Complexe : ${c.unrefLoad} (mouvement de référence ${c.refOutside ? 'hors du complexe' : 'non précisé'})`;
}

/** Référence retenue, montrée dans la preview : `70 % du moins lourd`, `75 % de Clean & Jerk`. */
export function complexRefText(s: Pick<ParsedStrength, 'percent' | 'complex'>): string | null {
  if (s.percent == null || !s.complex) return null;
  if (s.complex.lightest) return `${s.percent} % du moins lourd`;
  return s.complex.refName ? `${s.percent} % de ${s.complex.refName}` : null;
}

/** Charge libre d'un % du RM d'un autre mouvement : `75 % du RM Clean & Jerk` (lot 6 de #521). */
export function rmLoadNote(s: Pick<ParsedStrength, 'rm_ref' | 'rm_pct'>): string | null {
  return s.rm_ref && s.rm_pct ? `${s.rm_pct} % du RM ${s.rm_ref}` : null;
}

/** Champ % de la preview : la liste d'une montée, sinon le % de la ligne. */
export function importPctText(s: Pick<ParsedStrength, 'percent' | 'loads'>): string {
  return s.loads?.join(' / ') ?? (s.percent == null ? '' : String(s.percent));
}

/** Saisie dans ce champ ; `null` si elle est illisible (la ligne garde alors sa dernière valeur). */
export function importPctPatch(text: string): Pick<ParsedStrength, 'percent' | 'loads'> | null {
  const values = parsePctText(text);
  if (!values) return null;
  return { percent: values.length === 1 ? values[0] : null, loads: values.length > 1 ? values : undefined };
}

function describeStrength(s: ParsedStrength): string {
  const bits: string[] = [];
  if (s.sets != null && s.reps != null) bits.push(`${s.sets}×${s.reps}`);
  else if (s.reps != null) bits.push(`${s.reps}`);
  bits.push(s.exercise);
  if (s.percent != null) bits.push(gymPrLabel(s.exercise) ? `${s.percent} % du max` : `@ ${s.percent} %`);
  else if (s.loads) bits.push(`@ ${s.loads.join(' / ')} %`);
  const rm = rmLoadNote(s);
  if (rm) bits.push(`@ ${rm}`);
  if (s.rel_load) bits.push(`@ ${s.rel_load}`);
  if (s.rpe) bits.push(`RPE ${s.rpe}`);
  if (s.charge_note) bits.push(`(${s.charge_note})`);
  if (s.tempo) bits.push(`tempo ${s.tempo}`);
  if (s.rest) bits.push(`repos ${s.rest}`);
  return bits.join(' ');
}

function restToSeconds(rest: string | null): number | null {
  if (!rest) return null;
  const m = rest.match(/^(\d+)(?:'(\d{2})?|(")|$)/);
  if (!m) return null;
  if (m[3]) return parseInt(m[1], 10);
  return parseInt(m[1], 10) * 60 + (m[2] ? parseInt(m[2], 10) : 0);
}

export function serializeImportStrength(items: ParsedStrength[]): StrengthSerialization {
  const out: StrengthSerialization = { lines: [], chargeNotes: [], unstructured: [], gymNotes: [], complexNotes: [], complexInfo: [], instructionNotes: [] };
  for (const s of items) {
    if (s.complex) {
      out.lines.push(serializeStrength(complexEntry(s, s.complex)));
      const note = complexLoadNote(s.complex);
      if (note) out.complexNotes.push(note);
      if (s.complex.note) out.complexInfo.push(s.complex.note);
      continue;
    }
    const gym = gymPrLabel(s.exercise) != null;
    const range = s.charge_note?.match(/(\d+)-(\d+)%/);
    const setsNote = !!s.charge_note && /^\d+ à \d+ séries$/.test(s.charge_note);
    // % du RM d'un autre mouvement : charge libre de l'éditeur, jamais de %1RM ni de kg calculé.
    const rm = rmLoadNote(s);
    if (rm && s.sets != null && s.reps != null && s.exercise && !s.rpe) {
      const line = serializeStrength({
        name: s.exercise, sets: s.sets, reps: s.reps, load: null, unit: '%1RM',
        restSec: restToSeconds(s.rest), tempo: s.tempo, loadNote: rm,
      });
      if (line) {
        out.lines.push(line);
        if (s.charge_note && !setsNote) out.instructionNotes.push(`${s.exercise} : ${s.charge_note}`);
        continue;
      }
    }
    const pctOfMax = gym && s.reps == null && s.percent != null ? s.percent : null;
    // Lot 8 : rien de ce qui est écrit ne se perd. La charge libre réunit fourchette, RPE et
    // qualificatif de gymnastique ; toute autre consigne devient une ligne « <Mvt> : … ».
    let rest = (s.charge_note ?? '').replace(range?.[0] ?? '\u0000', ' ');
    if (setsNote) rest = '';
    const qual = gym ? rest.match(/(?:^|·)\s*max\s+([^·]+)/i) : null;
    if (qual) rest = rest.replace(qual[0], ' ');
    rest = rest.replace(/\s*·\s*/g, ' · ').replace(/^[\s·]+|[\s·]+$/g, '').trim();
    const qualText = qual ? ` ${qual[1].trim()}` : '';
    const rangeText = range ? `${range[1]}-${range[2]}` : null;
    let loadNote: string | null = null;
    // Charge relative (lot 11) : jamais calculée, réunie avec fourchette et RPE (« · », règle du lot 8).
    if (!gym) loadNote = [rangeText ? `${rangeText} %` : null, s.rel_load ?? null, s.rpe ? `RPE ${s.rpe}` : null].filter(Boolean).join(' · ') || null;
    else if (pctOfMax != null && (rangeText || qual)) loadNote = `${rangeText ?? pctOfMax} % du max${qualText}`;
    else if (pctOfMax == null && rangeText) loadNote = `${rangeText} % du max${qualText}`;
    // Compte ou mouvement changés dans la preview : la liste entière part en notes, jamais une charge fausse.
    const loads = s.loads && s.loads.length === s.sets && takesPctList(s.exercise) ? s.loads : undefined;
    const structurable = (!s.loads || !!loads) && s.sets != null && (s.reps != null || pctOfMax != null) && s.exercise
      && (pctOfMax != null || !!s.rpe || !!s.rel_load || s.percent != null || !!loads || range != null || !s.charge_note || setsNote);
    if (!structurable) { out.unstructured.push(describeStrength(s)); continue; }
    const entry: StrengthEntry = {
      name: s.exercise,
      sets: s.sets as number,
      reps: s.reps ?? 0,
      load: gym ? null : s.percent ?? (range ? parseInt(range[2], 10) : null),
      unit: '%1RM',
      ...(loads ? { loads } : {}),
      restSec: restToSeconds(s.rest),
      tempo: s.tempo,
      ...(pctOfMax != null ? { pctOfMax } : {}),
      ...(loadNote ? { loadNote } : {}),
    };
    const line = serializeStrength(entry);
    if (!line) { out.unstructured.push(describeStrength(s)); continue; }
    out.lines.push(line);
    if (gym) {
      // Reps écrites + % simple (R2) : le % du max reste en notes, qualificatif compris.
      if (pctOfMax == null && s.percent != null) out.gymNotes.push(`${s.exercise} : ${s.percent} % du max${qualText}`);
      if (s.rpe) out.gymNotes.push(`${s.exercise} : RPE ${s.rpe}`);
      if (rest) out.gymNotes.push(`${s.exercise} : ${rest}`);
    } else if (rest) out.instructionNotes.push(`${s.exercise} : ${rest}`);
  }
  return out;
}

export interface BoxWodInsert {
  box_id: string;
  created_by: string;
  title: string;
  description: string | null;
  wod_type: string | null;
  block_name: string | null;
  scheduled_date: string;
  time_cap_seconds: number | null;
  rounds: number | null;
  notes: string | null;
  video_url: null;
  is_published: true;
  leaderboard_enabled: boolean;
  sort_order: number;
  emom_interval_minutes: number | null;
  tabata_work_seconds: number | null;
  tabata_rest_seconds: number | null;
  source_pdf_url: string | null;
  source_page: number;
  source_profile: string;
  score_type: ScoreType | null;
  text_mode: 'lines' | 'free';
}

export function entryToBoxWod(
  entry: ImportEntry,
  ctx: { boxId: string; userId: string; sourcePdfUrl: string | null; sortOrder: number },
): BoxWodInsert {
  const strength = serializeImportStrength(entry.musculation);
  const description = [
    ...strength.lines,
    ...entry.movements.map(serializeImportMovement),
  ].map(l => l.trim()).filter(Boolean).join('\n') || null;

  const notes: string[] = [];
  if (entry.notes_coach.trim()) notes.push(entry.notes_coach.trim());
  if (strength.chargeNotes.length) notes.push(`Charges : ${strength.chargeNotes.join(' ; ')}`);
  if (strength.instructionNotes.length) notes.push(strength.instructionNotes.join('\n'));
  // Alternatives du coach (lot 12) : une note par ligne, recalculée de l'entrée (jamais cumulée).
  const alternatives = alternativeNotes(entry);
  if (alternatives.length) notes.push(alternatives.join('\n'));
  if (strength.gymNotes.length) notes.push(strength.gymNotes.join('\n'));
  if (strength.complexInfo.length || strength.complexNotes.length) notes.push([...strength.complexInfo, ...strength.complexNotes].join('\n'));
  if (strength.unstructured.length) notes.push(`Musculation (non structurée) :\n${strength.unstructured.map(l => `- ${l}`).join('\n')}`);

  return {
    box_id: ctx.boxId,
    created_by: ctx.userId,
    title: entry.title.trim(),
    description,
    wod_type: entry.type,
    block_name: entry.block,
    scheduled_date: entry.date,
    time_cap_seconds: timecapToSeconds(entry.timecap),
    rounds: entry.rounds,
    notes: notes.join('\n\n') || null,
    video_url: null,
    is_published: true,
    leaderboard_enabled: entry.rank,
    sort_order: ctx.sortOrder,
    emom_interval_minutes: entry.type === 'emom' ? entry.emom_interval_minutes : null,
    tabata_work_seconds: entry.type === 'tabata' ? entry.tabata_work_seconds : null,
    tabata_rest_seconds: entry.type === 'tabata' ? entry.tabata_rest_seconds : null,
    source_pdf_url: ctx.sourcePdfUrl,
    source_page: entry.source_page,
    source_profile: entry.source_profile,
    // Comme l'éditeur à la création (`sharedWodColumns`) : Score proposé selon le Type final de la preview (#521, lot 2).
    score_type: proposedScoreType(entry.type) || null,
    text_mode: 'lines',
  };
}

/** Une entrée dont la musculation ne peut pas être structurée passe orange (§5, décision C). */
export function hasUnstructuredStrength(entry: ImportEntry): boolean {
  return serializeImportStrength(entry.musculation).unstructured.length > 0;
}
