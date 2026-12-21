import { getMovementCatalog, type CatalogMovement } from '@/lib/movementCatalog';
import GLOBAL_SYNONYMS from './movement-synonyms.json';
import type { ChargeOrder, ParsedMovement } from './types';
import { applyTypoFixes, normKey, normalizeQuotes, stripAccents } from './text';
import { gymPrLabel } from '@/lib/gymMovements';

/**
 * Lignes de mouvement (§4) et résolution vers le catalogue officiel (§4.4).
 *
 * Le catalogue est le store de `lib/movementCatalog` (Supabase, snapshot en
 * repli ; la route d'import le charge avant de parser), inactifs compris :
 * « résolu » = le nom nettoyé correspond, via synonymes puis rapprochement
 * flou (≥ 0,85), à un nom du catalogue. Un mouvement résolu prend la casse
 * exacte du catalogue ; un mouvement non résolu garde son nom brut nettoyé et
 * reste insérable (ligne orange en preview).
 */

export interface MovementParseOptions {
  chargeOrder: ChargeOrder;
  synonyms: Record<string, string>;
  typoFixes: Record<string, string>;
}

export interface MovementParse {
  movement: ParsedMovement;
  /** `chargeOrder = unknown` et deux charges → la plus lourde = H, à vérifier. */
  chargeAmbiguous: boolean;
  /** `15/12 cal Row` sans symbole : la plus grande quantité = H, à vérifier (lot 4 de #521). */
  quantityAmbiguous: boolean;
}

let indexedFrom: CatalogMovement[] | null = null;
let catalogByKey = new Map<string, string>();

/** Index nom normalisé → nom officiel, reconstruit quand le store change. */
function catalogIndex(): Map<string, string> {
  const current = getMovementCatalog();
  if (current !== indexedFrom) {
    catalogByKey = new Map(current.map(m => [normKey(m.name), m.name]));
    indexedFrom = current;
  }
  return catalogByKey;
}
const GLOBAL_SYN: Record<string, string> = GLOBAL_SYNONYMS;

export interface Resolution { name: string; resolved: boolean }

export function resolveMovementName(raw: string, profileSynonyms: Record<string, string> = {}): Resolution {
  const cleaned = cleanMovementName(raw);
  if (!cleaned) return { name: raw.trim(), resolved: false };
  const key = normKey(cleaned);

  const viaProfile = lookupSyn(key, profileSynonyms);
  if (viaProfile) return viaProfile;
  const viaGlobal = lookupSyn(key, GLOBAL_SYN);
  if (viaGlobal) return viaGlobal;

  const CATALOG_BY_KEY = catalogIndex();
  const exact = CATALOG_BY_KEY.get(key);
  if (exact) return { name: exact, resolved: true };

  // Pluriel / singulier simple
  const sing = key.replace(/s\b/g, '');
  for (const [k, name] of CATALOG_BY_KEY) {
    if (k.replace(/s\b/g, '') === sing) return { name, resolved: true };
  }
  // Pluriel d'un synonyme (`Élévations latérales`), même règle sur les deux clés (lot 18).
  const viaPlural = lookupSyn(key, profileSynonyms, singularKey) ?? lookupSyn(key, GLOBAL_SYN, singularKey);
  if (viaPlural) return viaPlural;

  let best: { name: string; score: number } | null = null;
  for (const [k, name] of CATALOG_BY_KEY) {
    if (!sameImplement(key, k)) continue;
    const score = similarity(key, k);
    if (!best || score > best.score) best = { name, score };
  }
  if (best && best.score >= 0.85) return { name: best.name, resolved: true };
  return { name: cleaned, resolved: false };
}

/** Singulier d'une clé : `s` / `x` final des mots de 4 lettres ou plus (`dus`, `box`, `bs` ne bougent pas). */
const singularKey = (key: string) => key.replace(/([a-z]{3,})[sx](?![a-z0-9])/g, '$1');

/**
 * KB et DB ne sont pas interchangeables (lot 18) : à une lettre près, le rapprochement flou
 * lisait `KB Push Press` comme `DB Push Press`. Un nom KB ne va que vers une entrée KB,
 * un nom DB jamais vers une entrée KB.
 */
const sameImplement = (key: string, entry: string) => (/\bkb\b/.test(key) ? /\bkb\b/.test(entry) : !(/\bdb\b/.test(key) && /\bkb\b/.test(entry)));

function lookupSyn(key: string, table: Record<string, string>, norm: (k: string) => string = k => k): Resolution | null {
  for (const [from, to] of Object.entries(table)) {
    if (norm(normKey(from)) === norm(key)) {
      const cat = catalogIndex().get(normKey(to));
      return cat ? { name: cat, resolved: true } : { name: to, resolved: false };
    }
  }
  return null;
}

/** `P&D` (pause & descente), `P&P`… : qualificatif d'exécution, pas une partie du nom. */
export const EXEC_QUALIFIER_RE = /\s*\b(P&[A-Z])\b\s*/;

/** Préfixe `Dual DB`, `Double DB`, `2DB`, `2XDB` : nombre d'haltères, résolu comme `DB` (lot 15 de #521). */
const DB_COUNT_RE = /^(?:dual|double|2\s*x?)\s*DB\b/i;

/** Mot répété par le PDF (`Deadlift Deadlift`) : écrit une seule fois (lot 18). */
const DOUBLED_WORD_RE = /(?<!\S)(\p{L}[\p{L}'-]*)(?:\s+\1)+(?!\S)/giu;

/** Retire les qualificatifs entre parenthèses de type `(technique)` et le mot répété ; préfixe `Dual DB` / `2DB` → `DB`, `2DB` ailleurs → `Dual DB`. */
export function cleanMovementName(raw: string): string {
  return stripAccents(raw)
    .replace(/\((?:technique|resistance|résistance|skill)\)/gi, '')
    .trim()
    .replace(DB_COUNT_RE, 'DB')
    .replace(/\b2\s*DB\b/gi, 'Dual DB')
    .replace(/\s+/g, ' ')
    .replace(DOUBLED_WORD_RE, '$1')
    .trim();
}

/**
 * Résolution d'un nom de ligne (lot 15 de #521) : le nombre d'haltères (`Dual DB`) et le
 * qualificatif `Strict` sans entrée Strict au catalogue restent en note, jamais perdus.
 */
export function resolveLineName(name: string, synonyms: Record<string, string>): { res: Resolution; notes: string[] } {
  const notes: string[] = [];
  const db = name.trim().match(DB_COUNT_RE);
  if (db) notes.push(db[0]);
  let res = resolveMovementName(name, synonyms);
  const strict = name.match(/^strict\s+(.+)$/i);
  if (!res.resolved && strict) {
    const rest = resolveMovementName(strict[1], synonyms);
    if (rest.resolved) { res = rest; notes.unshift('Strict'); }
  }
  return { res, notes };
}

/** Similarité de Levenshtein normalisée (1 = identique). */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  const prev = new Array<number>(b.length + 1);
  const cur = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j];
  }
  return 1 - prev[b.length] / Math.max(a.length, b.length);
}

// ── Ligne de mouvement ─────────────────────────────────────────────────────

const LINE_PREFIX = /^\s*[-•·*]\s*/;

/** Une ligne « mouvement » commence par un tiret puis un chiffre, un `X` ou un pourcentage. */
export function looksLikeMovementLine(line: string): boolean {
  const s = normalizeQuotes(line).replace(LINE_PREFIX, '');
  return /^(?:\d|X\s|♀|♂)/i.test(s);
}

function extractParens(s: string): { rest: string; notes: string[] } {
  const notes: string[] = [];
  const rest = s.replace(/\(([^)]*)\)/g, (_, inner: string) => {
    const t = inner.trim();
    if (t) notes.push(t);
    return ' ';
  }).replace(/\s+/g, ' ').trim();
  return { rest, notes };
}

function normalizeRpe(s: string): string | null {
  const m = s.match(/RPE\s*(\d+(?:[.,]\d+)?(?:\s*[/-]\s*\d+)?)/i);
  return m ? `RPE ${m[1].replace(/\s+/g, '')}` : null;
}

/** `35/50kg` → ["35kg","50kg"] ; `2X24 / 2X16` → ["2X24","2X16"]. */
function splitPair(charge: string): [string, string] | null {
  const m = charge.match(/^\s*([\d.,]+(?:\s*[xX×]\s*[\d.,]+)?)\s*\/\s*([\d.,]+(?:\s*[xX×]\s*[\d.,]+)?)\s*(kg|lbs?|%)?\s*$/i);
  if (!m) return null;
  const unit = m[3] ?? '';
  return [`${m[1].replace(/\s+/g, '')}${unit}`, `${m[2].replace(/\s+/g, '')}${unit}`];
}

function chargeWeight(s: string): number {
  const m = s.match(/([\d.,]+)\s*[xX×]\s*([\d.,]+)/);
  if (m) return parseFloat(m[1].replace(',', '.')) * parseFloat(m[2].replace(',', '.'));
  const n = s.match(/[\d.,]+/);
  return n ? parseFloat(n[0].replace(',', '.')) : 0;
}

export function assignCharges(
  charge: string | null,
  order: ChargeOrder,
): { charge_h: string | null; charge_f: string | null; ambiguous: boolean } {
  if (!charge) return { charge_h: null, charge_f: null, ambiguous: false };
  const pair = splitPair(charge);
  if (!pair) return { charge_h: charge, charge_f: charge, ambiguous: false };
  const [a, b] = pair;
  if (order === 'FH') return { charge_f: a, charge_h: b, ambiguous: false };
  if (order === 'HF') return { charge_h: a, charge_f: b, ambiguous: false };
  const heavyFirst = chargeWeight(a) >= chargeWeight(b);
  return { charge_h: heavyFirst ? a : b, charge_f: heavyFirst ? b : a, ambiguous: true };
}

/** `♀60kg / ♂90kg`, `♂ 90 / ♀ 60 kg` : deux charges désignées par leur symbole. */
const SEXED_CHARGE_RE = /([♀♂])\s*(\d+(?:[.,]\d+)?)\s*(?:kg)?\s*\/\s*([♀♂])\s*(\d+(?:[.,]\d+)?)\s*kg/i;

/** Charges ♂/♀ lues sur leurs symboles (jamais sur leur position), et le reste de la ligne. */
export function sexedCharges(line: string): { charge_h: string; charge_f: string; rest: string } | null {
  const m = line.match(SEXED_CHARGE_RE);
  if (!m || m.index == null || m[1] === m[3]) return null;
  const first = `${m[2]}kg`, second = `${m[4]}kg`;
  const rest = `${line.slice(0, m.index)} ${line.slice(m.index + m[0].length)}`.replace(/\s+/g, ' ').trim();
  return m[1] === '♂'
    ? { charge_h: first, charge_f: second, rest }
    : { charge_h: second, charge_f: first, rest };
}

/** Ligne qui ne porte que des charges ♀/♂ (`- ♀60kg / ♂90kg`) : complément du mouvement précédent. */
export function loneSexedCharges(rawLine: string): { charge_h: string; charge_f: string } | null {
  const s = sexedCharges(normalizeQuotes(rawLine).replace(LINE_PREFIX, '').trim());
  return s && s.rest === '' ? { charge_h: s.charge_h, charge_f: s.charge_f } : null;
}

/** Un nom de mouvement : commence par une lettre et en compte au moins deux (jamais `10 reps`, `3 séries`). */
const MOVE_NAME_RE = /^\p{L}(?:.*\p{L})+/u;

/**
 * Alternative du coach dans un nom (lot 12 de #521) : `Toes-to-Bar ou Hanging Knee
 * Raises`, `A ou B ou C` (` ou `, ` or `, casse ignorée). La 1re option reste sur la
 * ligne, dans l'ordre du coach, jamais échangée ; les autres vont dans une note
 * « <1re telle qu'écrite> : ou <2e> ou <3e> ». `null` si un côté n'est pas un nom de
 * mouvement (`8 ou 10 reps`, `2 ou 3 séries`) : comportement actuel.
 */
export function splitAlternative(name: string): { first: string; note: string } | null {
  const parts = name.split(/\s+(?:ou|or)\s+/i).map(p => p.trim());
  if (parts.length < 2 || !parts.every(p => MOVE_NAME_RE.test(p) && !/^(?:reps?|s[ée]ries?|sets?|rounds?|tours?)\b/i.test(p))) return null;
  return { first: parts[0], note: `${parts[0]} : ou ${parts.slice(1).join(' ou ')}` };
}

const IMPLEMENT = '(?:KB|DB|(?:ODD\\s+)?objects?|objets?)';
const IMPLEMENTS_RE = new RegExp(`^(${IMPLEMENT}(?:\\s*[/,]\\s*${IMPLEMENT}|\\s+(?:ou|or)\\s+${IMPLEMENT})+)\\s+(\\p{L}.*)$`, 'iu');

/**
 * Matériel au choix pour un même mouvement (lot 18) : `DB / KB or ODD objects <Mvt>`.
 * Le nom devient l'entrée exacte du catalogue pour un matériel écrit (DB, puis KB), sinon le
 * nom seul ; le choix va en note (« DB, KB ou objet »). `null` sans « ou » / « or », ou si une
 * autre alternative suit : comportement actuel.
 */
export function splitImplements(name: string): { name: string; note: string } | null {
  const m = name.match(IMPLEMENTS_RE);
  if (!m || !/\s(?:ou|or)\s/i.test(m[1]) || /(?:^|\s)(?:ou|or)\s|^[/,]/i.test(m[2])) return null;
  const items = m[1].split(/\s*[/,]\s*|\s+(?:ou|or)\s+/i).map(i => (/^(?:kb|db)$/i.test(i) ? i.toUpperCase() : 'objet'));
  const move = m[2].trim();
  const entry = ['DB', 'KB'].filter(i => items.includes(i))
    .map(i => catalogIndex().get(normKey(`${i} ${move}`))).find(Boolean);
  return { name: entry ?? move, note: `${items.slice(0, -1).join(', ')} ou ${items[items.length - 1]}` };
}

const PAUSE_RE = /^(\d+\s*["'])\s*pause$/i;
const seqKey = (s: string) => s.toLowerCase().replace(/(\d)\s+(?=m\b|cal\b|%)/g, '$1').replace(/\s+/g, ' ').trim();

/**
 * Séquence avec pauses (lot 14 de #521) : `3m HSW / 20" Pause / 3m HSW / 20" Pause / 3m HSW`,
 * `25% RMU / 15" Pause / … (CAP à 4)`. Seulement si les N répétitions et les pauses sont
 * identiques : la ligne est réécrite (gymnastique en % du max : `P% Mvt`, N séries ;
 * quantité : N × Q dans la même unité, seul calcul permis) et une note la décrit. Sinon
 * `null` : comportement actuel, sans moyenne ni regroupement deviné.
 */
export function parsePauseSequence(line: string): { line: string; count: number; note: (name: string) => string } | null {
  const parts = line.split(/\s*\/\s*/);
  if (parts.length < 3 || parts.length % 2 === 0) return null;
  let last = parts[parts.length - 1];
  const tails: string[] = [];
  for (let t; (t = last.match(/\s*\(([^()]*)\)\s*$/)); last = last.slice(0, t.index)) tails.unshift(t[1].trim());
  const segs = [...parts.slice(0, -1), last].filter((_, i) => i % 2 === 0);
  const pauses = parts.filter((_, i) => i % 2 === 1);
  if (!pauses.every(p => PAUSE_RE.test(p)) || segs.some(s => PAUSE_RE.test(s))) return null;
  if (new Set(segs.map(seqKey)).size !== 1 || new Set(pauses.map(seqKey)).size !== 1) return null;
  const n = segs.length;
  const pause = pauses[0].match(PAUSE_RE)![1].replace(/\s+/g, '');
  const tail = tails.filter(Boolean).map(t => `, ${t}`).join('');
  const pct = segs[0].match(/^(\d+(?:[.,]\d+)?)\s*%\s+(\p{L}.*)$/u);
  if (pct) {
    if (!gymPrLabel(resolveMovementName(pct[2], {}).name)) return null;
    return { line: `${pct[1]}% ${pct[2]}`, count: n, note: name => `${name} : ${pause} de pause entre les séries${tail}` };
  }
  const q = segs[0].match(/^(\d+)\s*(m|cal)?\s+(\p{L}.*)$/iu);
  if (!q) return null;
  const total = n * parseInt(q[1], 10);
  const unit = q[2] ? ` ${q[2]}` : '';
  return {
    line: `${total}${unit} ${q[3]}`,
    count: n,
    note: name => `${name} : en ${n} × ${q[1]} ${q[2]?.toLowerCase() ?? 'reps'}, ${pause} de pause${tail}`,
  };
}

/**
 * Analyse une ligne de mouvement selon les regex §4.2 (premier qui matche).
 * Rend `null` si la ligne n'est pas un mouvement.
 */
/**
 * Bouts de format lus à tort comme nom (lot 16) : repos (`rest`), `reps` ou `répétitions` sans
 * mouvement, `OFF` isolé ou suivi de sa consigne, en-tête `W" ON / R" OFF X N`.
 */
const FORMAT_SCRAP_RE = /^(?:rest|repos|reps?|r[ée]p[ée]titions?|repetiton|kg|x|\*+|rounds?\s*:?)$/i;
const ON_OFF_RE = /(?:^|\s)(?:ON|OFF)(?:\s|$)/;
export const isFormatScrap = (name: string) => FORMAT_SCRAP_RE.test(name.trim()) || ON_OFF_RE.test(name);

export function parseMovementLine(rawLine: string, opts: MovementParseOptions): MovementParse | null {
  let line = normalizeQuotes(applyTypoFixes(rawLine, opts.typoFixes)).replace(LINE_PREFIX, '').trim();
  if (!line) return null;
  const seq = parsePauseSequence(line);
  if (seq) line = seq.line;

  const notes: string[] = [];
  let charge: string | null = null;
  let reps_h: string | null = null;
  let reps_f: string | null = null;
  let quantityAmbiguous = false;

  // `12 Deadlifts ♀60kg / ♂90kg` : charges par symbole, lues avant les reps par sexe.
  const sexedCharge = sexedCharges(line);
  if (sexedCharge) line = sexedCharge.rest;

  // ♀ 2 RMU / ♂ 3 RMU
  const femaleSexes = line.match(/♀\s*(\d+)\s*([^/]+?)\s*\/\s*♂\s*(\d+)\s*(.+)$/);
  const sexes = femaleSexes ?? line.match(/♂\s*(\d+)\s*([^/]+?)\s*\/\s*♀\s*(\d+)\s*(.+)$/);
  if (sexes) {
    // Le symbole lu décide, pas la position du premier caractère de la ligne.
    const femaleFirst = femaleSexes != null;
    reps_f = femaleFirst ? sexes[1] : sexes[3];
    reps_h = femaleFirst ? sexes[3] : sexes[1];
    line = `${reps_h} ${sexes[4].trim()}`;
  }

  // RPE (entre parenthèses, en suffixe, ou après @)
  const paren = extractParens(line);
  line = paren.rest;
  /** `(Ring Rows ou Jumping Pull-ups)`, `(ou Squat Thrusts)` : alternative, en note de séance (lot 15). */
  const parenAlts: string[] = [];
  for (const n of paren.notes) {
    if (/^(?:ou|or)\s+\S/i.test(n.trim()) || splitAlternative(n.trim())) { parenAlts.push(n.trim()); continue; }
    const rpe = normalizeRpe(n);
    if (rpe && /^RPE/i.test(n.trim())) { charge = rpe; continue; }
    // `(6/9kg)`, `(24kg)` : une charge, pas une note (ordre du profil, comme `6/9kg` nu).
    if (!charge && /^[\d.,]+(?:\s*\/\s*[\d.,]+)?\s*kg$/i.test(n)) { charge = n.replace(/\s+/g, ''); continue; }
    if (/^CAP\b/i.test(n)) { notes.push(n.replace(/\s+/g, ' ')); continue; }
    if (/^DU\s+RM\s+CLEAN/i.test(n)) { notes.push('⚠️ RM Clean, pas RM Front Squat'); continue; }
    if (/^RM\s+\w+/i.test(n)) { notes.push(n.replace(/\s+/g, ' ')); continue; }
    if (/UBK\s+max/i.test(n)) { notes.push(n.replace(/maximum/i, 'max')); continue; }
    notes.push(n);
  }
  const rpeSuffix = line.match(/\s*@?\s*(RPE\s*\d+(?:[.,]\d+)?(?:\s*[/-]\s*\d+)?)\s*$/i);
  if (rpeSuffix) {
    charge = normalizeRpe(rpeSuffix[1]);
    line = line.slice(0, rpeSuffix.index).trim();
  }

  // Charge après @, ou en suffixe nu (`21 Thruster 35/50kg`, `10 KB Swing 24kg`)
  const at = line.match(/\s*@\s*(.+)$/);
  if (at) {
    const c = at[1].trim();
    line = line.slice(0, at.index).trim();
    // `@75% 3" Pause au dessus du genoux` : la charge s'arrête au nombre/unité, le reste est une note.
    const num = c.match(/^(?:de\s+)?([\d.,]+(?:\s*[-à]\s*[\d.,]+)?\s*(?:%|kg|lbs?)?(?:\s*\/\s*[\d.,]+\s*(?:%|kg|lbs?)?)?)\s*(.*)$/i);
    if (num && num[2] && !/^(?:%|kg|lbs?)/i.test(num[2])) {
      charge = num[1].replace(/\s+/g, '');
      notes.push(num[2].trim());
    } else {
      charge = normalizeRpe(c) ?? c.replace(/^de\s+/i, '');
    }
  } else {
    const bare = line.match(/\s+([\d.,]+(?:\s*[xX×]\s*[\d.,]+)?(?:\s*\/\s*[\d.,]+(?:\s*[xX×]\s*[\d.,]+)?)?\s*(?:kg|lbs?))$/i);
    if (bare && /\S\s+\S/.test(line.slice(0, bare.index))) {
      charge = bare[1].replace(/\s+/g, '');
      line = line.slice(0, bare.index).trim();
    }
  }

  let reps: string | null = null;
  let name: string | null = null;
  let m: RegExpMatchArray | null;

  // sets X reps name  (`6X1 Squat Snatch`, `3 à 4 X3 Clean Pull`)
  if ((m = line.match(/^(\d+)(?:\s*à\s*(\d+))?\s*[xX×]\s*(\d+)\s+(.+)$/))) {
    const sets = m[2] ?? m[1];
    if (m[2]) notes.unshift(`${m[1]} à ${m[2]} séries`);
    reps = `${sets}×${m[3]}`;
    name = m[4];
  }
  // reps(/side)(unit) name  (`8/bras Tirage`, `8/8 Single leg`, `20-30"/côté Plank`, `500m Ski`, `40 Cal Row`)
  else if ((m = line.match(/^(\d+(?:\s*(?:-|à)\s*\d+)?)\s*(m|km|cal|"|')?\s*(?:\/\s*(c[oô]t[ée]|bras|jambe|\d+))?\s*(m|km|cal|"|')?\s+(.+)$/i))
    && /^\d+$/.test(m[1]) && /^\d+$/.test(m[3] ?? '') && /^(?:m|cal)$/i.test(m[2] ?? m[4] ?? '')) {
    // `15/12 cal Row`, `400/500 m Run` sans symbole : la plus grande quantité à ♂,
    // la plus petite à ♀ ; signalée à vérifier si elles diffèrent (lot 4 de #521).
    const unit = (m[2] ?? m[4] as string).toLowerCase();
    const a = parseInt(m[1], 10), b = parseInt(m[3] as string, 10);
    const hi = Math.max(a, b), lo = Math.min(a, b);
    reps = `${hi} ${unit}`;
    name = m[5];
    if (hi !== lo) { reps_h = String(hi); reps_f = String(lo); quantityAmbiguous = true; }
  }
  else if ((m = line.match(/^(\d+(?:\s*(?:-|à)\s*\d+)?)\s*(m|km|cal|"|')?\s*(?:\/\s*(c[oô]t[ée]|bras|jambe|\d+))?\s*(m|km|cal|"|')?\s+(.+)$/i))) {
    // On garde la forme lue (`8/bras`, `20-30"/côté`, `12m`, `40 Cal`) : elle est
    // relue telle quelle par le coach en preview.
    reps = line.slice(0, line.length - m[5].length).replace(/\s*à\s*/, '-').replace(/\s+/g, ' ').trim();
    name = m[5];
  }
  // pct% name  (`25% T2B`) ; fourchette `20-25% RMU` seulement en gymnastique (% du max, lot 7 de #521)
  else if ((m = line.match(/^(\d+(?:\s*(?:-|à)\s*\d+)?)\s*%\s+(.+)$/))
    && (/^\d+$/.test(m[1]) || gymPrLabel(resolveMovementName(m[2], opts.synonyms).name) != null)) {
    name = m[2];
    m[1] = m[1].replace(/\s*(?:-|à)\s*/, '-');
    const maxIdx = notes.findIndex(n => /s[ée]rie\s+max/i.test(n));
    if (maxIdx >= 0) {
      const nameWords = new Set(name.toLowerCase().split(/\s+/));
      const qualifier = notes[maxIdx]
        .replace(/s[ée]rie\s+max/i, '')
        .split(/\s+/)
        .filter(w => w && !nameWords.has(w.toLowerCase()))
        .join(' ');
      notes.splice(maxIdx, 1);
      reps = `${m[1]}% du max${qualifier ? ` ${qualifier}` : ''}`;
    } else {
      reps = `${m[1]}%`;
    }
  }
  // X name  (`X RMU`) → selon niveau
  else if ((m = line.match(/^X\s+(.+)$/i))) {
    reps = 'selon niveau';
    name = m[1];
  }
  else return null;

  // `3 Rounds de :`, `5 Rounds For Time`, `2 Rounds` : entête de format, pas un mouvement.
  if (/^(?:rounds?|tours?|rds?)\b/i.test(name) || /^s[ée]ries?\s*(?:de\s*)?:?$/i.test(name)) return null;
  // Bout de format : la ligne reste en notes telle qu'écrite, jamais un nom de mouvement (lot 16).
  if (isFormatScrap(name)) return null;

  // « … sur deux Row en relais libre » : le nom s'arrête au premier mot de liaison
  const tail = name.match(/^(.+?)\s+(sur|avec|en|puis|then|same time)\s+(.+)$/i);
  if (tail && tail[1].trim().split(/\s+/).length <= 4) {
    name = tail[1];
    notes.push(/^same time$/i.test(tail[2]) ? `simultané avec ${tail[3]}` : `${tail[2]} ${tail[3]}`);
  }
  // `Paliers HSW` : le mot reste en note de séance, le mouvement est résolu (lot 15).
  const palier = name.match(/^(pall?iers?)\s+(.+)$/i);
  if (palier) name = palier[2];
  // `8 ou 10 Burpees` : la 1re quantité sur la ligne, l'autre en note (règle « A ou B »).
  const orQty = name.match(/^(?:ou|or)\s+(\d+(?:[.,]\d+)?)\s+(.+)$/i);
  let qtyNote: string | null = null;
  if (orQty && !/^(?:reps?|s[ée]ries?|sets?|rounds?|tours?)\b/i.test(orQty[2])) { name = orQty[2]; qtyNote = `${reps} ${orQty[2]} : ou ${orQty[1]}`; }
  // `Strict HSPU 2" pause tête ras le sol*` : la consigne de pause/hold devient une note
  const pause = name.match(/^(.+?)\s+(\d+\s*["']?\s*(?:pause|hold|sec)\b.*)$/i);
  if (pause) { name = pause[1]; notes.push(pause[2].trim()); }
  // `J1` / `J2` en suffixe = note
  const jour = name.match(/^(.+?)\s+(J\d)$/);
  if (jour) { name = jour[1]; notes.unshift(jour[2]); }
  const qual = name.match(EXEC_QUALIFIER_RE);
  if (qual) { name = name.replace(EXEC_QUALIFIER_RE, ' ').trim(); notes.push(qual[1]); }

  const { charge_h, charge_f, ambiguous } = sexedCharge
    ? { charge_h: sexedCharge.charge_h, charge_f: sexedCharge.charge_f, ambiguous: false }
    : assignCharges(charge, opts.chargeOrder);
  const gear = splitImplements(name);
  if (gear) name = gear.name;
  const alt = splitAlternative(name);
  if (alt) name = alt.first;
  const { res, notes: nameNotes } = resolveLineName(name, opts.synonyms);
  // Qualificatifs du nom (`Paliers`, `Strict`, `Dual DB`) : note de séance « Mvt : … », comme T&G.
  const qualifiers = [palier?.[1], ...nameNotes].filter(Boolean);
  const qualNote = qualifiers.length ? `${res.name} : ${qualifiers.join(', ')}` : null;
  const parenNote = parenAlts.length ? `${res.name} : ${parenAlts.join(' · ')}` : null;
  const gearNote = gear ? `${res.name} : ${gear.note}` : null;
  const sessionNote = [qualNote, gearNote, qtyNote, parenNote, alt?.note, seq?.note(res.name)].filter(Boolean).join('\n');

  return {
    movement: {
      name: res.name,
      resolved: res.resolved,
      reps,
      charge_h,
      charge_f,
      reps_h,
      reps_f,
      note: notes.length ? Array.from(new Set(notes)).join(' · ') : null,
      ...(sessionNote ? { alt_note: sessionNote } : {}),
      ...(seq ? { seq_count: seq.count } : {}),
    },
    chargeAmbiguous: ambiguous,
    quantityAmbiguous,
  };
}
