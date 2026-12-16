// Passage local d'un vrai PDF dans le banc de l'import (#521) : A, B et C seulement.
//   node scripts/import-eval/local.mjs <chemin.pdf> <lundi AAAA-MM-JJ>
// Tout s'écrit dans .import-eval-local/ (ignoré par Git) ; le rapport ne cite que
// des numéros de page et des sortes de ligne, jamais le texte du PDF. Aucun réseau :
// une source sans profil passe par le repli generic, sans IA.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const [, , pdfPath, monday] = process.argv;
if (!pdfPath || !/^\d{4}-\d{2}-\d{2}$/.test(monday ?? '') || new Date(`${monday}T12:00:00Z`).getUTCDay() !== 1) {
  console.error('usage : node scripts/import-eval/local.mjs <chemin.pdf> <lundi AAAA-MM-JJ>');
  process.exit(1);
}

const out = path.resolve('.import-eval-local');
fs.mkdirSync(out, { recursive: true });
// Copie de travail : l'extracteur écrit son .pages.json à côté du PDF.
const copy = path.join(out, 'source.pdf');
const pagesFile = path.join(out, 'source.pages.json');
fs.copyFileSync(pdfPath, copy);
let status = 1;
try {
  const ex = spawnSync(process.execPath, ['scripts/pdf-fixture-extract.mjs', copy], { stdio: 'inherit' });
  if (ex.status === 0) {
    status = spawnSync('npx', ['tsx', 'scripts/import-eval/run.ts', '--local', pagesFile, monday], { stdio: 'inherit', shell: true }).status ?? 1;
  }
} finally {
  // Ni le PDF ni son texte ne restent sur place.
  fs.rmSync(copy, { force: true });
  fs.rmSync(pagesFile, { force: true });
}
process.exit(status);
