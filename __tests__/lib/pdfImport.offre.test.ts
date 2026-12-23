import fs from 'fs';
import path from 'path';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ANCRE_IMPORT_PROGRAMME, dateFictive, entryToOfferWod, importerDansOffre, messageAuDelaOffre, rangsApresExistants, recalerSurSemaine,
} from '@/lib/pdfImport/programme';
import { entryToBoxWod } from '@/lib/pdfImport/serialize';
import { parseDocument } from '@/lib/pdfImport/core';
import { generic } from '@/lib/pdfImport/profiles/generic';
import { kplusPerf } from '@/lib/pdfImport/profiles/kplus-perf';
import { parseStrengthLine, serializeStrength } from '@/lib/strengthBlock';
import type { ImportEntry } from '@/lib/pdfImport/types';

/** nbstyle69/athlex-app#585 — import PDF dans une offre Marketplace. Textes inventés (« Box Démo »). */

const DOC = [
  { index: 1, text: 'K+ PERF\nBOX DÉMO' },
  { index: 2, text: 'LUNDI | S1\n🎯 HALTERO\n- 4X1 1 Power Clean + 1 Push Jerk @70% (RM C&J)' },
  { index: 3, text: 'MARDI | S1\n🎯 HALTERO\n- 1X2 Push Press @35% / 55% / 65%' },
  { index: 4, text: "JEUDI | S1\n🎯 METCON\nFOR TIME (TC 12')\n- 21 Thruster 35/50kg" },
];
const lire = () => parseDocument(DOC, kplusPerf, ANCRE_IMPORT_PROGRAMME, {}).entries;
const base = lire()[0];
const carte = (week: number, day: number, p: Partial<ImportEntry> = {}): ImportEntry => ({ ...base, key: `${week}-${day}-${Math.random()}`, date: dateFictive(week, day), ...p });

/** Faux client : durée et WOD présents donnés, écritures enregistrées. */
function faux({ weeks = 6, presents = [] as object[], lecture = null as string | null, ecriture = null as string | null } = {}) {
  const inserts: Record<string, unknown>[][] = [];
  const appels: string[] = [];
  const from = (t: string) => ({
    select: () => ({
      eq: (col: string, id: string) => {
        appels.push(`${t}.${col}=${id}`);
        return {
          single: async () => ({ data: { weeks_count: weeks }, error: null }),
          in: async () => ({ data: lecture ? null : presents, error: lecture ? { message: lecture } : null }),
        };
      },
    }),
    insert: (rows: Record<string, unknown>[]) => {
      inserts.push(rows);
      return { select: async () => (ecriture ? { data: null, error: { message: ecriture } } : { data: rows.map((_, i) => ({ id: i })), error: null }) };
    },
  });
  return { client: { from } as unknown as Pick<SupabaseClient, 'from'>, inserts, appels };
}

describe('entryToOfferWod', () => {
  it('écrit exactement les colonnes de la table, sans wod_json ni source_pdf_url', () => {
    const row = entryToOfferWod(carte(3, 4), { programmingId: 'o', sortOrder: 7 });
    expect(Object.keys(row).sort()).toEqual([
      'block_name', 'day_of_week', 'description', 'emom_interval_minutes', 'leaderboard_enabled', 'notes', 'programming_id', 'rounds',
      'score_type', 'sort_order', 'tabata_rest_seconds', 'tabata_work_seconds', 'text_mode', 'time_cap_seconds', 'title', 'video_url',
      'week_number', 'wod_type',
    ]);
    expect(row).toMatchObject({ programming_id: 'o', week_number: 3, day_of_week: 4, sort_order: 7 });
  });

  it('mêmes valeurs que l’import du Whiteboard, carte par carte', () => {
    const cas = [
      ...lire(),
      carte(1, 1, { type: 'emom', emom_interval_minutes: 2, rounds: 10 }),
      carte(1, 1, { type: 'tabata', tabata_work_seconds: 30, tabata_rest_seconds: 15, rank: true }),
      carte(1, 1, { type: null, notes_coach: 'Note du coach', rank: false }),
    ];
    for (const e of cas) {
      const wb = entryToBoxWod(e, { boxId: 'b', userId: 'u', sourcePdfUrl: null, sortOrder: 0 }) as unknown as Record<string, unknown>;
      const { programming_id: _p, week_number: _w, day_of_week: _d, ...reste } = entryToOfferWod(e, { programmingId: 'o', sortOrder: 0 });
      for (const [k, v] of Object.entries(reste)) expect([k, v]).toEqual([k, wb[k]]);
    }
  });

  it('complexe en % et % par série : relus par l’éditeur, type de score posé', () => {
    const rows = lire().map(e => entryToOfferWod(e, { programmingId: 'o', sortOrder: 0 }));
    expect(rows.map(r => [r.day_of_week, r.score_type, r.text_mode])).toEqual([[1, 'weight', 'lines'], [2, 'weight', 'lines'], [4, 'time', 'lines']]);
    expect(rows[0].description).toBe('Complexe — 1 Power Clean + 1 Push Jerk — 4 × 1 @ 70 %1RM Clean & Jerk');
    for (const r of rows.slice(0, 2)) expect(serializeStrength(parseStrengthLine(r.description!)!)).toBe(r.description);
    expect(rows[2].time_cap_seconds).toBe(720);
  });
});

describe('semaines : décalage et durée de l’offre', () => {
  it('trois semaines posées à partir de la semaine cible', () => {
    const doc = [carte(1, 1), carte(2, 3), carte(3, 7)];
    expect(recalerSurSemaine(doc, 4).map(e => entryToOfferWod(e, { programmingId: 'o', sortOrder: 0 })).map(r => [r.week_number, r.day_of_week]))
      .toEqual([[4, 1], [5, 3], [6, 7]]);
    expect(messageAuDelaOffre(recalerSurSemaine(doc, 4), 6)).toBeNull();
    expect(messageAuDelaOffre(recalerSurSemaine(doc, 5), 6)).not.toBeNull();
  });
  it('message : singulier, pluriel, plusieurs semaines, offre d’une semaine', () => {
    expect(messageAuDelaOffre([carte(6, 1), carte(7, 1)], 6))
      .toBe('L’offre dure 6 semaines : 1 WOD vise la semaine 7. Change sa semaine, décoche-le, ou allonge l’offre avant d’importer.');
    expect(messageAuDelaOffre([carte(7, 1), carte(7, 2)], 6))
      .toBe('L’offre dure 6 semaines : 2 WOD visent la semaine 7. Change leur semaine, décoche-les, ou allonge l’offre avant d’importer.');
    expect(messageAuDelaOffre([carte(3, 1), carte(2, 2)], 1))
      .toBe('L’offre dure 1 semaine : 2 WOD visent les semaines 2, 3. Change leur semaine, décoche-les, ou allonge l’offre avant d’importer.');
  });
});

describe('rangs : après les WOD déjà présents', () => {
  it('après le plus grand rang du même jour de la même semaine, à partir de 0 sur un jour vide', () => {
    const presents = [
      { week_number: 1, day_of_week: 1, sort_order: 9 }, { week_number: 1, day_of_week: 1, sort_order: 2 },
      { week_number: 2, day_of_week: 1, sort_order: 40 },
    ];
    expect(rangsApresExistants([carte(1, 1), carte(1, 1), carte(1, 2), carte(2, 1)], presents)).toEqual([10, 11, 0, 41]);
  });
});

describe('importerDansOffre', () => {
  it('une seule requête, rangs lus en base, dans la bonne offre', async () => {
    const f = faux({ presents: [{ week_number: 1, day_of_week: 1, sort_order: 4 }] });
    await expect(importerDansOffre(f.client, 'offre-1', [carte(1, 1), carte(2, 1)])).resolves.toEqual({ ok: 2 });
    expect(f.inserts).toHaveLength(1);
    expect(f.inserts[0].map(r => [r.programming_id, r.sort_order])).toEqual([['offre-1', 5], ['offre-1', 0]]);
    expect(f.appels).toEqual(['box_programming.id=offre-1', 'box_programming_wods.programming_id=offre-1']);
  });
  it('carte au-delà de la durée EN BASE : rien n’est écrit', async () => {
    const f = faux({ weeks: 2 });
    const r = await importerDansOffre(f.client, 'o', [carte(1, 1), carte(3, 1)]);
    expect(r).toMatchObject({ refus: expect.stringContaining('L’offre dure 2 semaines : 1 WOD vise la semaine 3.') });
    expect(f.inserts).toHaveLength(0);
  });
  it('lecture en erreur : rien n’est écrit ; écriture refusée : message de la base', async () => {
    const l = faux({ lecture: 'panne' });
    await expect(importerDansOffre(l.client, 'o', [carte(1, 1)])).resolves.toEqual({ refus: 'panne' });
    expect(l.inserts).toHaveLength(0);
    const e = faux({ ecriture: 'new row violates row-level security policy' });
    await expect(importerDansOffre(e.client, 'o', [carte(1, 1), carte(1, 2)])).resolves.toEqual({ refus: 'new row violates row-level security policy' });
    expect(e.inserts).toHaveLength(1);
  });
});

describe('PDF non reconnu', () => {
  const pages = [{ index: 1, text: 'Box Démo' }, { index: 2, text: 'Séance libre\n- 10 Burpees\n- 20 Air Squats' }];
  it('sans IA : repli par page, posé dans l’offre', () => {
    const [e] = parseDocument(pages, generic, ANCRE_IMPORT_PROGRAMME, {}).entries;
    expect(entryToOfferWod(e, { programmingId: 'o', sortOrder: 0 })).toMatchObject({ week_number: 1, day_of_week: 1, text_mode: 'lines' });
  });
  it('avec IA : jours et sections du découpage reçu', () => {
    const jours = [{ day: 4, pageIndex: 2, lines: ['## METCON ||wod', '- 10 Burpees', '- 20 Air Squats'] }];
    const [e] = parseDocument(pages, generic, ANCRE_IMPORT_PROGRAMME, {}, jours).entries;
    expect(entryToOfferWod(e, { programmingId: 'o', sortOrder: 0 })).toMatchObject({ day_of_week: 5, block_name: 'wod' });
  });
});

describe('écrans', () => {
  const src = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');
  const modale = src('components/wods/PdfImportModal.tsx');
  const fenetre = src('components/wods/ProgWodImportModal.tsx');

  it('le Manager n’appelle plus parse-wod-pdf', () => {
    const dossiers = ['components', 'app', 'lib'];
    const fichiers = dossiers.flatMap(d => (fs.readdirSync(path.join(process.cwd(), d), { recursive: true }) as string[]).map(f => path.join(d, f)))
      .filter(f => /\.tsx?$/.test(f));
    expect(fichiers.length).toBeGreaterThan(200);
    expect(fichiers.filter(f => src(f).includes("'parse-wod-pdf'"))).toEqual([]);
  });
  it('l’offre est la seule destination, bornée par sa durée enregistrée', () => {
    expect(fenetre).toContain("target={{ kind: 'offer', offer: { id: programmingId, title: programmingTitle }, defaultWeek, weeksCount: savedWeeksCount }}");
    expect(src('components/marketplace/MarketplaceWorkspace.tsx')).toMatch(/savedWeeksCount=\{savedWeeks\}/);
    expect(src('components/marketplace/MarketplaceWorkspace.tsx')).toMatch(/boxId=\{offer\?\.publisher_box_id \?\? publisherBoxId\}/);
  });
  it('bouton grisé par le même contrôle que l’écriture ; double clic verrouillé', () => {
    expect(modale).toMatch(/const blocageOffre = target\.kind === 'offer' \? messageAuDelaOffre\(selected, target\.weeksCount\) : null/);
    expect(modale).toMatch(/disabled=\{[^}]*\|\| blocageOffre !== null\}/);
    expect(modale).toMatch(/if \(enCours\.current\) return;\s+enCours\.current = true;/);
  });
  it('« avant d’importer » dans une offre, « avant d’insérer » ailleurs', () => {
    expect(modale).toContain(`const avantEcriture = isOffer ? "d'importer" : "d'insérer";`);
    expect(modale).toContain('vérifie chaque carte avant {avantEcriture}.');
    expect(modale).toContain("{isOffer ? 'Importer' : 'Insérer'}");
  });
  it('en-tête de carte : replié en mobile, une ligne sur ordinateur, pour toutes les destinations', () => {
    expect(modale).toMatch(/flex flex-wrap sm:flex-nowrap[^"]*" data-testid="entete-carte"/);
    expect(modale).toContain('order-2 basis-full sm:order-none sm:flex-1 font-bold');
    expect(modale).toContain("{isOffer ? 'de l’offre' : 'du programme'}{' '}");
  });
  it('phrase sur le droit de vendre ; tutoiement', () => {
    expect(fenetre).toContain('Importe seulement une programmation que tu as le droit de vendre.');
    expect(fenetre + modale).not.toMatch(/vérifiez|choisissez|ajoutez/i);
  });
  it('champs lisibles : jamais le fond des voiles ni deux fonds sur un champ', () => {
    for (const s of [modale, fenetre]) expect(s).not.toMatch(/INPUT\w* = [^;]*bg-ax-overlay/);
    expect(modale).not.toMatch(/\$\{INPUT\}[^`]*ORANGE/);
  });
});
