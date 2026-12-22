import {
  COMPLEX_NAME, EMPTY_STRENGTH_ENTRY, LIGHTEST, StrengthComplex, StrengthEntry, StrengthLoadUnit, complexMovesForWrite,
  complexRef, parseStrengthLine, serializeStrength, splitStrengthLines,
} from '@/lib/strengthBlock';
import { gymPrLabel, movementMatchKey } from '@/lib/gymMovements';
import { WEIGHTLIFTING_PR_MOVEMENTS } from '@/lib/oneRepMax';
import { CardioEntry, parseCardioLine, serializeCardio, splitCardioLines } from '@/lib/cardioBlock';
import { MovementRow, movementRowsFromLines, serializeMovementRows } from '@/lib/wodMovementRows';
import { StrengthCandidate, freeTextWithout } from '@/lib/freeTextWod';

/**
 * Lignes Musculation et Cardio telles que le WodEditor les édite : structurées,
 * avec le texte d'origine (`raw`) tant que l'utilisateur ne les a pas touchées.
 * `parseStrengthLine` et `parseCardioLine` ne relisent pas tout (RPE, %1RM
 * approximatif, parenthèses, « ≈ »…) : une ligne intacte est réécrite telle
 * quelle, même quand une autre ligne de la séance change. Même principe que
 * les lignes du metcon (`lib/wodMovementRows.ts`).
 */
export type StrengthRow = StrengthEntry & {
  raw?: string;
  /** Texte du champ %1RM tel que tapé (« 55 / » en cours de frappe) : jamais réécrit. */
  pctText?: string;
  /** Liste de % mise de côté pendant que la ligne est en kg. */
  pctAside?: string;
};
export type CardioRow = CardioEntry & { raw?: string };

export function strengthRowsFromLines(lines: string[]): StrengthRow[] {
  return splitStrengthLines(lines).strength.flatMap(l => {
    const e = parseStrengthLine(l);
    return e ? [{ ...e, raw: l }] : [];
  });
}

export function cardioRowsFromLines(lines: string[]): CardioRow[] {
  return splitCardioLines(lines).cardio.flatMap(l => {
    const e = parseCardioLine(l);
    return e ? [{ ...e, raw: l }] : [];
  });
}

/** Ligne intacte : texte d'origine. Ligne modifiée : sérialisation, comme avant. */
export function serializeStrengthRow(row: StrengthRow): string {
  return row.raw !== undefined ? row.raw : serializeStrength(row);
}

export function serializeCardioRow(row: CardioRow): string {
  return row.raw !== undefined ? row.raw : serializeCardio(row);
}

/** Ne modifie que la ligne `index` ; elle perd son texte d'origine et sera réécrite depuis ses champs. */
export function updateStrengthRow(rows: StrengthRow[], index: number, patch: Partial<StrengthRow>): StrengthRow[] {
  return rows.map((e, i) => (i === index ? { ...e, ...patch, raw: undefined } : e));
}

export function updateCardioRow(rows: CardioRow[], index: number, patch: Partial<CardioEntry>): CardioRow[] {
  return rows.map((e, i) => (i === index ? { ...e, ...patch, raw: undefined } : e));
}

/** Unité choisie dans le sélecteur du bloc Musculation. */
export type StrengthUnitChoice = StrengthLoadUnit | 'pctOfMax';

export const STRENGTH_UNIT_LABEL: Record<StrengthUnitChoice, string> = {
  kg: 'kg', '%1RM': '%1RM', pctOfMax: '% du max',
};

/** % proposé au passage en « % du max » (zone « série type de WOD » de l'app). */
const DEFAULT_PCT_OF_MAX = 50;

export const PCT_OF_MAX_ONLY_GYM = '« % du max » ne s’applique qu’aux mouvements de gymnastique.';

export function strengthUnitChoice(row: StrengthEntry): StrengthUnitChoice {
  return row.pctOfMax != null ? 'pctOfMax' : row.unit;
}

/**
 * « % du max » n'est proposé que pour un des 11 mouvements de gymnastique ; il
 * reste affiché (en erreur) quand il est déjà choisi, jamais retiré en silence.
 */
export function strengthUnitChoices(row: StrengthEntry): StrengthUnitChoice[] {
  if (row.complex) return ['kg', '%1RM'];
  return gymPrLabel(row.name) || row.pctOfMax != null ? ['kg', '%1RM', 'pctOfMax'] : ['kg', '%1RM'];
}

export const COMPLEX_TWO_MOVES = 'Un complexe enchaîne au moins deux mouvements : nomme le deuxième.';

// ── Un % du 1RM par série (nbstyle69/athlex-app#746) ─────────────────────────

export const PCT_HELP = 'Un seul % pour toutes les séries, ou un % par série séparé par « / » (ex. 60 / 70 / 80).';
export const PCT_UNREADABLE = 'Écris des pourcentages séparés par « / » (ex. 60 / 70 / 80).';

/** Valeurs du champ ; `[]` s'il est vide, `null` s'il est illisible (texte, case vide, valeur nulle). */
export function parsePctText(text: string): number[] | null {
  if (!text.trim()) return [];
  // « 55, » en cours de frappe vaut déjà 55.
  const values = text.split('/').map(v => (/^\s*\d+(?:[.,]\d*)?\s*%?\s*$/.test(v) ? parseFloat(v.replace(',', '.')) : 0));
  return values.every(v => v > 0) ? values : null;
}

/** Contenu du champ %1RM : la saisie en cours, sinon la liste ou le % de la ligne. */
export function strengthPctText(row: StrengthRow): string {
  return row.pctText ?? row.loads?.join(' / ') ?? (row.load == null ? '' : String(row.load));
}

/** Saisie dans le champ %1RM : une valeur = `load` pour toutes les séries, plusieurs = `loads`. */
export function setStrengthPct(rows: StrengthRow[], index: number, text: string): StrengthRow[] {
  const values = parsePctText(text) ?? [];
  return updateStrengthRow(rows, index, {
    pctText: text,
    load: values.length === 1 ? values[0] : null,
    loads: values.length > 1 ? values : undefined,
  });
}

/** Erreur du champ %1RM ; une ligne intacte n'en a jamais (elle garde son texte d'origine). */
export function strengthPctError(row: StrengthRow): string | null {
  if (row.complex || row.raw !== undefined || strengthUnitChoice(row) !== '%1RM') return null;
  const values = parsePctText(strengthPctText(row));
  if (!values) return PCT_UNREADABLE;
  if (values.length < 2 || values.length === row.sets) return null;
  return `${values.length} pourcentages pour ${row.sets} série${row.sets > 1 ? 's' : ''} : mets un % par série, ou un seul pour toutes.`;
}

/** Erreur à afficher sous le sélecteur ; tant qu'elle existe, l'enregistrement est bloqué. */
export function strengthRowError(row: StrengthRow): string | null {
  // Un seul mouvement nommé : la ligne ne s'écrirait pas, le complexe serait perdu en silence.
  if (row.complex) return complexMovesForWrite(row.complex).length === 1 ? COMPLEX_TWO_MOVES : null;
  return row.pctOfMax != null && row.name.trim() !== '' && !gymPrLabel(row.name) ? PCT_OF_MAX_ONLY_GYM : strengthPctError(row);
}

// ── Complexe (#454) ─────────────────────────────────────────────────────────

/** Nouvelle carte « Complexe » : deux mouvements à nommer, 5 × 1, charge en kg. */
export function emptyComplexEntry(): StrengthEntry {
  return {
    ...EMPTY_STRENGTH_ENTRY, name: COMPLEX_NAME, sets: 5, reps: 1,
    complex: { movements: [{ reps: 1, name: '' }, { reps: 1, name: '' }], refName: null },
  };
}

/** « rep » au singulier, « reps » au-delà. */
export const repsWord = (n: number) => (n > 1 ? 'reps' : 'rep');

/** Mouvement de référence affiché et écrit ; `null` : « le moins lourd ». */
export function complexRefName(row: StrengthEntry): string | null {
  const c = row.complex;
  return c?.refName && !c.lightest ? complexRef(complexMovesForWrite(c), c.refName) : null;
}

/**
 * Menu de référence, après « Le moins lourd » : les mouvements du complexe sans
 * doublon, puis les records de l'onglet PR qui n'y sont pas. Une référence hors
 * de ces deux listes (« Tall Clean ») s'ajoute : le menu montre toujours le vrai choix.
 */
export function complexRefOptions(row: StrengthEntry): { moves: string[]; others: string[] } {
  const names = row.complex ? complexMovesForWrite(row.complex).map(m => m.name) : [];
  const moves = names.filter((n, k) => names.findIndex(x => x.toLowerCase() === n.toLowerCase()) === k);
  const keys = new Set(names.map(movementMatchKey));
  const others: string[] = WEIGHTLIFTING_PR_MOVEMENTS.filter(m => !keys.has(movementMatchKey(m)));
  const ref = complexRefName(row);
  return { moves, others: ref && !moves.includes(ref) && !others.includes(ref) ? [ref, ...others] : others };
}

/** Texte d'aide de la carte : sur quel 1RM se calcule la charge, selon la référence choisie. */
export function complexHelp(row: StrengthEntry): string {
  const base = 'Un complexe ne met jamais à jour un 1RM et ne compte pas de reps de badge.';
  if (row.unit !== '%1RM') return base;
  const ref = complexRefName(row);
  return `${base} Chez l’athlète, la charge est calculée sur ${ref ? `son 1RM ${ref}` : 'le plus petit de ses 1RM parmi les mouvements du complexe'}.`;
}

/**
 * Mouvements changés : la référence choisie reste si elle est encore dans le
 * complexe ou si c'est un mouvement à 1RM connu, sinon « le moins lourd ».
 * Jamais un autre mouvement choisi en silence.
 */
function withMovements(c: StrengthComplex, movements: StrengthComplex['movements']): StrengthComplex {
  const next = { ...c, movements };
  return c.refName && !complexRef(complexMovesForWrite(next), c.refName) ? { movements, refName: null, lightest: true } : next;
}

/** Modifie le mouvement `j` du complexe de la ligne `index`. */
export function updateComplexMove(rows: StrengthRow[], index: number, j: number, patch: Partial<{ reps: number; name: string }>): StrengthRow[] {
  const c = rows[index]?.complex;
  if (!c) return rows;
  return updateStrengthRow(rows, index, { complex: withMovements(c, c.movements.map((m, k) => (k === j ? { ...m, ...patch } : m))) });
}

export function addComplexMove(rows: StrengthRow[], index: number): StrengthRow[] {
  const c = rows[index]?.complex;
  if (!c) return rows;
  return updateStrengthRow(rows, index, { complex: { ...c, movements: [...c.movements, { reps: 1, name: '' }] } });
}

/** Retire le mouvement `j` ; un complexe garde toujours deux lignes de mouvement. */
export function removeComplexMove(rows: StrengthRow[], index: number, j: number): StrengthRow[] {
  const c = rows[index]?.complex;
  if (!c || c.movements.length <= 2) return rows;
  return updateStrengthRow(rows, index, { complex: withMovements(c, c.movements.filter((_, k) => k !== j)) });
}

/** Référence choisie dans le menu : `LIGHTEST` ou un nom de mouvement. */
export function setComplexRef(rows: StrengthRow[], index: number, ref: string): StrengthRow[] {
  const c = rows[index]?.complex;
  if (!c) return rows;
  return updateStrengthRow(rows, index, {
    complex: { movements: c.movements, ...(ref === LIGHTEST ? { refName: null, lightest: true as const } : { refName: ref }) },
  });
}

/**
 * Change l'unité de la ligne `index`. Vers « % du max » : les reps et la charge
 * sont gardées de côté (ignorées à l'écriture). Retour vers kg ou %1RM : les
 * reps d'avant, sinon 5 (ligne relue d'un « % du max », reps inconnues).
 * %1RM → kg avec autre chose qu'un seul % : la saisie est mise de côté et la
 * charge vidée (55 % ne devient pas 55 kg) ; elle revient avec %1RM.
 * Complexe passé en %1RM sans référence déjà choisie : « le moins lourd ».
 */
export function changeStrengthUnit(rows: StrengthRow[], index: number, choice: StrengthUnitChoice): StrengthRow[] {
  const row = rows[index];
  if (!row) return rows;
  if (choice === 'pctOfMax') {
    return updateStrengthRow(rows, index, { pctOfMax: row.pctOfMax ?? DEFAULT_PCT_OF_MAX });
  }
  const next = updateStrengthRow(rows, index, {
    unit: choice,
    pctOfMax: undefined,
    reps: row.reps > 0 ? row.reps : EMPTY_STRENGTH_ENTRY.reps,
    ...(choice === '%1RM' && row.complex && !row.complex.refName ? { complex: { ...row.complex, lightest: true as const } } : {}),
  });
  if (choice === '%1RM') {
    return row.pctAside === undefined ? next : updateStrengthRow(setStrengthPct(next, index, row.pctAside), index, { pctAside: undefined });
  }
  if (row.unit !== '%1RM' || row.complex) return next;
  const text = strengthPctText(row);
  return updateStrengthRow(next, index, parsePctText(text)?.length === 1
    ? { pctText: undefined }
    : { pctText: undefined, pctAside: text.trim() ? text : undefined, load: null, loads: undefined });
}

/** Lignes de la séance écrites dans `movements` : musculation, cardio, puis metcon (ordre inchangé). */
export function composeMovements(wod: MovementRow[], strength: StrengthRow[], cardio: CardioRow[]): string[] {
  return [
    ...strength.map(serializeStrengthRow).filter(Boolean),
    ...cardio.map(serializeCardioRow).filter(Boolean),
    ...serializeMovementRows(wod),
  ];
}

/**
 * `movements` de l'éditeur : en texte libre (#453), seulement les séries
 * (Musculation, Cardio) — le texte vit à part et s'enregistre après elles.
 */
export function editorMovements(free: boolean, wod: MovementRow[], strength: StrengthRow[], cardio: CardioRow[]): string[] {
  return composeMovements(free ? [] : wod, strength, cardio);
}

/** Mouvements → Texte libre (#453) : les lignes actuelles pré-remplissent le texte. */
export function freeTextFromRows(rows: MovementRow[]): string {
  return composeMovements(rows, [], []).join('\n');
}

/**
 * Texte libre → Mouvements : relu par la logique des lignes. Une ligne non
 * reconnue reste une ligne libre, gardée telle quelle : seules les lignes
 * vides disparaissent.
 */
export function rowsFromFreeText(text: string): MovementRow[] {
  return movementRowsFromLines(text.split('\n').map(l => l.trim()).filter(Boolean));
}

/** État rendu par « Annuler » : texte et cartes d'avant la première transformation (#454). */
export interface TransformUndo { freeText: string; rows: StrengthRow[]; count: number }

/**
 * « Transformer en bloc Musculation » : la ligne quitte le texte et devient la
 * dernière carte du bloc (écrite en tête à l'enregistrement). Les transformations
 * successives s'additionnent ; « Annuler » rend l'état d'avant la première.
 */
export function transformFreeTextLine(
  freeText: string, rows: StrengthRow[], undo: TransformUndo | null, c: StrengthCandidate,
): { freeText: string; rows: StrengthRow[]; undo: TransformUndo } {
  return {
    freeText: freeTextWithout(freeText, c.line),
    rows: [...rows, c.entry],
    undo: { freeText: undo?.freeText ?? freeText, rows: undo?.rows ?? rows, count: (undo?.count ?? 0) + 1 },
  };
}
