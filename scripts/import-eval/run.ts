// Banc de l'import PDF (#521) : rapport et référence du cliquet.
//   npm run import-eval                                  → reports/import-eval/<date>.md et .json
//   npm run import-eval:update [-- --accepter-baisse]    → réécrit __tests__/importEval/baseline.json
// Aucun réseau, aucune base, aucune clé.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { BASELINE_PATH, loadBaseline, loadCases, parisToday } from '@/lib/importEval/cases';
import { baselineOf, indicators, regressions, scoreCase } from '@/lib/importEval/score';
import { renderReport } from '@/lib/importEval/report';

const update = process.argv.includes('--update');
const accept = process.argv.includes('--accepter-baisse');

const scores = loadCases().map(scoreCase);
const now = baselineOf(scores);
const base = loadBaseline();
const regress = base ? regressions(base, now) : [];

if (update) {
  if (regress.length && !accept) {
    console.error(`Baisse refusée (ajoute --accepter-baisse et justifie-la dans la PR) :\n- ${regress.join('\n- ')}`);
    process.exit(1);
  }
  fs.writeFileSync(BASELINE_PATH, JSON.stringify(now, null, 2) + '\n');
  console.log(`Référence réécrite : ${path.relative(process.cwd(), BASELINE_PATH)}`);
}

const date = parisToday();
const dir = path.join(process.cwd(), 'reports', 'import-eval');
fs.mkdirSync(dir, { recursive: true });
const md = renderReport('Import PDF — banc de mesure', date, scores, indicators(scores), regress);
fs.writeFileSync(path.join(dir, `${date}.md`), md);
fs.writeFileSync(path.join(dir, `${date}.json`), JSON.stringify({ date, ...now, cas: scores }, null, 2) + '\n');
console.log(`Rapport : reports/import-eval/${date}.md`);

const captures = path.join(os.homedir(), 'Desktop', 'athlex-captures');
if (fs.existsSync(captures)) {
  const dest = path.join(captures, 'import-eval');
  fs.mkdirSync(dest, { recursive: true });
  fs.copyFileSync(path.join(dir, `${date}.md`), path.join(dest, `${date}.md`));
  fs.copyFileSync(path.join(dir, `${date}.json`), path.join(dest, `${date}.json`));
  console.log(`Copie : ${dest}`);
}
if (regress.length) console.log(`Baisses par rapport à la référence :\n- ${regress.join('\n- ')}`);
