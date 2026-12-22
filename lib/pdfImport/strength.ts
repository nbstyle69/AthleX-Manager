import type { ParsedStrength } from './types';
import { EXEC_QUALIFIER_RE, isFormatScrap, resolveLineName, resolveMovementName, splitAlternative, splitImplements } from './movements';
import { gymPrLabel } from '@/lib/gymMovements';
import { computedOnReference } from '@/lib/oneRepMax';
import { parsePctList } from '@/lib/strengthBlock';
import { applyTypoFixes, normalizeQuotes, stripAccents } from './text';

/**
 * Lignes de musculation (§5) : séries × reps × charge. `percent` est un nombre
 * ou `null` ; tout ce qui n'est pas un pourcentage numérique va dans
 * `charge_note`. Une ligne par série progressive.
 */

export interface StrengthParseOptions {
  synonyms: Record<string, string>;
  typoFixes: Record<string, string>;
  /** Rounds du sous-bloc : `sets` par défaut d'une ligne `- 15 2DB Floor Press`. */
  defaultSets?: number | null;
  /** Nom du titre de sous-bloc, donné ensuite à une ligne sans mouvement (`- 1X1 @60%/70%`). */
  titleExercise?: string;
}

const LINE_PREFIX = /^\s*[-•·*]\s*/;

function parseTempo(s: string): { rest: string; tempo: string | null } {
  // `3" pause ras le sol`, `2" pause sous la parallèle`, `tempo 30X1`
  // `tempo 30X1` → `30X1` : `serializeStrength` remet le mot (sinon « tempo tempo 30X1 »).
  const m = s.match(/(\d+"\s*pause(?:\s+[a-zà-ü]+)*)|tempo\s+([\dXx]+)/i);
  if (!m) return { rest: s, tempo: null };
  return { rest: s.replace(m[0], ' ').replace(/\s+/g, ' ').trim(), tempo: (m[1] ?? m[2]).trim() };
}

function parseRest(s: string): { rest: string; restNote: string | null } {
  const m = s.match(/(\d+)(?:'(\d{2})?|")\s*(?:de\s+)?(?:rest|repos)/i);
  if (!m) return { rest: s, restNote: null };
  return { rest: s.replace(m[0], ' ').replace(/\s+/g, ' ').trim(), restNote: m[0].match(/^\d+(?:'(?:\d{2})?|")/)?.[0] ?? m[0] };
}

/** Interprète la charge après `@` : pourcentage numérique, RPE, ou note. */
/** Signe lisible : `-` → `−` (moins typographique), `+` inchangé. */
const sign = (s: string) => (s === '+' ? '+' : '−');
const REL_KG = /^([+\-−])\s*(\d+(?:[.,]\d+)?)(?:\s*\/\s*(\d+(?:[.,]\d+)?))?\s*kg(?:\s+(?:par|[àa]\s+chaque)\s+s[ée]ries?)?$/i;

/**
 * Charge relative à la série précédente (lot 11 de #521), mise en forme lisible et
 * jamais calculée : `-12%` → `−12 % de la charge précédente`, `+2,5/5kg` →
 * `+2,5/5 kg par série` (valeurs dans l'ordre écrit), `+5kg par série` →
 * `+5 kg par série`. `null` pour toute autre forme (comportement actuel).
 */
export function relativeLoad(raw: string): string | null {
  const c = raw.replace(/^de\s+/i, '').trim();
  const pct = c.match(/^([+\-−])\s*(\d+(?:[.,]\d+)?)\s*%(?:\s+de\s+la\s+charge\s+(?:utilis[ée]e|pr[ée]c[ée]dente))?$/i);
  if (pct) return `${sign(pct[1])}${pct[2]} % de la charge précédente`;
  const kg = c.match(REL_KG);
  if (kg) return `${sign(kg[1])}${kg[2]}${kg[3] ? `/${kg[3]}` : ''} kg par série`;
  return null;
}

export function interpretLoad(raw: string | null): { percent: number | null; rpe: string | null; note: string | null } {
  if (!raw) return { percent: null, rpe: null, note: null };
  const c = raw.replace(/^de\s+/i, '').trim();
  const rpe = c.match(/^RPE\s*(\d+(?:[.,]\d+)?(?:\s*[/-]\s*\d+)?)$/i);
  if (rpe) return { percent: null, rpe: rpe[1].replace(/\s+/g, ''), note: null };
  const single = c.match(/^(\d+(?:[.,]\d+)?)\s*%$/);
  if (single) return { percent: parseFloat(single[1].replace(',', '.')), rpe: null, note: null };
  const range = c.match(/^(\d+)\s*(?:-|à|a)\s*(\d+)\s*%$/);
  if (range) return { percent: null, rpe: null, note: `${range[1]}-${range[2]}%` };
  const rel = c.match(/^([+-])\s*(\d+)\s*%\s+de\s+la\s+charge\s+(?:utilis[ée]e|pr[ée]c[ée]dente)/i);
  if (rel) return { percent: null, rpe: null, note: `${rel[1]}${rel[2]} % de la charge précédente` };
  const kgDelta = c.match(/^([+-])\s*([\d,.]+(?:\s*à\s*[\d,.]+)?)\s*kg/i);
  if (kgDelta) return { percent: null, rpe: null, note: `${kgDelta[1]}${kgDelta[2]} kg vs série précédente` };
  return { percent: null, rpe: null, note: c };
}

/**
 * Un % du 1RM par série n'a de sens que sur un mouvement chargé seul : une liste reste en notes
 * sur de la gymnastique (% du max) et dans un complexe (nbstyle69/athlex-app#746).
 */
export function takesPctList(name: string): boolean {
  return !gymPrLabel(name) && !/\+|^\s*complexe?\b/i.test(name);
}

export function parseStrengthLine(rawLine: string, opts: StrengthParseOptions): ParsedStrength | null {
  let line = normalizeQuotes(applyTypoFixes(rawLine, opts.typoFixes)).replace(LINE_PREFIX, '').trim();
  if (!line) return null;

  const notes: string[] = [];
  let rpe: string | null = null;
  let rmRef: string | null = null;

  // Parenthèses
  line = line.replace(/\(([^)]*)\)/g, (_, inner: string) => {
    const t = inner.trim();
    const r = t.match(/^RPE\s*(\d+(?:[.,]\d+)?(?:\s*[/-]\s*\d+)?)$/i);
    if (r) { rpe = r[1].replace(/\s+/g, ''); return ' '; }
    if (/^DU\s+RM\s+CLEAN/i.test(t)) { notes.push('⚠️ RM Clean'); return ' '; }
    if (/^\+\s*lourd/i.test(t)) { notes.push(t.replace(/^\+\s*/, '+ ')); return ' '; }
    // `(RM C&J)` : la référence du % (lot 6 de #521).
    const rm = t.match(/^(?:du\s+)?RM\s+(.+)$/i);
    if (rm && !rmRef) { rmRef = rm[1].trim(); return ' '; }
    if (t) notes.push(t);
    return ' ';
  }).replace(/\s+/g, ' ').trim();

  const tempoRes = parseTempo(line);
  line = tempoRes.rest;
  const restRes = parseRest(line);
  line = restRes.rest;

  // `+5kg par série`, `+2,5 kg à chaque série` sans @ : charge relative, pas une partie du nom (lot 11).
  let relLoad: string | null = null;
  const relTail = line.match(/\s+([+\-−]\s*\d+(?:[.,]\d+)?(?:\s*\/\s*\d+(?:[.,]\d+)?)?\s*kg\s+(?:par|[àa]\s+chaque)\s+s[ée]ries?)\s*$/i);
  if (relTail) { relLoad = relativeLoad(relTail[1]); line = line.slice(0, relTail.index).trim(); }

  // Charge après @
  let loadRaw: string | null = null;
  const at = line.match(/\s*@\s*(.+)$/);
  if (at) { loadRaw = at[1].trim(); line = line.slice(0, at.index).trim(); }
  // `@75-80% RPE 8`, `@80% RPE 7` : le RPE collé après la charge est un RPE (lot 8 de #521).
  const rpeInLoad = loadRaw?.match(/^(.+?)\s+RPE\s*(\d+(?:[.,]\d+)?(?:\s*[/-]\s*\d+)?)$/i);
  if (rpeInLoad) { rpe = rpeInLoad[2].replace(/\s+/g, ''); loadRaw = rpeInLoad[1].trim(); }
  // Charge relative après le @, seule (`@-12%`) ou après une charge de départ écrite (`@70% +5kg par série`).
  if (loadRaw && !relLoad) {
    const whole = relativeLoad(loadRaw);
    const after = loadRaw.match(/^(\d+(?:[.,]\d+)?\s*%)\s+([+\-−].+)$/);
    if (whole) { relLoad = whole; loadRaw = null; }
    else if (after && relativeLoad(after[2])) { relLoad = relativeLoad(after[2]); loadRaw = after[1]; }
  }
  // `@80% RM Back Squat`, `@80% du RM Back Squat`
  const atRm = loadRaw?.match(/^(\d+(?:[.,]\d+)?(?:\s*(?:-|à)\s*\d+(?:[.,]\d+)?)?)\s*%\s*(?:du\s+)?RM\s+(.+)$/i);
  if (atRm && !rmRef) { loadRaw = `${atRm[1]}%`; rmRef = atRm[2].trim(); }
  const rpeSuffix = line.match(/\s+RPE\s*(\d+(?:[.,]\d+)?(?:\s*[/-]\s*\d+)?)$/i);
  if (rpeSuffix) { rpe = rpeSuffix[1].replace(/\s+/g, ''); line = line.slice(0, rpeSuffix.index).trim(); }

  let sets: number | null = null;
  let reps: number | null = null;
  let exercise: string | null = null;
  /** Séries écrites (`S X R`), sans fourchette : seul cas où une liste de % se lit. */
  let setsWritten = false;
  let m: RegExpMatchArray | null;

  if ((m = line.match(/^(\d+)(?:\s*à\s*(\d+))?\s*[xX×]\s*(\d+)\s*(.*)$/))) {
    sets = parseInt(m[2] ?? m[1], 10);
    if (m[2]) notes.unshift(`${m[1]} à ${m[2]} séries`);
    reps = parseInt(m[3], 10);
    setsWritten = !m[2];
    exercise = m[4].trim();
  } else if ((m = line.match(/^1\s*RM\s+(.+?)\s+du\s+jour$/i)) || (m = line.match(/^1\s*RM\s+(.+)$/i))) {
    sets = 1; reps = 1; exercise = m[1].trim();
    notes.unshift('1RM du jour');
  } else if ((m = line.match(/^(\d+)(?:\s*à\s*(\d+))?\s+(.+)$/))) {
    sets = opts.defaultSets ?? null;
    reps = parseInt(m[2] ?? m[1], 10);
    if (m[2]) notes.unshift(`${m[1]} à ${m[2]} reps`);
    exercise = m[3].trim();
  } else if ((m = line.match(/^AMRAP\s+(.+)$/i))) {
    sets = opts.defaultSets ?? null; reps = null; exercise = m[1].trim();
    notes.unshift('AMRAP');
  } else {
    return null;
  }

  // `N répétitions @ P %` : pas de mouvement écrit, la ligne reste en notes telle qu'écrite (lot 16).
  if (exercise && isFormatScrap(stripAccents(exercise))) return null;
  const qual = exercise?.match(EXEC_QUALIFIER_RE);
  if (qual && exercise) { exercise = exercise.replace(EXEC_QUALIFIER_RE, ' ').trim(); notes.push(qual[1]); }

  const load = interpretLoad(loadRaw);
  if (load.rpe) rpe = load.rpe;
  // `Back Squat ou Front Squat` : la 1re option sur la ligne, les autres en note (lot 12).
  const gear = exercise ? splitImplements(exercise) : null;
  if (gear) exercise = gear.name;
  const alt = exercise ? splitAlternative(exercise) : null;
  if (alt) exercise = alt.first;
  const line_ = exercise ? resolveLineName(exercise, opts.synonyms) : { res: { name: '', resolved: false }, notes: [] };
  const res = line_.res;
  notes.push(...line_.notes);

  // % du RM d'un autre mouvement : charge libre, jamais un %1RM du mouvement lui-même.
  // Le mouvement lui-même (`Back Squat @75% (RM Back Squat)`) garde sa charge structurée.
  let rm: { rm_ref: string; rm_pct: string } | null = null;
  let percent = load.percent;
  let otherRm = false;
  const range = load.note?.match(/^(\d+)-(\d+)%$/);
  if (rmRef) {
    // Résolu par le catalogue et les synonymes du profil ; sinon tel qu'écrit.
    const resolvedRef = resolveMovementName(rmRef, opts.synonyms);
    const ref = resolvedRef.resolved ? resolvedRef.name : rmRef;
    const pct = percent != null ? String(percent) : range ? `${range[1]}-${range[2]}` : null;
    otherRm = ref.toLowerCase() !== res.name.toLowerCase();
    // Règle 6 (nbstyle69/athlex-app#752) : l'app calcule déjà ce % sur la référence écrite.
    if (percent != null && !load.rpe && !relLoad && computedOnReference(res.name, ref)) otherRm = false;
    if (!otherRm) { /* décision 2 : rien de plus */ }
    else if (pct) { rm = { rm_ref: ref, rm_pct: pct }; percent = null; }
    else notes.push(`RM ${rmRef}`);
  }
  // `1X2 Mvt @30% / 50% / 60%` : montée, une série par % (3 × 2) ; `3X2 …` : un % par série.
  // Tout autre compte reste en notes, tel qu'écrit.
  const loads = setsWritten && loadRaw && !otherRm && takesPctList(exercise ?? '') && takesPctList(res.name || (opts.titleExercise ?? ''))
    ? parsePctList(`@ ${loadRaw}`, sets === 1 ? loadRaw.split('/').length : sets!)
    : null;
  if (loads) sets = loads.length;
  if (load.note && !loads && !(rm && range)) notes.unshift(load.note);

  const chargeNote = notes.length ? Array.from(new Set(notes)).join(' ') : null;

  return {
    exercise: res.name,
    resolved: res.resolved,
    sets,
    reps,
    percent,
    ...(loads ? { loads } : {}),
    rpe,
    charge_note: chargeNote,
    tempo: tempoRes.tempo,
    rest: restRes.restNote,
    ...(rm ?? {}),
    ...(relLoad ? { rel_load: relLoad } : {}),
    ...(alt ? { alt_note: alt.note } : gear ? { alt_note: `${res.name} : ${gear.note}` } : {}),
  };
}
