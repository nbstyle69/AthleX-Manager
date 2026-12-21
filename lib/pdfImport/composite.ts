import { normalizeQuotes } from './text';

/**
 * Formats composés (lot 9 de nbstyle69/AthleX-Manager#521), décisions de Nab :
 * 1. fenêtre en plusieurs parties → une séance Personnalisé, time cap = fenêtre,
 *    la structure en notes, une ligne par partie, telle qu'écrite ;
 * 2. rounds impairs / pairs → une séance, `rounds` = N, la structure de chaque
 *    groupe en notes (« Rounds impairs : … »), sous-en-têtes compris ; `N à M Rounds de
 *    W' ON` : borne haute en `rounds`, l'en-tête tel qu'écrit en tête des notes (lot 18) ;
 * 3. intervalles `W" / R" OFF X N Rounds` + `INT k : <mouvement>` → Tabata W/R × N,
 *    note de rotation.
 * Toute autre forme rend `null` : le cœur garde son comportement actuel (décision 5).
 *
 * Seule la lecture de la structure vit ici ; les lignes de mouvement restent lues
 * par le cœur (`parseMovementLine`) et écrites par l'éditeur.
 */

export type Composite =
  | { kind: 'window'; windowSec: number; notes: { idx: number; text: string }[]; structural: Set<number> }
  | { kind: 'oddeven'; rounds: number; roundSec: number | null; range: { label: string; note: string } | null; groups: { label: string; idx: number[] }[]; structural: Set<number> }
  | { kind: 'intervals'; workSec: number; restSec: number; rounds: number; ints: { idx: number; k: number; text: string; rest: boolean }[]; structural: Set<number> };

const BULLET = /^\s*[-•·*]\s*/;
const clean = (l: string) => normalizeQuotes(l).replace(BULLET, '').trim();
const stripColon = (s: string) => s.replace(/\s*:\s*$/, '').trim();

const WINDOW_RE = /^dans\s+une\s+fen[êe]tre\s+de\s+(?:maximum\s+)?(\d{1,3})\s*(?:'|min)\s*:?\s*(.*)$/i;
const PART_RE = /^partie\s*(\d+)\s*:?\s*(.*)$/i;
/** En-tête de format d'une partie : `AMRAP 6'`, `5 Rounds de 1' ON / 20" OFF`, `EMOM 6'`, `For Time`. */
const PART_FORMAT_RE = /^(?:amrap\b|emom\b|e\d+mom\b|for\s*time\b|tabata\b|\d+\s*rounds?\b|\d+"\s*(?:on)?\s*\/)/i;
const REST_ONLY_RE = /^(\d+(?:'\d{2}|'|")?)\s*(?:de\s+)?(?:rest|repos)\s*$/i;
const DURATION_RE = /^\d+(?:\s*(?:à|-)\s*\d+)?\s*(?:'|min)\s+\p{L}[\p{L} '-]*$/iu;
const ODD_RE = /^rounds?\s+impair(?:e)?s?\s*:?\s*(.*)$/i;
const EVEN_RE = /^rounds?\s+pair(?:e)?s?\s*:?\s*(.*)$/i;
const ROUNDS_ON_RE = /^(\d+)(?:\s*(?:à|-)\s*(\d+))?\s*rounds?\s+de\s+(\d+)\s*(?:'|min)\s*(?:on)?\s*:?\s*$/i;
const INTERVAL_RE = /^(\d+)\s*"\s*(?:on)?\s*\/\s*(\d+)\s*"\s*(?:off)?\s*[x×]\s*(\d+)\s*(?:rounds?)?\s*:?\s*$/i;
const INT_RE = /^INT\s*(\d+)\s*:\s*(.+)$/i;

/** Une ligne de mouvement du PDF (puce ou nombre en tête), pas un en-tête. */
const isMovementish = (raw: string) => BULLET.test(normalizeQuotes(raw)) && !PART_FORMAT_RE.test(clean(raw));

function detectWindow(lines: string[]): Composite | null {
  const head = lines.findIndex(l => WINDOW_RE.test(clean(l)));
  if (head < 0) return null;
  const w = clean(lines[head]).match(WINDOW_RE)!;
  const structural = new Set<number>([head]);
  const notes: { idx: number; text: string }[] = [{ idx: head, text: `Dans une fenêtre de ${w[1]}'` }];
  let part = 0;
  let pendingEmpty: { idx: number; n: number; moves: string[] } | null = null;
  const flush = () => {
    if (!pendingEmpty) return;
    notes.push({ idx: pendingEmpty.idx, text: `Partie ${pendingEmpty.n} : ${pendingEmpty.moves.join(' · ')}`.trim() });
    pendingEmpty = null;
  };
  let parts = 0;
  lines.forEach((raw, idx) => {
    if (idx <= head) return;
    const l = clean(raw);
    const p = l.match(PART_RE);
    if (p) {
      flush();
      part = parseInt(p[1], 10);
      parts++;
      structural.add(idx);
      if (stripColon(p[2])) notes.push({ idx, text: `Partie ${part} : ${stripColon(p[2])}` });
      else pendingEmpty = { idx, n: part, moves: [] };
      return;
    }
    if (!BULLET.test(normalizeQuotes(raw)) && PART_FORMAT_RE.test(l)) {
      flush();
      part++;
      parts++;
      structural.add(idx);
      notes.push({ idx, text: `Partie ${part} : ${stripColon(l)}` });
      return;
    }
    const r = l.match(REST_ONLY_RE);
    if (r) { flush(); structural.add(idx); notes.push({ idx, text: `Repos ${r[1]}` }); return; }
    if (DURATION_RE.test(l)) { flush(); structural.add(idx); notes.push({ idx, text: l }); parts++; return; }
    if (pendingEmpty && isMovementish(raw)) pendingEmpty.moves.push(l);
  });
  flush();
  // Une fenêtre sans partie ni durée n'est pas un format composé : comportement actuel.
  return parts >= 2 ? { kind: 'window', windowSec: parseInt(w[1], 10) * 60, notes, structural } : null;
}

function detectOddEven(lines: string[]): Composite | null {
  const odd = lines.findIndex(l => ODD_RE.test(clean(l)));
  const even = lines.findIndex(l => EVEN_RE.test(clean(l)));
  if (odd < 0 || even < 0) return null;
  const structural = new Set<number>([odd, even]);
  let rounds: number | null = null;
  let roundSec: number | null = null;
  let range: { label: string; note: string } | null = null;
  lines.forEach((raw, idx) => {
    if (idx >= Math.min(odd, even)) return;
    const on = clean(raw).match(ROUNDS_ON_RE);
    if (on) {
      rounds = parseInt(on[2] ?? on[1], 10);
      roundSec = parseInt(on[3], 10) * 60;
      range = on[2] ? { label: `${on[1]} à ${on[2]}`, note: stripColon(clean(raw)) } : null;
      structural.add(idx);
      return;
    }
    const n = clean(raw).match(/^(\d+)\s*rounds?\b/i);
    if (n && rounds == null) rounds = parseInt(n[1], 10);
  });
  if (rounds == null) return null;
  const groups = [
    { label: 'Rounds impairs', start: odd, end: odd < even ? even : lines.length },
    { label: 'Rounds pairs', start: even, end: even < odd ? odd : lines.length },
  ].map(g => {
    const idx: number[] = [];
    for (let i = g.start + 1; i < g.end; i++) {
      const l = clean(lines[i]);
      // La consigne (`ATTENTION : …`) ferme le groupe : elle reste une note à part.
      if (/^attention\b/i.test(l)) break;
      if (l) idx.push(i);
    }
    return { label: g.label, idx };
  });
  // Les sous-en-têtes d'un groupe (`AMRAP 3'`, `AMRAP :`) vont dans sa ligne de notes, pas dans la description.
  for (const g of groups) for (const i of g.idx) if (!BULLET.test(normalizeQuotes(lines[i]))) structural.add(i);
  return { kind: 'oddeven', rounds, roundSec, range, groups: groups.sort((a, b) => (a.label === 'Rounds impairs' ? -1 : 1) - (b.label === 'Rounds impairs' ? -1 : 1)), structural };
}

function detectIntervals(lines: string[]): Composite | null {
  const head = lines.findIndex(l => INTERVAL_RE.test(clean(l)));
  if (head < 0) return null;
  const ints = lines.flatMap((raw, idx) => {
    const m = clean(raw).match(INT_RE);
    return m ? [{ idx, k: parseInt(m[1], 10), text: m[2].trim(), rest: /^(?:rest|repos)$/i.test(m[2].trim()) }] : [];
  });
  if (!ints.length) return null;
  const h = clean(lines[head]).match(INTERVAL_RE)!;
  return {
    kind: 'intervals', workSec: parseInt(h[1], 10), restSec: parseInt(h[2], 10), rounds: parseInt(h[3], 10),
    ints, structural: new Set([head, ...ints.filter(i => i.rest).map(i => i.idx)]),
  };
}

/** Format composé d'une séance, ou `null` (comportement actuel). */
export function detectComposite(lines: string[]): Composite | null {
  return detectWindow(lines) ?? detectOddEven(lines) ?? detectIntervals(lines);
}

/** Ligne de notes d'un groupe impairs / pairs : structure et mouvements tels qu'écrits. */
export function oddEvenNote(label: string, lines: string[]): string {
  return `${label} : ${lines.map(clean).map(stripColon).filter(Boolean).join(' · ')}`;
}

export function rotationNote(ints: { k: number; rest: boolean }[]): string[] {
  const max = Math.max(...ints.map(i => i.k));
  return [
    `Rotation : INT 1 à INT ${max}, un intervalle par mouvement`,
    ...ints.filter(i => i.rest).map(i => `INT ${i.k} : repos`),
  ];
}
