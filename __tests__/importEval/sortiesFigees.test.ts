/**
 * L'éditeur lit plus de références de complexe (nbstyle69/athlex-app#752), l'import
 * PDF ne change pas : empreinte de tout ce qu'il écrit, calculée sur origin/main
 * d79519d, avant la lecture élargie. Une sortie changée exprès met à jour son empreinte.
 */
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { loadCases } from '@/lib/importEval/cases';
import { runImport } from '@/lib/importEval/score';

const FROZEN = path.join(__dirname, 'sorties-avant-752.json');
const frozen = JSON.parse(fs.readFileSync(FROZEN, 'utf8')) as Record<string, string>;
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);

const cases = loadCases();
const s37 = JSON.parse(fs.readFileSync(path.join(__dirname, '../__fixtures__/kplus-perf/S37.pages.json'), 'utf8'));
const runs: Record<string, () => ReturnType<typeof runImport>> = {
  ...Object.fromEntries(cases.map(c => [c.id, () => runImport(c.pages, c.week_start, c.llm_days)])),
  S37: () => runImport(s37.pages ?? s37, '2026-09-07'),
};

describe('import PDF : sorties identiques à celles d’avant #752', () => {
  it('49 cas fictifs et la semaine S37', () => expect(Object.keys(frozen)).toHaveLength(50));

  it.each(Object.keys(frozen))('%s', id => {
    const { entries, rows } = runs[id]();
    expect(rows.length).toBeGreaterThan(0);
    expect(hash({ entries, rows })).toBe(frozen[id]);
  });
});
