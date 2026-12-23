import type { SupabaseClient } from '@supabase/supabase-js';
import type { ImportEntry } from './types';
import { BoxWodInsert, entryToBoxWod } from './serialize';
import type { SharedWodColumns } from '@/lib/wodFields';
import { countOf } from '@/lib/plural';

/**
 * Import PDF vers un programme athlète : le cœur (`core.ts`) date chaque
 * séance à partir d'un lundi (`week_start` + jour détecté). Pour un programme,
 * ce lundi est un ancrage FICTIF : on le relit ensuite en semaine × jour
 * relatifs. Le PDF n'a pas à changer, ni le parseur — seule la destination
 * change : `scheduled_date = NULL`, `program_week`, `program_day`.
 */

/** Un lundi quelconque, hors de tout calendrier réel de box. */
export const ANCRE_IMPORT_PROGRAMME = '2001-01-01';

const MS_JOUR = 86_400_000;

function utc(iso: string): number {
  return new Date(`${iso}T00:00:00Z`).getTime();
}

export function dateFictive(week: number, day: number, ancre = ANCRE_IMPORT_PROGRAMME): string {
  const d = new Date(utc(ancre) + ((week - 1) * 7 + (day - 1)) * MS_JOUR);
  return d.toISOString().slice(0, 10);
}

/** Date fictive → case du programme. Semaine 1 = la semaine de l'ancrage. */
export function caseDepuisDate(iso: string, ancre = ANCRE_IMPORT_PROGRAMME): { week: number; day: number } {
  const jours = Math.round((utc(iso) - utc(ancre)) / MS_JOUR);
  const borne = Math.max(0, jours);
  return { week: Math.floor(borne / 7) + 1, day: (borne % 7) + 1 };
}

/**
 * Le cœur rend des dates à partir de l'ancrage (semaine 1) ; la preview veut
 * les voir à partir de la semaine affichée : on décale tout d'un bloc.
 */
export function recalerSurSemaine<T extends { date: string }>(entries: T[], semaineCible: number): T[] {
  const delta = Math.max(1, semaineCible) - 1;
  if (delta === 0) return entries;
  return entries.map(e => {
    const c = caseDepuisDate(e.date);
    return { ...e, date: dateFictive(c.week + delta, c.day) };
  });
}

/** Nombre de semaines distinctes couvertes par le document (pour le mapping en preview). */
export function semainesCouvertes(entries: { date: string }[]): number[] {
  return [...new Set(entries.map(e => caseDepuisDate(e.date).week))].sort((a, b) => a - b);
}

export type ProgramWodInsert = Omit<BoxWodInsert, 'scheduled_date'> & {
  scheduled_date: null;
  program_week: number;
  program_day: number;
};

/**
 * Même sérialisation que le Whiteboard (`entryToBoxWod` : description,
 * notes, source_pdf_url / source_page / source_profile), ancrage relatif.
 */
export function entryToProgramWod(
  entry: ImportEntry,
  ctx: { boxId: string; userId: string; sourcePdfUrl: string | null; sortOrder: number },
): ProgramWodInsert {
  const base = entryToBoxWod(entry, ctx);
  const c = caseDepuisDate(entry.date);
  return { ...base, scheduled_date: null, program_week: c.week, program_day: c.day };
}

export type OfferWodInsert = SharedWodColumns & {
  programming_id: string;
  week_number: number;
  day_of_week: number;
  sort_order: number;
};

/**
 * WOD d'une offre Marketplace (`box_programming_wods`, athlex-app#585) : même
 * sérialisation, sans les colonnes que cette table n'a pas (box, date, source,
 * `wod_json`). Le Whiteboard abonné relit les blocs dans le texte.
 */
export function entryToOfferWod(entry: ImportEntry, ctx: { programmingId: string; sortOrder: number }): OfferWodInsert {
  const b = entryToBoxWod(entry, { boxId: '', userId: '', sourcePdfUrl: null, sortOrder: ctx.sortOrder });
  const c = caseDepuisDate(entry.date);
  return {
    programming_id: ctx.programmingId,
    week_number: c.week,
    day_of_week: c.day,
    title: b.title,
    description: b.description,
    wod_type: b.wod_type,
    block_name: b.block_name,
    time_cap_seconds: b.time_cap_seconds,
    rounds: b.rounds,
    notes: b.notes,
    video_url: b.video_url,
    leaderboard_enabled: b.leaderboard_enabled,
    emom_interval_minutes: b.emom_interval_minutes,
    tabata_work_seconds: b.tabata_work_seconds,
    tabata_rest_seconds: b.tabata_rest_seconds,
    score_type: b.score_type,
    text_mode: b.text_mode,
    sort_order: b.sort_order,
  };
}

/** Rangs d'un lot rangé APRÈS les WOD déjà présents, jour par jour de chaque semaine. */
export function rangsApresExistants(
  entries: ImportEntry[],
  existants: { week_number: number; day_of_week: number; sort_order: number }[],
): number[] {
  const suivant: Record<string, number> = {};
  for (const w of existants) {
    const k = dateFictive(w.week_number, w.day_of_week);
    suivant[k] = Math.max(suivant[k] ?? 0, w.sort_order + 1);
  }
  return rangsParCase(entries).map((r, i) => (suivant[entries[i].date] ?? 0) + r);
}

/** Message de blocage quand des cartes visent une semaine au-delà de l'offre ; `null` si tout tient. */
export function messageAuDelaOffre(entries: { date: string }[], weeksCount: number): string | null {
  const auDela = entries.filter(e => caseDepuisDate(e.date).week > weeksCount);
  if (auDela.length === 0) return null;
  const sem = semainesCouvertes(auDela);
  const un = auDela.length === 1;
  return `L’offre dure ${countOf(weeksCount, 'semaine', 'semaines')} : ${auDela.length} WOD ${un ? 'vise' : 'visent'} `
    + `${sem.length > 1 ? 'les semaines' : 'la semaine'} ${sem.join(', ')}. `
    + `${un ? 'Change sa semaine, décoche-le' : 'Change leur semaine, décoche-les'}, ou allonge l’offre avant d’importer.`;
}

/**
 * Écrit le lot dans l'offre, en UNE requête : tout ou rien. Durée et rangs sont
 * relus en base au moment d'écrire (l'offre a pu changer depuis l'ouverture de
 * la fenêtre). Le droit d'écrire est celui de la base (`manages_box`).
 */
export async function importerDansOffre(
  supabase: Pick<SupabaseClient, 'from'>, offerId: string, entries: ImportEntry[],
): Promise<{ ok: number } | { refus: string }> {
  const [duree, presents] = await Promise.all([
    supabase.from('box_programming').select('weeks_count').eq('id', offerId).single(),
    supabase.from('box_programming_wods').select('week_number, day_of_week, sort_order').eq('programming_id', offerId)
      .in('week_number', semainesCouvertes(entries)),
  ]);
  const erreurLecture = duree.error ?? presents.error;
  if (erreurLecture) return { refus: erreurLecture.message };
  const auDela = messageAuDelaOffre(entries, duree.data!.weeks_count);
  if (auDela) return { refus: auDela };
  const rangs = rangsApresExistants(entries, presents.data ?? []);
  const { data, error } = await supabase.from('box_programming_wods')
    .insert(entries.map((e, i) => entryToOfferWod(e, { programmingId: offerId, sortOrder: rangs[i] }))).select('id');
  return error ? { refus: error.message } : { ok: (data ?? []).length };
}

/** Rangs par case pour un lot d'entrées retenues (ordre de preview). */
export function rangsParCase(entries: ImportEntry[]): number[] {
  const parCase: Record<string, number> = {};
  return entries.map(e => {
    const n = parCase[e.date] ?? 0;
    parCase[e.date] = n + 1;
    return n;
  });
}
