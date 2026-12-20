// Passage local d'un dossier de vrais PDF dans le banc de l'import (#521, lot 16).
//   node scripts/import-eval/local-dossier.mjs <dossier> [lundi AAAA-MM-JJ]
// Même chemin que local.mjs, PDF par PDF (doublons exacts écartés par sha256). Tout
// s'écrit dans .import-eval-local/ (ignoré par Git) : des agrégats et la liste des noms
// non résolus, qui ne quitte pas le poste. Ni les PDF ni leur texte ne restent sur place.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const [, , dirArg, monday = '2027-01-04'] = process.argv;
if (!dirArg || !fs.statSync(dirArg, { throwIfNoEntry: false })?.isDirectory()
  || !/^\d{4}-\d{2}-\d{2}$/.test(monday) || new Date(`${monday}T12:00:00Z`).getUTCDay() !== 1) {
  console.error('usage : node scripts/import-eval/local-dossier.mjs <dossier> [lundi AAAA-MM-JJ]');
  process.exit(1);
}

const out = path.resolve('.import-eval-local');
const work = path.join(out, 'dossier');
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(work, { recursive: true });

const seen = new Set();
let doublons = 0;
let illisibles = 0;
const files = fs.readdirSync(dirArg).filter(f => f.toLowerCase().endsWith('.pdf')).sort();
let status = 1;
try {
  let n = 0;
  for (const f of files) {
    const buf = fs.readFileSync(path.join(dirArg, f));
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    if (seen.has(sha)) { doublons++; continue; }
    seen.add(sha);
    // Nom neutre : le nom du fichier ne sort pas du poste non plus.
    const copy = path.join(work, `pdf-${String(++n).padStart(3, '0')}.pdf`);
    fs.writeFileSync(copy, buf);
    const ex = spawnSync(process.execPath, ['scripts/pdf-fixture-extract.mjs', copy], { stdio: 'ignore' });
    fs.rmSync(copy, { force: true });
    if (ex.status !== 0) illisibles++;
  }
  status = spawnSync('npx', ['tsx', 'scripts/import-eval/run.ts', '--dossier', work, monday,
    String(files.length), String(doublons), String(illisibles)], { stdio: 'inherit', shell: true }).status ?? 1;
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
process.exit(status);
