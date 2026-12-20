#!/usr/bin/env node
// Régénère lib/movementCatalog.snapshot.json depuis `movement_catalog`.
// Le snapshot est le repli hors ligne du Manager (lib/movementCatalog.ts) ; il
// embarque toutes les lignes, actives ou non (les coachs voient les inactives).
//
// Lecture seule, par psql (l'URL de la base n'est jamais affichée) :
//
//   psql "$PROD_DB_URL" -X -A -t -v ON_ERROR_STOP=1 -c "$(node scripts/export-movement-catalog.mjs --sql)" \
//     | node scripts/export-movement-catalog.mjs
//
// Colonnes : celles de MOVEMENT_CATALOG_COLUMNS, aucune donnée personnelle.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(root, 'lib', 'movementCatalog.ts'), 'utf8');
const COLUMNS = src.match(/MOVEMENT_CATALOG_COLUMNS =\s*'([^']+)'/)[1].split(',').map(c => c.trim());

if (process.argv.includes('--sql')) {
  // Sans accent ni guillemet simple : passe tel quel en argument de psql.
  console.log(`select coalesce(json_agg(t order by t.name collate "C"), '[]') from (select ${COLUMNS.join(', ')} from public.movement_catalog) t`);
  process.exit(0);
}

const rows = JSON.parse(readFileSync(0, 'utf8'));
if (!Array.isArray(rows) || rows.length === 0) {
  console.error('Aucune ligne : snapshot non réécrit.');
  process.exit(1);
}
const out = path.join(root, 'lib', 'movementCatalog.snapshot.json');
writeFileSync(out, JSON.stringify(rows, null, 2) + '\n');
console.log(`${rows.length} mouvements → ${path.relative(process.cwd(), out)}`);
