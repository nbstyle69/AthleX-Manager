import fs from 'fs';
import path from 'path';
import type { Baseline, EvalCase } from './score';

export const EVAL_DIR = path.join(process.cwd(), '__tests__', 'importEval');
export const CASES_DIR = path.join(EVAL_DIR, 'cases');
export const BASELINE_PATH = path.join(EVAL_DIR, 'baseline.json');

/** Les cas fictifs, triés par nom de fichier. */
export function loadCases(dir = CASES_DIR): EvalCase[] {
  return fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort()
    .map(f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as EvalCase);
}

/** Référence du cliquet (format cas par cas, version 2). Une référence d'un autre format est ignorée. */
export function loadBaseline(file = BASELINE_PATH): Baseline | null {
  if (!fs.existsSync(file)) return null;
  const b = JSON.parse(fs.readFileSync(file, 'utf8')) as Baseline;
  return b.version === 2 ? b : null;
}

/** Date du jour à Paris (AAAA-MM-JJ), quel que soit le fuseau du poste. */
export function parisToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(now);
}
