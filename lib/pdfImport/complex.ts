import { oneRepMaxMovement } from '@/lib/oneRepMax';
import { COMPLEX_NAME } from '@/lib/strengthBlock';
import { resolveMovementName } from './movements';
import { parseStrengthLine } from './strength';
import { normalizeQuotes } from './text';
import type { ParsedStrength } from './types';

/**
 * Complexes du PDF lus pour l'éditeur (lot 5 de nbstyle69/AthleX-Manager#521) :
 * une seule ligne `Complexe — 1 A + 1 B — S × R [@ N %1RM A]`, écrite ensuite
 * par `serializeStrength`. Référence d'un % (nbstyle69/athlex-app#752) : le
 * mouvement à 1RM que la charge nomme, dans le complexe ou non ; aucune référence
 * écrite et un seul % → « le moins lourd ». Référence sans 1RM connu → charge libre.
 * Fourchette nue ou texte non reconnu → la charge telle qu'écrite en notes, carte
 * signalée (`complex-reference-missing`).
 * Toute forme non reconnue rend `null` : l'appelant garde l'ancien chemin.
 */

export interface ComplexOptions {
  synonyms: Record<string, string>;
  typoFixes: Record<string, string>;
  /** Séries d'un complexe écrit sans `S×R` (rounds du format). */
  defaultSets: number | null;
  /**
   * Bloc de musculation (lot 16) : `COMPLEXE : 1 A + 1 B` lu en complexe, et une part sans reps
   * (`Clean + Split Jerk`) compte une rep si son nom est au catalogue.
   */
  strength?: boolean;
}

export type ComplexMoves = { reps: number; name: string }[];

/**
 * `1 Clean Pull + 1 Power Clean` → mouvements résolus ; `null` si une part n'a pas ses reps
 * (sauf `oneRepWhenMissing` : une rep, nom au catalogue exigé, lot 16). La marque `*` d'un
 * renvoi ne gêne pas la résolution (`normKey`).
 */
export function complexMoves(text: string, synonyms: Record<string, string>, oneRepWhenMissing = false): ComplexMoves | null {
  const parts = text.split(/\s*\+\s*/).map(p => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const out: ComplexMoves = [];
  for (const p of parts) {
    const m = p.match(/^(\d+)\s+(\p{L}.*)$/u);
    if (m && parseInt(m[1], 10) >= 1) {
      out.push({ reps: parseInt(m[1], 10), name: resolveMovementName(m[2].trim(), synonyms).name });
      continue;
    }
    const bare = oneRepWhenMissing && !/^\d/.test(p) ? resolveMovementName(p.trim(), synonyms) : null;
    if (!bare?.resolved) return null;
    out.push({ reps: 1, name: bare.name });
  }
  return out;
}

/**
 * `Complexe :` (ou `COMPLEXE`, `Complexe*`, `complex :`) seul sur sa ligne, suivi de lignes
 * `N A` / `+ N B` (lot 16) : rendu sur une ligne `Complexe = N A + N B`, lignes lues vidées.
 * Moins de deux parts : rien ne change.
 */
export function joinComplexHeaders(lines: string[]): string[] {
  const out = [...lines];
  for (let i = 0; i < out.length; i++) {
    const h = normalizeQuotes(out[i]).trim().match(/^[-•·]?\s*complexe?\s*(\**)\s*:?\s*$/i);
    if (!h) continue;
    const parts: string[] = [];
    let j = i + 1;
    for (; j < out.length; j++) {
      const p = normalizeQuotes(out[j]).trim().match(/^[-•·]?\s*\+?\s*(\d+\s+\p{L}.*)$/u);
      if (!p || /\+/.test(p[1])) break;
      parts.push(p[1].trim());
    }
    if (parts.length < 2) continue;
    out[i] = `Complexe${h[1]} = ${parts.join(' + ')}`;
    for (let k = i + 1; k < j; k++) out[k] = '';
    i = j - 1;
  }
  return out;
}

/** Tête (mouvements) et fin (charge, repos, tempo) d'une ligne de complexe. */
function cutTail(body: string): [string, string] {
  const cut = body.search(/\s*(?:@|\(|RPE\s*\d)/i);
  return cut >= 0 ? [body.slice(0, cut).trim(), body.slice(cut).trim()] : [body.trim(), ''];
}

const stripRm = (s: string) => s.replace(/^\((.*)\)$/, '$1').replace(/^(?:du\s+)?RM\s+/i, '').trim();

/**
 * Le complexe `movements`, `sets` × `reps`, avec la fin de ligne `tail`
 * (`@70%`, `@75% (RM Power Clean)`, `@60kg`, repos, tempo). `null` pour une
 * charge que l'éditeur ne sait pas écrire (RPE, charge libre).
 */
export function buildComplex(
  movements: ComplexMoves, sets: number, reps: number, tail: string, note: string | null, opts: ComplexOptions,
): ParsedStrength | null {
  // `@70% (1RM X)`, `@70% (du RM X)` se lisent comme `@70% (RM X)` ; une fourchette garde sa lecture.
  tail = tail.replace(/^(@\s*\d+(?:[.,]\d+)?\s*%\s*\(?\s*)(?:du\s+)?(?:1\s*)?RM\s+(?=\p{L}[^)]*\)?\s*(?:$|[\d(]))/iu, '$1RM ');
  const st = parseStrengthLine(`- ${sets}X${reps} ${COMPLEX_NAME} ${tail}`, { ...opts, defaultSets: null });
  if (!st || st.rpe) return null;
  let percent = st.percent;
  let pctText: string | null = percent != null ? `${percent} %` : null;
  let refRaw: string | null = null;
  let loadKg: number | null = null;
  /** La référence vient d'un « RM X » : elle nomme toujours un mouvement, même hors catalogue. */
  let refIsRm = false;
  const cn = st.charge_note?.trim() || null;
  if (st.rm_ref && st.rm_pct) {
    // `@70% (RM X)` (lot 6) : le parseur de force a lu la référence ; `X` déjà résolu.
    pctText = `${st.rm_pct} %`;
    refRaw = st.rm_ref;
    refIsRm = true;
    if (/^\d+(?:[.,]\d+)?$/.test(st.rm_pct)) percent = parseFloat(st.rm_pct.replace(',', '.'));
  } else if (percent != null) refRaw = cn;
  else if (cn) {
    const kg = cn.match(/^(\d+(?:[.,]\d+)?)\s*kg$/i);
    const pct = cn.match(/^(\d+(?:[.,]\d+)?(?:\s*-\s*\d+(?:[.,]\d+)?)?)\s*%\s*(.*)$/);
    if (kg) loadKg = parseFloat(kg[1].replace(',', '.'));
    else if (pct) {
      pctText = `${pct[1].replace(/\s+/g, '')} %`;
      refRaw = pct[2].trim() || null;
      if (/^\d+(?:[.,]\d+)?$/.test(pct[1])) percent = parseFloat(pct[1].replace(',', '.'));
    } else return null;
  }
  let refName: string | null = null;
  let refOutside = false;
  let loadNote: string | null = null;
  if (refRaw) {
    const res = resolveMovementName(stripRm(refRaw), opts.synonyms);
    const hit = movements.find(m => m.name.toLowerCase() === res.name.toLowerCase());
    const known = hit?.name ?? oneRepMaxMovement(res.name);
    if (known && percent != null && !/-/.test(pctText ?? '')) refName = known;
    // Référence sans 1RM connu, ou fourchette → charge libre, ni note ni badge.
    else if (!hit && (refIsRm || res.resolved)) loadNote = `${pctText} du RM ${res.resolved ? res.name : stripRm(refRaw)}`;
    else refOutside = !hit;
  }
  const lightest = percent != null && !refRaw && !st.rel_load;
  const unrefLoad = refName || lightest || loadNote || !pctText ? null : refRaw ? `${pctText} ${refRaw.replace(/^\((.*)\)$/, '$1')}` : pctText;
  return {
    exercise: COMPLEX_NAME,
    resolved: true,
    sets,
    reps,
    percent: refName || lightest ? percent : null,
    rpe: null,
    charge_note: null,
    tempo: st.tempo,
    rest: st.rest,
    complex: { movements, refName, ...(lightest ? { lightest } : {}), loadKg, unrefLoad, refOutside, note, ...(loadNote ? { loadNote } : {}) },
  };
}

/**
 * Complexe écrit en ligne : `[S×R] 1 A + 1 B [@…]`, ou `S×R A /DROP/ 1 A + 1 B`
 * (le premier mouvement lâché puis repris : écrit deux fois, DROP en note).
 */
export function parseInlineComplex(raw: string, opts: ComplexOptions): ParsedStrength | null {
  // `*` n'est pas une puce ici : c'est la marque d'un renvoi (`*1 A + 1 B`).
  let body = normalizeQuotes(raw).replace(/^\s*[-•·]\s*/, '').trim();
  const sr = body.match(/^(\d+)\s*[xX×]\s*(\d+)\s+(.+)$/);
  if (sr) body = sr[3];
  // `1 COMPLEXE : 1 A + 1 B`, `Complexe = 1 A + 1 B` en musculation (lot 16) : N complexes par série.
  const named = opts.strength ? body.match(/^(?:(\d+)\s+)?complexe?\s*\**\s*[:=]\s*(.+)$/i) : null;
  if (named) body = named[2];
  const sets = sr ? parseInt(sr[1], 10) : opts.defaultSets ?? 1;
  const reps = sr ? parseInt(sr[2], 10) : named?.[1] ? parseInt(named[1], 10) : 1;
  const [head, tail] = cutTail(body);
  const drop = head.match(/^(\p{L}[^/]*?)\s*\/\s*DROP\s*\/\s*(.+)$/iu);
  const first = drop ? resolveMovementName(drop[1].trim(), opts.synonyms).name : null;
  const rest = complexMoves(drop ? drop[2] : head, opts.synonyms, !!opts.strength);
  if (!rest) return null;
  const movements = first ? [{ reps: 1, name: first }, ...rest] : rest;
  const note = first
    ? `Barre lâchée (DROP) après le ${rest.some(m => m.name === first) ? 'premier ' : ''}${first}`
    : null;
  return buildComplex(movements, sets, reps, tail, note, opts);
}

/** `- 5X1 Complexe** @70%` : séries × reps, marque du renvoi (`''`, `*`, `**`), fin de ligne. */
export const COMPLEX_USE_RE = /^\s*[-•·]?\s*(\d+)\s*[xX×]\s*(\d+)\s+Complexe\s*(\**)\s*(.*)$/i;

export interface ComplexDefinition {
  /** Marque du renvoi : `''`, `*`, `**`. */
  mark: string;
  moves: ComplexMoves;
  /** Charge écrite dans la définition (`@75% (RM X)`), sinon vide. */
  tail: string;
  /** Lignes lues : une définition peut être coupée par le PDF. */
  idxs: number[];
  /** Définition recollée, telle qu'écrite. */
  text: string;
}

/** `next` finit-elle la définition `text`, coupée par le retour à la ligne du PDF ? */
function continues(text: string, next: string, synonyms: Record<string, string>): boolean {
  if (/@/.test(text)) return false;
  if (/^\+\s*\d+\s+\p{L}/u.test(next) || (/\+$/.test(text) && /^\d+\s+\p{L}/u.test(next))) return true;
  if (!/^\p{L}/u.test(next) || /^complexe\b|[:=]/i.test(next)) return false;
  if (/\+(?:\s*\d+)?$|\sno$/i.test(text)) return true;
  // `… + 1 Snatch` / `High Pull + 1 …` : le nom coupé doit être un mouvement du catalogue.
  const last = text.match(/(?:^|[+,=:*]\s*)\d+\s+([^+,]+)$/)?.[1].trim();
  if (!last) return false;
  const known = (name: string) => resolveMovementName(name, synonyms).resolved;
  const words = next.split(/[+@(]/)[0].trim().split(/\s+/);
  if (known(`${last} ${words.join(' ')}`)) return true;
  // Une fin de `last` et le début de `next` suffisent : `High Hang Power` / `Clean lent + 2 …`.
  const tails = last.split(/\s+/).map((_, k, w) => w.slice(k).join(' '));
  return (!known(last) || /\+\s*\d/.test(next))
    && tails.some(t => words.some((_, n) => known(`${t} ${words.slice(0, n + 1).join(' ')}`)));
}

/**
 * Définitions de complexe d'une séance, dans l'ordre : `Complexe = 1 A + 1 B` (marque `''`),
 * `*Complexe = …`, `Complexe* : …`, ou renvoi `*1 A + 1 B` / `** 1 A + 1 B`.
 */
export function complexDefinitions(lines: string[], synonyms: Record<string, string>, oneRepWhenMissing = false): ComplexDefinition[] {
  const defs: ComplexDefinition[] = [];
  const clean = lines.map(l => normalizeQuotes(l).trim());
  for (let i = 0; i < clean.length; i++) {
    const isDef = /^[-•·]?\s*(?:\**\s*Complexe\s*\**\s*[=:]|\*+\s*\d+\s+\p{L})/iu;
    if (!isDef.test(clean[i])) continue;
    let text = clean[i];
    const idxs = [i];
    for (let j = i + 1; j < clean.length && continues(text, clean[j], synonyms); j++) {
      text += ` ${clean[j]}`;
      idxs.push(j);
    }
    const m = text.match(/^[-•·]?\s*(\**)\s*(?:Complexe\s*(\**)\s*[=:]\s*)?(.+)$/i)!;
    const [head, tail] = cutTail(m[3]);
    const moves = tail && !tail.startsWith('@') ? null : complexMoves(
      // `1 A, 1 B + 1 C` : la virgule sépare aussi deux parts.
      head.includes('+') ? head.replace(/\s*,\s*(?=\d+\s+\p{L})/gu, ' + ') : head, synonyms, oneRepWhenMissing);
    if (moves) defs.push({ mark: m[1] || m[2] || '', moves, tail, idxs, text });
  }
  return defs;
}

/**
 * Définition d'un usage : celle de sa marque, jamais d'une autre. Marque définie plusieurs fois
 * dans la séance : la suivante si le coach définit après l'usage, sinon la précédente.
 */
export function definitionFor(defs: ComplexDefinition[], mark: string, idx: number, firstUse: number): ComplexDefinition | undefined {
  const own = defs.filter(d => d.mark === mark);
  if (own.length < 2) return own[0];
  return own[0].idxs[0] > firstUse
    ? own.find(d => d.idxs[0] > idx) ?? own[own.length - 1]
    : [...own].reverse().find(d => d.idxs[0] < idx);
}
