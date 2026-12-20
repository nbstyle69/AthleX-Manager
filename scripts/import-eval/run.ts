// Banc de l'import PDF (#521) : rapport et référence du cliquet.
//   npm run import-eval                                  → reports/import-eval/<date>.md et .json
//   npm run import-eval:update                           → réécrit __tests__/importEval/baseline.json
//     (une baisse sur une séance existante n'est acceptée que si une exception nommée
//      de la référence la couvre ; un cas ajouté n'est jamais une baisse — lot 13)
//   (interne) --local <pages.json> <lundi>               → vrai PDF, appelé par local.mjs
//   (interne) --dossier <dir> <lundi> <pdf> <doublons> <illisibles> → dossier de vrais PDF, appelé par local-dossier.mjs
// Aucun réseau, aucune base, aucune clé.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { BASELINE_PATH, loadBaseline, loadCases, parisToday } from '@/lib/importEval/cases';
import { baselineOf, coveringException, indicators, lostKind, rawRegressions, regressions, runImport, scoreCase, scoreWithoutExpected } from '@/lib/importEval/score';
import { renderLocalReport, renderReport } from '@/lib/importEval/report';

const date = parisToday();

function copyToCaptures(dir: string, base: string) {
  const captures = path.join(os.homedir(), 'Desktop', 'athlex-captures');
  if (!fs.existsSync(captures)) return;
  const dest = path.join(captures, 'import-eval');
  fs.mkdirSync(dest, { recursive: true });
  for (const ext of ['md', 'json']) fs.copyFileSync(path.join(dir, `${base}.${ext}`), path.join(dest, `${base}.${ext}`));
  console.log(`Copie : ${dest}`);
}

function local(pagesFile: string, monday: string) {
  const run = runImport(JSON.parse(fs.readFileSync(pagesFile, 'utf8')), monday);
  const sessions = scoreWithoutExpected('pdf', run);
  const ind = indicators([{ id: 'pdf', piege: null, profileOk: true, sessions, missing: [] }]);
  const dir = path.join(process.cwd(), '.import-eval-local');
  const base = `${date}-pdf-reel`;
  fs.writeFileSync(path.join(dir, `${base}.md`), renderLocalReport(date, run.profile, monday, sessions, ind));
  fs.writeFileSync(path.join(dir, `${base}.json`), JSON.stringify({
    date, profil: run.profile, semaine: monday, seances: sessions.length,
    indicateurs: {
      lignes: ind.lignes, pct_canoniques: ind.pct_canoniques, pct_structurees: ind.pct_structurees, pct_brutes: ind.pct_brutes,
      lignes_notes: ind.lignes_notes, pct_score_type: ind.pct_score_type, pct_text_mode: ind.pct_text_mode,
      lignes_texte_perdu: ind.lignes_texte_perdu,
    },
    // Sans texte : page, sorte et classe de chaque ligne.
    detail: sessions.map(s => ({
      seance: s.id, page: s.page, notes: s.notesLines, score_type: s.columns.score_type, text_mode: s.columns.text_mode,
      // Texte perdu : numéro de ligne et sorte des éléments, jamais le texte.
      texte_perdu: s.lost.map(l => ({ ligne: l.line, elements: l.missing.map(lostKind) })),
      ordre_editeur: s.orderOk, lignes: s.lines.map(l => ({ sorte: l.kind, classe: l.verdict, hors_catalogue: l.horsCatalogue })),
    })),
  }, null, 2) + '\n');
  console.log(`Rapport : .import-eval-local/${base}.md`);
  copyToCaptures(dir, base);
}

/** Agrégats d'un dossier de vrais PDF (lot 16) : jamais le texte, sauf les noms non résolus, qui restent sur le poste. */
function dossier(dir: string, monday: string, total: number, doublons: number, illisibles: number) {
  const runs = fs.readdirSync(dir).filter(f => f.endsWith('.pages.json')).sort()
    .map(f => runImport(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')), monday));
  const kept = runs.filter(r => r.profile !== 'generic');
  const sessions = kept.flatMap((r, i) => scoreWithoutExpected(`pdf-${i + 1}`, r));
  const ind = indicators([{ id: 'dossier', piege: null, profileOk: true, sessions, missing: [] }]);
  const names = new Map<string, { occurrences: number; fichiers: Set<number> }>();
  kept.forEach((r, i) => {
    for (const e of r.entries) {
      for (const n of [...e.movements.filter(m => !m.resolved).map(m => m.name), ...e.musculation.filter(m => !m.resolved).map(m => m.exercise)]) {
        const k = n.trim();
        if (!k) continue;
        const v = names.get(k) ?? { occurrences: 0, fichiers: new Set<number>() };
        v.occurrences++;
        v.fichiers.add(i);
        names.set(k, v);
      }
    }
  });
  const nonResolus = [...names].map(([nom, v]) => ({ nom, occurrences: v.occurrences, fichiers: v.fichiers.size }))
    .sort((a, b) => b.occurrences - a.occurrences || a.nom.localeCompare(b.nom));
  const res = {
    date, semaine: monday, pdf: total, doublons, illisibles, uniques: runs.length,
    generic_exclus: runs.length - kept.length, mesures: kept.length, seances: sessions.length,
    indicateurs: {
      lignes: ind.lignes, pct_canoniques: ind.pct_canoniques, pct_structurees: ind.pct_structurees, pct_brutes: ind.pct_brutes,
      lignes_notes: ind.lignes_notes, lignes_texte_perdu: ind.lignes_texte_perdu,
    },
    noms_non_resolus: { distincts: nonResolus.length, occurrences: nonResolus.reduce((n, x) => n + x.occurrences, 0), liste: nonResolus },
  };
  const out = path.join(process.cwd(), '.import-eval-local');
  const base = `${date}-dossier`;
  fs.writeFileSync(path.join(out, `${base}.json`), JSON.stringify(res, null, 2) + '\n');
  fs.writeFileSync(path.join(out, `${base}.md`), [
    `# Import PDF — dossier local (${date})`, '',
    `${total} PDF, ${doublons} doublons exacts, ${illisibles} illisibles ; ${runs.length} uniques dont ${res.generic_exclus} au profil generic (exclus) ; ${kept.length} mesurés, ${sessions.length} séances.`, '',
    '| Indicateur | Valeur |', '|---|---|',
    `| Lignes | ${ind.lignes} |`, `| Lignes canoniques | ${ind.pct_canoniques} % |`, `| Lignes structurées | ${ind.pct_structurees} % |`,
    `| Lignes brutes | ${ind.pct_brutes} % |`, `| Lignes rangées dans les notes | ${ind.lignes_notes} |`, `| Lignes avec texte perdu | ${ind.lignes_texte_perdu} |`,
    `| Noms non résolus (distincts / occurrences) | ${nonResolus.length} / ${res.noms_non_resolus.occurrences} |`, '',
    '## Noms non résolus (poste local seulement)', '', '| Nom | Occurrences | Fichiers |', '|---|---|---|',
    ...nonResolus.map(x => `| ${x.nom.replace(/\|/g, '\\|')} | ${x.occurrences} | ${x.fichiers} |`), '',
  ].join('\n'));
  console.log(`Rapport : .import-eval-local/${base}.md (${kept.length} PDF mesurés, ${res.generic_exclus} generic exclus)`);
  copyToCaptures(out, base);
}

function bench() {
  const update = process.argv.includes('--update');
  if (process.argv.includes('--accepter-baisse')) {
    console.error('--accepter-baisse n\'existe plus (lot 13) : nomme l\'exception dans la référence (séance, indicateur, raison).');
    process.exit(1);
  }
  const scores = loadCases().map(scoreCase);
  const base = loadBaseline();
  const keep = { exceptions: base?.exceptions ?? [], retraits: base?.retraits ?? [] };
  const now = baselineOf(scores, keep);
  const regress = base ? regressions(base, now) : [];

  if (update) {
    if (regress.length) {
      console.error(`Baisse refusée : ajoute une exception nommée dans la référence (séance, indicateur, raison), ou corrige :\n- ${regress.join('\n- ')}`);
      process.exit(1);
    }
    // Chaque exception utilisée ne couvre plus que la valeur acceptée aujourd'hui.
    if (base) {
      for (const r of rawRegressions(base, now)) {
        const e = coveringException(base, r);
        if (e && e.valeur === undefined) e.valeur = r.valeur;
      }
    }
    fs.writeFileSync(BASELINE_PATH, JSON.stringify(now, null, 2) + '\n');
    console.log(`Référence réécrite : ${path.relative(process.cwd(), BASELINE_PATH)}`);
  }

  const dir = path.join(process.cwd(), 'reports', 'import-eval');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${date}.md`), renderReport('Import PDF — banc de mesure', date, scores, indicators(scores), regress));
  fs.writeFileSync(path.join(dir, `${date}.json`), JSON.stringify({ date, ...now, cas: scores }, null, 2) + '\n');
  console.log(`Rapport : reports/import-eval/${date}.md`);
  copyToCaptures(dir, date);
  if (regress.length) console.log(`Baisses par rapport à la référence :\n- ${regress.join('\n- ')}`);
}

const i = process.argv.indexOf('--local');
const d = process.argv.indexOf('--dossier');
if (i >= 0) local(process.argv[i + 1], process.argv[i + 2]);
else if (d >= 0) dossier(process.argv[d + 1], process.argv[d + 2], ...process.argv.slice(d + 3, d + 6).map(Number) as [number, number, number]);
else bench();
