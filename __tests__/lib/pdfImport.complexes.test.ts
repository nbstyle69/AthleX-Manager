import { parseDocument } from '@/lib/pdfImport/core';
import { complexDefinitions, parseInlineComplex } from '@/lib/pdfImport/complex';
import { entryToBoxWod, serializeImportStrength } from '@/lib/pdfImport/serialize';
import { kplusPerf } from '@/lib/pdfImport/profiles/kplus-perf';

/**
 * Lot 5 de nbstyle69/AthleX-Manager#521 — complexes écrits par l'éditeur.
 * Le mouvement de référence d'un % n'est jamais choisi par le code.
 */

const opts = { synonyms: kplusPerf.synonyms, typoFixes: kplusPerf.typoFixes, defaultSets: null };
const write = (line: string) => {
  const s = parseInlineComplex(line, opts);
  return s ? serializeImportStrength([s]) : null;
};
const haltero = (...lines: string[]) => parseDocument([
  { index: 1, text: 'K+ PERF\nPROGRAMMATION S41' },
  { index: 2, text: `LUNDI | S41\n🎯 HALTERO\n${lines.join('\n')}` },
], kplusPerf, '2026-10-05').entries[0];
const row = (...lines: string[]) => entryToBoxWod(haltero(...lines), { boxId: 'b', userId: 'u', sourcePdfUrl: null, sortOrder: 0 });

describe('complexe en ligne', () => {
  it('% qui nomme un mouvement du complexe → charge structurée avec ce refName, sans note', () => {
    for (const l of ['- 5X1 1 Clean Pull + 1 Power Clean @75% (RM Power Clean)', '- 5X1 1 Clean Pull + 1 Power Clean @75% Power Clean']) {
      expect(write(l)).toMatchObject({
        lines: ['Complexe — 1 Clean Pull + 1 Power Clean — 5 × 1 @ 75 %1RM Power Clean'], complexNotes: [],
      });
    }
  });
  it('la référence nommée n’est pas le dernier mouvement : elle est gardée', () => {
    expect(write('- 5X1 1 Power Clean + 1 Front Squat @70% (RM Power Clean)')!.lines)
      .toEqual(['Complexe — 1 Power Clean + 1 Front Squat — 5 × 1 @ 70 %1RM Power Clean']);
  });
  it('% nu → complexe sans charge, % en note, jamais le dernier mouvement choisi', () => {
    expect(write('- 5X1 1 Clean Pull + 1 Power Clean @75%')).toMatchObject({
      lines: ['Complexe — 1 Clean Pull + 1 Power Clean — 5 × 1'],
      complexNotes: ['Complexe : 75 % (mouvement de référence non précisé)'],
    });
  });
  it('fourchette nue → telle qu’écrite dans la note', () => {
    expect(write('- 5X1 1 Clean Pull + 1 Power Clean @70-75%')!.complexNotes)
      .toEqual(['Complexe : 70-75 % (mouvement de référence non précisé)']);
  });
  it('référence hors du complexe → charge libre « N % du RM <Nom> », ni note (lot 6, décision 3)', () => {
    expect(write('- 4X1 1 Power Clean + 1 Push Jerk @70% (RM C&J)')).toMatchObject({
      lines: ['Complexe — 1 Power Clean + 1 Push Jerk — 4 × 1 — charge 70 % du RM Clean & Jerk'],
      complexNotes: [],
    });
    expect(write('- 4X1 1 Power Clean + 1 Push Jerk @70% Clean & Jerk')!.lines)
      .toEqual(['Complexe — 1 Power Clean + 1 Push Jerk — 4 × 1 — charge 70 % du RM Clean & Jerk']);
    expect(write('- 4X1 1 Power Clean + 1 Push Jerk @70% (RM Presse Démo)')!.lines)
      .toEqual(['Complexe — 1 Power Clean + 1 Push Jerk — 4 × 1 — charge 70 % du RM Presse Démo']);
  });
  it('sans charge, et charge en kg', () => {
    expect(write('- 3X2 1 Deadlift + 1 Power Clean')!.lines).toEqual(['Complexe — 1 Deadlift + 1 Power Clean — 3 × 2']);
    expect(write('- 3X1 1 Deadlift + 1 Power Clean @60kg')!.lines).toEqual(['Complexe — 1 Deadlift + 1 Power Clean — 3 × 1 @ 60 kg']);
  });
  it('repos et tempo écrits par l’éditeur', () => {
    expect(write("- 5X1 1 Clean Pull + 1 Power Clean @75% (RM Power Clean) 2' rest")!.lines)
      .toEqual(['Complexe — 1 Clean Pull + 1 Power Clean — 5 × 1 @ 75 %1RM Power Clean — repos 2:00']);
  });
  it('RPE, charge libre, un seul mouvement → null (ancien chemin)', () => {
    expect(parseInlineComplex('- 1 Clean Pull + 2 Hang Clean RPE 8', opts)).toBeNull();
    expect(parseInlineComplex('- 5X1 1 Clean Pull + 1 Power Clean @lourd', opts)).toBeNull();
    expect(parseInlineComplex('- 5X1 Power Clean @75%', opts)).toBeNull();
  });
  it('/DROP/ : le mouvement lâché puis repris s’écrit deux fois, DROP en note', () => {
    const s = parseInlineComplex('- 4X1 Hang Power Clean /DROP/ 1 Hang Power Clean + 1 Front Squat @70%', opts)!;
    expect(serializeImportStrength([s])).toMatchObject({
      lines: ['Complexe — 1 Hang Power Clean + 1 Hang Power Clean + 1 Front Squat — 4 × 1'],
      complexInfo: ['Barre lâchée (DROP) après le premier Hang Power Clean'],
      complexNotes: ['Complexe : 70 % (mouvement de référence non précisé)'],
    });
  });
});

describe('définitions et renvois', () => {
  it('Complexe = 1 A + 1 B', () => {
    const r = row('Complexe = 1 Clean Pull + 1 Power Clean', '- 5X1 Complexe @75% (RM Power Clean)');
    expect(r.description).toBe('Complexe — 1 Clean Pull + 1 Power Clean — 5 × 1 @ 75 %1RM Power Clean');
    expect(r.notes).toBeNull();
  });
  it('renvois * et ** résolus, le premier compris', () => {
    const r = row('- 4X1 Complexe* @65%', '- 3X1 Complexe** @70%', '*1 Snatch High Pull + 1 Power Snatch', '**1 Power Snatch + 1 Overhead Squat');
    expect(r.description).toBe('Complexe — 1 Snatch High Pull + 1 Power Snatch — 4 × 1\nComplexe — 1 Power Snatch + 1 Overhead Squat — 3 × 1');
    expect(r.notes).toBe('Complexe : 65 % (mouvement de référence non précisé)\nComplexe : 70 % (mouvement de référence non précisé)');
  });
  it('renvois dans l’autre ordre (** défini avant *)', () => {
    const r = row('- 4X1 Complexe* @65%', '- 3X1 Complexe** @70%', '**1 Power Snatch + 1 Overhead Squat', '*1 Snatch High Pull + 1 Power Snatch');
    expect(r.description).toBe('Complexe — 1 Snatch High Pull + 1 Power Snatch — 4 × 1\nComplexe — 1 Power Snatch + 1 Overhead Squat — 3 × 1');
  });
  it('renvoi sans définition → ancien chemin, aucune définition inventée', () => {
    const r = row('- 4X1 Complexe* @65%');
    expect(r.description).toBe('Complexe* — 4 × 1 @ 65 %1RM');
  });
  it('les définitions se lisent par marque', () => {
    const d = complexDefinitions(['Complexe = 1 A Move + 1 B Move', '*1 Deadlift + 1 Power Clean', '**1 Power Snatch + 1 Overhead Squat'], kplusPerf.synonyms);
    expect([...d.keys()]).toEqual(['', '*', '**']);
    expect(d.get('**')!.moves.map(m => m.name)).toEqual(['Power Snatch', 'Overhead Squat']);
  });
});

describe('signalement « à vérifier »', () => {
  it('% nu → complex-reference-missing ; référence hors du complexe → plus de badge (lot 6)', () => {
    expect(haltero('- 5X1 1 Clean Pull + 1 Power Clean @75%').warnings).toContain('complex-reference-missing');
    expect(haltero('- 5X1 1 Power Clean + 1 Push Jerk @75% (RM C&J)').warnings).not.toContain('complex-reference-missing');
  });
  it('référence dans le complexe, ou sans charge → aucun signalement', () => {
    expect(haltero('- 5X1 1 Clean Pull + 1 Power Clean @75% (RM Power Clean)').warnings).not.toContain('complex-reference-missing');
    expect(haltero('- 5X1 1 Clean Pull + 1 Power Clean').warnings).not.toContain('complex-reference-missing');
  });
});

// Lot 17 de nbstyle69/AthleX-Manager#521 : complexe dans un EMOM à une seule ligne de travail.
// Les rotations (« Min N : … ») restent hors lot : l'éditeur n'a pas de forme par minute.
describe('complexe en EMOM (lot 17)', () => {
  const lines = (...l: string[]) => (row(...l).description ?? '').split('\n');
  it("EMOM N' + « - R Complexe » : N séries (les minutes) × R, format EMOM gardé", () => {
    const r = row("EMOM 5' :", '- 2 Complexe @66% (RM Power Clean)', 'Complexe = 2 Front Squat + 1 Power Clean');
    expect(r).toMatchObject({ wod_type: 'emom', emom_interval_minutes: 1, time_cap_seconds: 300 });
    expect(lines("EMOM 5' :", '- 2 Complexe @66% (RM Power Clean)', 'Complexe = 2 Front Squat + 1 Power Clean'))
      .toEqual(['Complexe — 2 Front Squat + 1 Power Clean — 5 × 2 @ 66 %1RM Power Clean']);
  });
  it('rotation : deux lignes de travail, comportement actuel (aucune ligne Complexe écrite)', () => {
    for (const l of [['- Min 1 : 1 Complexe @58%', '- Min 2 : 9 Burpees'], ['- 1 Complexe @58%', '- 9 Burpees']]) {
      expect(lines("EMOM 6'", ...l, 'Complexe = 2 Push Jerk + 2 Power Clean').some(x => x.startsWith('Complexe —'))).toBe(false);
    }
  });
  it('E2MOM, hors lot : comportement actuel', () => {
    expect(lines('E2MOM X 4 :', '- 2 Complexe @58%', 'Complexe = 2 Push Jerk + 2 Power Clean').some(x => x.startsWith('Complexe —'))).toBe(false);
  });
});
