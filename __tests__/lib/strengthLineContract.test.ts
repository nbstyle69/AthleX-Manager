import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';
import { isStrengthLine, parseStrengthLine, serializeStrength, type StrengthComplex, type StrengthEntry } from '@/lib/strengthBlock';
import { gymPrLabel, GYM_PR_MOVEMENTS } from '@/lib/gymMovements';
import { parseMovementRow } from '@/lib/movements';
import { DERIVED_1RM_MOVEMENTS, WEIGHTLIFTING_PR_MOVEMENTS } from '@/lib/oneRepMax';

/**
 * Contrat de format partagé avec athlex-app : `lib/__fixtures__/strength-line-contract.json`
 * est la copie octet pour octet de `src/__tests__/fixtures/strength-line-contract.json`
 * côté app. Le même fichier fait passer les deux dépôts.
 */
const FILE = path.join(__dirname, '../../lib/__fixtures__/strength-line-contract.json');
const bytes = readFileSync(FILE);
const contract = JSON.parse(bytes.toString('utf8')) as {
  version: number;
  cases: Array<{ line: string; expected: Expected | null; serialize: boolean }>;
};
type Expected = {
  name: string; sets: number; reps?: number; load?: number; loads?: number[]; unit?: string; pctOfMax?: number;
  restSec?: number; tempo?: string; loadNote?: string; complex?: StrengthComplex;
};
const FIELDS = ['name', 'sets', 'reps', 'pctOfMax', 'restSec', 'tempo', 'loadNote', 'complex'] as const;

/**
 * Champs comparés (version 4) ; absent = non défini ou null, des reps à 0
 * comptent comme absentes, `unit` n'est comparée qu'avec une charge.
 */
function pick(e: Partial<StrengthEntry>) {
  const out: Record<string, unknown> = {};
  for (const f of FIELDS) {
    const v = e[f];
    if (v == null || (f === 'reps' && v === 0)) continue;
    out[f] = v;
  }
  if (e.load != null) { out.load = e.load; out.unit = e.unit; }
  if (e.loads != null) { out.loads = e.loads; out.unit = e.unit; }
  return out;
}

describe('contrat de format des lignes de force (partagé avec l’app)', () => {
  it('le fichier est celui de l’app, octet pour octet', () => {
    // nbstyle69/athlex-app#753, src/__tests__/fixtures/strength-line-contract.json
    expect(bytes.length).toBe(8027);
    expect(createHash('sha256').update(bytes).digest('hex'))
      .toBe('5a8ec40bbc5950737c178ed3d633f833ec87b6eacf20a668c0f46045152510ea');
  });

  it('version 4 : huit complexes, trois listes de %, huit lignes refusées', () => {
    expect(contract.version).toBe(4);
    expect(contract.cases).toHaveLength(24);
    expect(contract.cases.filter(c => c.expected?.complex)).toHaveLength(8);
    expect(contract.cases.filter(c => c.expected?.loads)).toHaveLength(3);
    expect(contract.cases.filter(c => c.expected === null)).toHaveLength(8);
  });

  it.each(contract.cases.map(c => [c.line, c] as const))('%s', (_line, c) => {
    const parsed = parseStrengthLine(c.line);
    if (c.expected == null) {
      expect(parsed).toBeNull();
      expect(isStrengthLine(c.line)).toBe(false);
      return;
    }
    expect(parsed).not.toBeNull();
    expect(pick(parsed!)).toEqual(c.expected);
    if (c.serialize) {
      const x = c.expected;
      expect(serializeStrength({
        name: x.name,
        sets: x.sets,
        reps: x.reps ?? 0,
        load: x.load ?? null,
        ...(x.loads != null ? { loads: x.loads } : {}),
        unit: (x.unit as StrengthEntry['unit']) ?? 'kg',
        restSec: x.restSec ?? null,
        tempo: x.tempo ?? null,
        ...(x.loadNote != null ? { loadNote: x.loadNote } : {}),
        ...(x.pctOfMax != null ? { pctOfMax: x.pctOfMax } : {}),
        ...(x.complex != null ? { complex: x.complex } : {}),
      })).toBe(c.line);
    }
  });
});

describe('référence d’un complexe en %1RM (nbstyle69/athlex-app#752)', () => {
  const ref = (r: string) => parseStrengthLine(`Complexe — 1 Push Press + 1 Push Jerk — 4 × 1 @ 65 %1RM ${r}`);

  it('la liste des mouvements à 1RM est celle du contrat, nom par nom', () => {
    const listes = (JSON.parse(bytes.toString('utf8')) as { description: string }).description
      .match(/page Records \((.+?)\) ou (.+?) ; toute autre/)!;
    expect([...WEIGHTLIFTING_PR_MOVEMENTS]).toEqual(listes[1].split(', '));
    expect([...DERIVED_1RM_MOVEMENTS]).toEqual(listes[2].split(', '));
    for (const m of [...WEIGHTLIFTING_PR_MOVEMENTS, ...DERIVED_1RM_MOVEMENTS]) expect(ref(m)?.complex?.refName).toBe(m);
  });

  it('casse, tirets, espaces et pluriel ignorés ; inconnue = ligne refusée', () => {
    expect(ref('back-squats')?.complex?.refName).toBe('Back Squat');
    expect(ref('CLEAN & JERK')?.complex?.refName).toBe('Clean & Jerk');
    for (const r of ['Wall Ball', 'Snatch Deadlift', 'le plus lourd']) expect(ref(r)).toBeNull();
  });

  it('un mouvement du complexe passe avant la liste : son nom écrit est gardé', () => {
    expect(parseStrengthLine('Complexe — 1 thrusters + 1 Push Jerk — 4 × 1 @ 65 %1RM Thrusters')?.complex?.refName).toBe('thrusters');
  });
});

describe('« % du max » (mouvements de gymnastique)', () => {
  it('une ligne « % du max » est une ligne de force, jamais du metcon', () => {
    expect(isStrengthLine('Ring Muscle-up — 3 × 15 % du max — repos 1:30')).toBe(true);
    expect(isStrengthLine('Toes To Bar — 2 × 60 % du max')).toBe(true);
    // Le parseur du metcon (crédit des reps) ne lui trouve aucune rep.
    expect(parseMovementRow('Ring Muscle-up — 3 × 15 % du max — repos 1:30').reps).toBeNull();
  });

  it('« S × P % » sans « du max » se lit comme un % du max, et s’écrit avec', () => {
    const e = parseStrengthLine('T2B — 4 × 50 %');
    expect(e).toMatchObject({ name: 'T2B', sets: 4, reps: 0, pctOfMax: 50, load: null });
    expect(serializeStrength(e!)).toBe('T2B — 4 × 50 % du max');
  });

  it('accepte une virgule décimale', () => {
    expect(parseStrengthLine('Dips — 3 × 12,5 % du max')?.pctOfMax).toBe(12.5);
  });

  it('réservé aux 11 mouvements : « % » nu sur un mouvement chargé n’est pas reconnu', () => {
    expect(parseStrengthLine('Back Squat — 3 × 15 %')).toBeNull();
    expect(parseStrengthLine('Strict Pull-Ups — 3 × 15 % du max')).toBeNull();
  });

  it('la forme « reps @ % » garde ses reps (pas de % du max)', () => {
    expect(parseStrengthLine('Pull-ups — 3 × 5 @ 60 %')).toMatchObject({ reps: 5, load: 60, unit: '%1RM' });
    expect(parseStrengthLine('Pull-ups — 3 × 5 @ 60 %')).not.toHaveProperty('pctOfMax');
  });

  it('écrit charge, repos puis tempo ; jamais de reps ni de « @ »', () => {
    expect(serializeStrength({
      name: 'Ring Muscle-up', sets: 3, reps: 4, load: 80, unit: '%1RM',
      restSec: 90, tempo: '20X0', loadNote: 'gilet', pctOfMax: 15,
    })).toBe('Ring Muscle-up — 3 × 15 % du max — charge gilet — repos 1:30 — tempo 20X0');
  });

  it('aller-retour intact', () => {
    const line = 'Bar Muscle-up — 5 × 40 % du max — repos 2:00 — tempo 10X0';
    expect(serializeStrength(parseStrengthLine(line)!)).toBe(line);
  });
});

describe('gymPrLabel (miroir de gymZones.ts, athlex-app)', () => {
  it('reconnaît les 11 libellés', () => {
    expect(GYM_PR_MOVEMENTS).toHaveLength(11);
    for (const m of GYM_PR_MOVEMENTS) expect(gymPrLabel(m)).toBe(m);
  });

  it('ignore casse, tirets, espaces et pluriel', () => {
    expect(gymPrLabel('ring muscle-ups')).toBe('Ring Muscle-up');
    expect(gymPrLabel('Toes-to-bar')).toBe('Toes To Bar');
    expect(gymPrLabel('PULL UPS')).toBe('Pull-ups');
    expect(gymPrLabel('Handstand Push-ups')).toBe('Hand Stand Push Up');
  });

  it('ne retire aucun mot', () => {
    expect(gymPrLabel('Strict Pull-Ups')).toBeNull();
    expect(gymPrLabel('Strict Dips')).toBe('Strict Dips');
  });

  it('abréviations sans ambiguïté seulement', () => {
    expect(gymPrLabel('T2B')).toBe('Toes To Bar');
    expect(gymPrLabel('ttb')).toBe('Toes To Bar');
    expect(gymPrLabel('C2B')).toBe('Chest To Bar');
    expect(gymPrLabel('CTB')).toBe('Chest To Bar');
    expect(gymPrLabel('RMU')).toBe('Ring Muscle-up');
    expect(gymPrLabel('BMU')).toBe('Bar Muscle-up');
    expect(gymPrLabel('Strict HSPU')).toBe('Strict Hand Stand Push Up');
    expect(gymPrLabel('Wall Facing HSPU')).toBe('Wall Facing Hand Stand Push Up');
    expect(gymPrLabel('MU')).toBeNull();
    expect(gymPrLabel('HSPU')).toBeNull();
    expect(gymPrLabel('Back Squat')).toBeNull();
    expect(gymPrLabel('')).toBeNull();
  });
});

describe('non-régression (#454) : toute ligne d’avant se lit comme avant', () => {
  // Lecture figée par parseStrengthLine d’origin/main 857487c, avant les complexes.
  const avant = JSON.parse(readFileSync(path.join(__dirname, '../../lib/__fixtures__/strength-lines-avant-454.json'), 'utf8')) as {
    cases: Array<{ line: string; expected: StrengthEntry | null }>;
  };
  const complexes = new Set(contract.cases.filter(c => c.expected?.complex).map(c => c.line));

  it('corpus : contrat, lignes de l’app (#621) et chaînes du dépôt', () => {
    expect(avant.cases.length).toBeGreaterThanOrEqual(100);
    expect(avant.cases.filter(c => c.expected).length).toBeGreaterThanOrEqual(80);
  });

  it.each(avant.cases.filter(c => !complexes.has(c.line)).map(c => [c.line, c] as const))('%s', (_l, c) => {
    expect(parseStrengthLine(c.line)).toEqual(c.expected);
  });

  it('seuls les complexes du contrat changent (avant : non lus)', () => {
    for (const c of avant.cases.filter(x => complexes.has(x.line))) {
      expect(c.expected).toBeNull();
      expect(parseStrengthLine(c.line)?.complex).toBeDefined();
    }
  });
});
