import type { WodType } from '@/lib/wodFields';

/**
 * Importateur PDF de programmation — types partagés entre le cœur générique
 * (`core.ts`, `formats.ts`, `movements.ts`, `strength.ts`) et les profils de
 * source (`profiles/*`). Le cœur ne sait rien d'un coach en particulier : il
 * reçoit des pages déjà découpées en jours puis en sections, et rend des
 * entrées prêtes à passer en preview puis dans `box_wods`.
 */

/** Une page du PDF, texte brut, `index` 1-based. */
export interface PdfPage { index: number; text: string }

/** Une page rattachée à un jour de la semaine (0 = lundi … 6 = dimanche). */
export interface DayPage { day: number; pageIndex: number; lines: string[] }

/** Une section = une entrée WOD candidate (un titre, ses lignes). */
export interface RawSection {
  title: string;
  lines: string[];
  day: number;
  pageIndex: number;
  /** Lignes marquées « niveau » par le profil (barème) ; vide si non marquées. */
  levelLines?: string[];
  /** Texte libre du jour avant la première section (citation, « OFF SAISON ») → notes de la 1re entrée. */
  preamble?: string[];
  /** Suggestion de block du profil quand le titre ne suffit pas (`generic`). */
  blockHint?: BlockName | null;
}

/** Valeurs réelles du select « Block » du formulaire (cf. `lib/wodFields.ts`). */
export type BlockName = 'skill-gym' | 'skill-haltero' | 'wod' | 'pre-wod' | 'post-wod';

export type ChargeOrder = 'FH' | 'HF' | 'unknown';

export interface LevelMarkers { open: string; pro: string; elite: string }

export interface SourceProfile {
  slug: string;
  label: string;
  defaultGroups: string[];
  /** Score 0–1 : « ce PDF vient-il de cette source ? » */
  detect: (pages: PdfPage[]) => number;
  splitDays: (pages: PdfPage[]) => DayPage[];
  splitSections: (day: DayPage) => RawSection[];
  /** Titre de section normalisé (majuscules, sans emoji) → block. */
  sectionToBlock: Record<string, BlockName>;
  chargeOrder: ChargeOrder;
  levelMarkers?: LevelMarkers;
  synonyms: Record<string, string>;
  typoFixes: Record<string, string>;
  artefacts: RegExp[];
  warmupMarkers: string[];
  /** Texte de la page 1 (intro / citation) : affiché en preview, non importé. */
  weekNotes?: (pages: PdfPage[]) => string | null;
}

export interface ParsedMovement {
  name: string;
  resolved: boolean;
  reps: string | null;
  charge_h: string | null;
  charge_f: string | null;
  reps_h?: string | null;
  reps_f?: string | null;
  note: string | null;
  level?: 'open' | 'pro' | 'elite' | null;
  /**
   * Note de séance : alternative du coach (lot 12 de #521, « Toes-to-Bar : ou Hanging Knee
   * Raises ») ou séquence avec pauses (lot 14, « Handstand Walk : en 3 × 4 m, 15" de pause »).
   */
  alt_note?: string;
  /** Séquence avec pauses (lot 14) : nombre de répétitions identiques. */
  seq_count?: number;
}

export interface ParsedStrength {
  exercise: string;
  resolved: boolean;
  sets: number | null;
  reps: number | null;
  /** %1RM ; sur un mouvement de gymnastique sans `reps`, % du max (« 3 × 15 % du max »). */
  percent: number | null;
  /**
   * Un % du 1RM par série (nbstyle69/athlex-app#746) : autant de valeurs que de `sets`,
   * deux au moins ; `percent` reste alors `null`.
   */
  loads?: number[];
  rpe: string | null;
  charge_note: string | null;
  tempo: string | null;
  rest: string | null;
  /** Complexe (lot 5 de #521) : `exercise` vaut « Complexe », `sets` × `reps` ceux du complexe entier. */
  complex?: ParsedComplex;
  /**
   * % du RM d'un AUTRE mouvement (`@75% (RM C&J)`, lot 6 de #521) : nom de la
   * référence (catalogue, sinon tel qu'écrit) ; `percent` reste alors `null`.
   */
  rm_ref?: string;
  /** Le % tel qu'écrit, fourchette comprise : `75`, `70-75`. */
  rm_pct?: string;
  /**
   * Charge relative à la série précédente, telle qu'écrite et mise en forme
   * (`−12 % de la charge précédente`, `+2,5/5 kg par série`, lot 11 de #521).
   * Jamais calculée : `percent` reste `null` sauf charge de départ écrite.
   */
  rel_load?: string;
  /** Alternative du coach (lot 12 de #521) : « Back Squat : ou Front Squat », en notes. */
  alt_note?: string;
}

export interface ParsedComplex {
  movements: { reps: number; name: string }[];
  /** Mouvement à 1RM nommé par la charge, dans le complexe ou non ; `percent` porte alors le %. Jamais choisi par le code. */
  refName: string | null;
  /** Un seul % et aucune référence écrite : `percent` se calcule sur le mouvement au 1RM le moins lourd. */
  lightest?: true;
  /** Charge en kg (`@60kg`). */
  loadKg: number | null;
  /** Charge telle qu'écrite quand elle n'est pas calculable : `70-75 %`, `70 % départ du rack`. */
  unrefLoad: string | null;
  /** La référence écrite nomme un mouvement hors du complexe. */
  refOutside: boolean;
  /** Charge libre de l'éditeur : `70 % du RM Presse Démo` (référence sans 1RM connu, ou fourchette). */
  loadNote?: string;
  /** Consigne d'exécution (`Barre lâchée (DROP) après le premier Hang Power Clean`). */
  note: string | null;
}

export type ImportWarning =
  | 'movement-unresolved'
  | 'timecap-unparsed'
  | 'level-scale-missing'
  | 'enum-fallback'
  | 'charge-order-ambiguous'
  | 'complex-reference-missing'
  | 'complex-definition-missing'
  | 'strength-unstructured'
  | 'generic-profile';

export interface ImportEntry {
  /** Identifiant local de preview (stable pendant l'édition). */
  key: string;
  date: string;
  order: number;
  block: BlockName | null;
  type: WodType | null;
  title: string;
  movements: ParsedMovement[];
  musculation: ParsedStrength[];
  /** `MM:SS` strict ou null. */
  timecap: string | null;
  rounds: number | null;
  emom_interval_minutes: number | null;
  tabata_work_seconds: number | null;
  tabata_rest_seconds: number | null;
  notes_coach: string;
  video_url: null;
  groups: string[];
  programs: string[];
  published: true;
  rank: boolean;
  source_profile: string;
  source_page: number;
  warnings: ImportWarning[];
  /** Lignes du PDF dont la séance est faite (contrôle de conservation du banc, lot 8 de #521). */
  source_lines?: string[];
}

export interface ImportResult {
  week_start: string;
  source_profile: string;
  detected_scores: Record<string, number>;
  week_notes: string | null;
  programs: string[];
  entries: ImportEntry[];
  /** Noms de mouvements non résolus rencontrés (dédupliqués), pour décision catalogue. */
  unresolved_movements: string[];
}
