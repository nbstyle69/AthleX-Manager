// Un % du 1RM par série (nbstyle69/athlex-app#746) : format, lignes de l'éditeur,
// puis le vrai WodEditor dans un banc de hooks minimal (repris de #519 : ni jsdom
// ni moteur de rendu interactif dans le projet).
jest.mock('react', () => {
  const R = jest.requireActual(require('path').join(process.cwd(), 'node_modules', 'react', 'index.js'));
  const h = ((globalThis as any).__h746 = { slots: [] as unknown[], i: 0 });
  const slot = (init: () => unknown) => { const k = h.i++; if (!(k in h.slots)) h.slots[k] = init(); return k; };
  const call = (f: unknown, a?: unknown) => (typeof f === 'function' ? (f as (x: unknown) => unknown)(a) : f);
  return {
    ...R,
    useState: (init: unknown) => {
      const k = slot(() => call(init));
      return [h.slots[k], (v: unknown) => { h.slots[k] = call(v, h.slots[k]); }];
    },
    useMemo: (fn: () => unknown) => fn(),
    useCallback: (fn: unknown) => fn,
    useRef: (v: unknown) => h.slots[slot(() => ({ current: v }))],
    useEffect: () => {},
  };
});

import React from 'react';
import WodEditor from '@/components/wods/WodEditor';
import { EMPTY_WOD_FORM } from '@/lib/wodFields';
import { EMPTY_STRENGTH_ENTRY, parseStrengthLine, serializeStrength } from '@/lib/strengthBlock';
import {
  PCT_HELP, PCT_UNREADABLE, changeStrengthUnit, serializeStrengthRow, setStrengthPct, strengthPctError, strengthPctText,
  strengthRowError, strengthRowsFromLines, updateStrengthRow, type StrengthRow,
} from '@/lib/wodEditorLines';
import { strengthCandidate } from '@/lib/freeTextWod';
import { buildWodJson } from '@/lib/wodJson';

(globalThis as any).React = React; // JSX classique sous ts-jest

const LIGNE = 'Front Squat — 5 × 2 @ 55 / 65 / 75 / 80 / 85 %1RM — repos 2:00';
const PCTS = [55, 65, 75, 80, 85];
const compte = (n: number, s: string) => `${n} pourcentages pour ${s} : mets un % par série, ou un seul pour toutes.`;

describe('format', () => {
  it('lit la liste : load null, unité %1RM ; la réécrit telle quelle', () => {
    const e = parseStrengthLine(LIGNE)!;
    expect(e).toEqual({ name: 'Front Squat', sets: 5, reps: 2, load: null, loads: PCTS, unit: '%1RM', restSec: 120, tempo: null });
    expect(serializeStrength(e)).toBe(LIGNE);
  });
  it.each([
    ['Front Squat — 3 × 2 @ 55 / 65 / 75 %', [55, 65, 75]],
    ['Front Squat — 3 × 2 @ 55% / 65 % / 75%', [55, 65, 75]],
    ['Front Squat — 2 x 2 @ 62,5/67.5 %1RM', [62.5, 67.5]],
  ])('tolère « %s »', (l, loads) => { expect(parseStrengthLine(l)).toMatchObject({ load: null, loads, unit: '%1RM' }); });
  it.each([
    'Front Squat — 4 × 2 @ 55 / 65 / 75 %1RM',
    'Front Squat — 2 × 2 @ 55 / 65 / 75 %1RM',
    'Front Squat — 3 × 2 @ 55 / 0 / 75 %1RM',
    'Front Squat — 3 × 2 @ 55 / 65 / 75',
    'Front Squat — 3 × 2 @ 60 / 70 / 80 kg',
    'Complexe — 2 Hang Snatch + 3 Push Jerk — 2 × 1 @ 70 / 75 %1RM Push Jerk',
  ])('« %s » reste du texte', l => { expect(parseStrengthLine(l)).toBeNull(); });
  it('un seul % : ni champ loads, ni changement à l’écriture', () => {
    const l = 'Back Squat — 5 × 3 @ 80 %1RM — repos 2:00';
    expect(parseStrengthLine(l)).not.toHaveProperty('loads');
    expect(parseStrengthLine('Back Squat — 1 × 3 @ 80 %1RM')).toMatchObject({ load: 80 });
    expect(serializeStrength(parseStrengthLine(l)!)).toBe(l);
  });
  it('wod_json porte la liste ; texte libre : la forme exacte se transforme, une autre non', () => {
    const json = buildWodJson({ description: LIGNE, wod_type: 'strength', time_cap_seconds: null, rounds: null });
    expect(json.strength).toEqual([expect.objectContaining({ load: null, loads: PCTS, unit: '%1RM' })]);
    expect(json.free_text).toEqual([]);
    expect(strengthCandidate(LIGNE)).toMatchObject({ entry: { loads: PCTS, raw: LIGNE }, guessedPct: false });
    expect(strengthCandidate('Front squat 5×2 @55/65/75/80/85%')).toBeNull();
  });
});

describe('lignes de l’éditeur', () => {
  const neuve = (sets = 5): StrengthRow[] => [{ ...EMPTY_STRENGTH_ENTRY, name: 'Front Squat', sets, reps: 2, unit: '%1RM' }];
  const saisir = (t: string, sets = 5) => setStrengthPct(neuve(sets), 0, t)[0];

  it.each([
    ['', null, undefined], ['70', 70, undefined], ['70,5', 70.5, undefined], ['70.', 70, undefined], ['70 %', 70, undefined],
    ['55 / 65', null, [55, 65]], ['55% / 62,5 %', null, [55, 62.5]],
  ])('« %s » → load, loads ; texte gardé', (t, load, loads) => {
    const r = saisir(t, 2);
    expect([r.load, r.loads]).toEqual([load, loads]);
    expect(strengthPctText(r)).toBe(t);
    expect(strengthRowError(r)).toBeNull();
  });
  it.each(['55 / abc', '55 // 65', '55 /', '0', '55 / 0', '-5', 'abc', '55 65'])('« %s » : illisible, bloque, aucune charge gardée', t => {
    const r = saisir(t, 2);
    expect(strengthRowError(r)).toBe(PCT_UNREADABLE);
    expect([r.load, r.loads]).toEqual([null, undefined]);
  });
  it('compte : accord au singulier, revérifié au changement de séries', () => {
    const rows = setStrengthPct(neuve(4), 0, '60 / 70 / 80');
    expect(strengthRowError(rows[0])).toBe(compte(3, '4 séries'));
    expect(strengthRowError(updateStrengthRow(rows, 0, { sets: 1 })[0])).toBe(compte(3, '1 série'));
    const juste = updateStrengthRow(rows, 0, { sets: 3 })[0];
    expect(strengthRowError(juste)).toBeNull();
    expect(serializeStrengthRow(juste)).toBe('Front Squat — 3 × 2 @ 60 / 70 / 80 %1RM');
  });
  it('réouverture : texte d’origine tant que la ligne est intacte, liste relue, compte vérifié ensuite', () => {
    const brut = 'Front Squat - 2 x 2 @ 55% / 65% - repos 120s';
    const rows = strengthRowsFromLines([brut]);
    expect(strengthPctText(rows[0])).toBe('55 / 65');
    expect(serializeStrengthRow(rows[0])).toBe(brut);
    expect(strengthRowError(updateStrengthRow(rows, 0, { sets: 3 })[0])).toBe(compte(2, '3 séries'));
  });
  it('une ligne ancienne intacte n’est jamais en erreur', () => {
    expect(strengthPctError(strengthRowsFromLines(['Back Squat — 5 × 3 @ 0 %1RM'])[0])).toBeNull();
  });
  it('%1RM → kg → %1RM : liste de côté, champ kg vide, liste rendue', () => {
    const kg = changeStrengthUnit(strengthRowsFromLines([LIGNE]), 0, 'kg');
    expect(kg[0]).toMatchObject({ unit: 'kg', load: null, loads: undefined });
    expect(serializeStrengthRow(kg[0])).toBe('Front Squat — 5 × 2 — repos 2:00');
    expect(serializeStrengthRow(updateStrengthRow(kg, 0, { load: 60 })[0])).toBe('Front Squat — 5 × 2 @ 60 kg — repos 2:00');
    const retour = changeStrengthUnit(updateStrengthRow(kg, 0, { load: 60 }), 0, '%1RM')[0];
    expect(serializeStrengthRow(retour)).toBe(LIGNE);
    expect(strengthPctText(retour)).toBe('55 / 65 / 75 / 80 / 85');
  });
  it('%1RM → kg avec une saisie en erreur : mise de côté aussi, le kg n’est pas bloqué', () => {
    const kg = changeStrengthUnit(setStrengthPct(neuve(), 0, '55 / abc'), 0, 'kg');
    expect([kg[0].load, strengthRowError(kg[0])]).toEqual([null, null]);
    expect(strengthPctText(changeStrengthUnit(kg, 0, '%1RM')[0])).toBe('55 / abc');
  });
  it('un seul % : la valeur suit l’unité, comme avant', () => {
    const kg = changeStrengthUnit(setStrengthPct(neuve(), 0, '70,5'), 0, 'kg');
    expect(kg[0]).toMatchObject({ unit: 'kg', load: 70.5 });
    const pct = changeStrengthUnit(updateStrengthRow(kg, 0, { load: 80 }), 0, '%1RM')[0];
    expect([pct.load, strengthPctText(pct)]).toEqual([80, '80']);
  });
  it('« % du max » ignore la liste et ses erreurs, puis la rend', () => {
    const gym = updateStrengthRow(setStrengthPct(neuve(), 0, '55 / 65'), 0, { name: 'Pull-ups' });
    const max = changeStrengthUnit(gym, 0, 'pctOfMax');
    expect(strengthRowError(max[0])).toBeNull();
    expect(serializeStrengthRow(max[0])).toBe('Pull-ups — 5 × 50 % du max');
    expect(strengthPctText(changeStrengthUnit(max, 0, '%1RM')[0])).toBe('55 / 65');
  });
});

describe('WodEditor', () => {
  const h = () => (globalThis as any).__h746;
  type N = { type: unknown; props: any };
  let movements: string[] = [];
  const monter = (lignes: string[], mode = 'program') => { h().slots = []; movements = lignes; return () => {
    h().i = 0;
    const out: N[] = [];
    const walk = (n: any): void => { if (Array.isArray(n)) n.forEach(walk); else if (n?.props) { out.push(n); walk(n.props.children); } };
    walk((WodEditor as any)({
      mode, heading: '', submitLabel: 'Créer le WOD', saving: false, error: null, onClose() {}, onSubmit() {},
      form: { ...EMPTY_WOD_FORM, title: 'X', scoreType: 'weight' }, setForm() {}, movements, setMovements: (m: string[]) => { movements = m; },
    }));
    return out;
  }; };
  const champ = (t: N[], label: string) => t.find(n => n.props['aria-label'] === label)!;
  const change = (t: N[], label: string, value: string) => champ(t, label).props.onChange({ target: { value } });
  const texte = (t: N[], id: string) => t.find(n => n.props.id === id)?.props;
  const bouton = (t: N[]) => t.find(n => n.type === 'button' && 'disabled' in n.props && JSON.stringify(n.props.children ?? '').includes('Créer le WOD'))!;
  const DEPART = 'Front Squat — 5 × 2 @ 70 %1RM — repos 2:00';

  it('champ texte en %1RM (320 px, sans clavier décimal), nombre en kg inchangé', () => {
    const pct = champ(monter([DEPART])(), 'Charge par série').props;
    expect(pct).toMatchObject({ type: 'text', value: '70', 'aria-describedby': 'strength-pct-0' });
    expect(pct.inputMode).toBeUndefined();
    expect(pct.className).toContain('flex-1 min-w-[10rem] sm:flex-none sm:!w-80');
    const vue = monter(['Front Squat — 5 × 2 @ 70 kg']);
    const kg = champ(vue(), 'Charge par série').props;
    expect(kg).toMatchObject({ type: 'number', inputMode: 'decimal', step: 0.5, value: 70 });
    expect(kg.className).toContain('!w-24 shrink-0');
    expect(texte(vue(), 'strength-pct-0')).toBeUndefined();
  });

  it('saisie pas à pas : jamais réécrite ; aide, erreur, bouton et ligne enregistrée suivent', () => {
    const vue = monter([DEPART]);
    expect(texte(vue(), 'strength-pct-0').children).toBe(PCT_HELP);
    const FINAL = '55 / 65 / 75 / 80 / 82,5';
    for (let k = 0; k <= FINAL.length; k++) {
      const tape = FINAL.slice(0, k);
      change(vue(), 'Charge par série', tape);
      const t = vue(); const c = champ(t, 'Charge par série').props; const n = tape.split('/').length;
      expect(c.value).toBe(tape);
      const err = n === 1 || (n === 5 && /\d,?\d*$/.test(tape)) ? null : /\/\s*$/.test(tape) ? PCT_UNREADABLE : compte(n, '5 séries');
      expect([tape, texte(t, 'strength-pct-0').children]).toEqual([tape, err ?? PCT_HELP]);
      expect([tape, c['aria-invalid'], bouton(t).props.disabled]).toEqual([tape, err ? true : undefined, !!err]);
      expect(texte(t, 'strength-pct-0').className).toContain(err ? 'text-ax-danger' : 'text-ax-text-muted');
    }
    expect(movements).toEqual(['Front Squat — 5 × 2 @ 55 / 65 / 75 / 80 / 82.5 %1RM — repos 2:00']);
  });

  it('changer le nombre de séries revérifie aussitôt ; le sélecteur d’unité n’est pas mis en erreur', () => {
    const vue = monter([LIGNE]);
    expect(champ(vue(), 'Charge par série').props.value).toBe('55 / 65 / 75 / 80 / 85');
    change(vue(), 'Séries', '4');
    const t = vue();
    expect(texte(t, 'strength-pct-0').children).toBe(compte(5, '4 séries'));
    expect(bouton(t).props.disabled).toBe(true);
    expect(champ(t, 'Unité de charge').props['aria-invalid']).toBeUndefined();
    expect(t.some(n => typeof n.props.children === 'string' && n.props.children.startsWith('Front Squat —'))).toBe(false);
    change(vue(), 'Séries', '5');
    expect(bouton(vue()).props.disabled).toBe(false);
    expect(movements).toEqual([LIGNE]);
  });

  it('%1RM → kg → %1RM dans l’écran', () => {
    const vue = monter([LIGNE]);
    change(vue(), 'Unité de charge', 'kg');
    expect(champ(vue(), 'Charge par série').props).toMatchObject({ type: 'number', value: '' });
    expect(movements).toEqual(['Front Squat — 5 × 2 — repos 2:00']);
    change(vue(), 'Unité de charge', '%1RM');
    expect(champ(vue(), 'Charge par série').props.value).toBe('55 / 65 / 75 / 80 / 85');
    expect(movements).toEqual([LIGNE]);
  });
});
