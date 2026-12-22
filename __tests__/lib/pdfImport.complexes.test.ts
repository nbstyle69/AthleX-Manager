import { parseDocument } from '@/lib/pdfImport/core';
import { complexDefinitions, parseInlineComplex } from '@/lib/pdfImport/complex';
import { complexRefText, entryToBoxWod, serializeImportStrength } from '@/lib/pdfImport/serialize';
import { kplusPerf } from '@/lib/pdfImport/profiles/kplus-perf';

/**
 * Lot 5 de nbstyle69/AthleX-Manager#521 — complexes écrits par l'éditeur.
 * Référence d'un % (nbstyle69/athlex-app#752) : celle que le coach écrit ; aucune → « le moins lourd ».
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
  it('un seul % sans référence → « le moins lourd », ni note ni dernier mouvement (règle 1)', () => {
    expect(write('- 5X1 1 Clean Pull + 1 Power Clean @75%')).toMatchObject({
      lines: ['Complexe — 1 Clean Pull + 1 Power Clean — 5 × 1 @ 75 %1RM le moins lourd'], complexNotes: [],
    });
  });
  it('un % suivi d’une charge relative ou d’un texte non reconnu n’est pas « le moins lourd » (règle 4)', () => {
    expect(write('- 5X1 1 Clean Pull + 1 Power Clean @75% +5kg par série')!.lines).toEqual(['Complexe — 1 Clean Pull + 1 Power Clean — 5 × 1']);
    expect(write('- 5X1 1 Clean Pull + 1 Power Clean @75% (départ du rack)')!.complexNotes)
      .toEqual(['Complexe : 75 % départ du rack (mouvement de référence hors du complexe)']);
    expect(write('- 3X1 1 Clean Pull + 1 Power Clean @60% / 65% / 70%')!.lines).toEqual(['Complexe — 1 Clean Pull + 1 Power Clean — 3 × 1']);
  });
  it('fourchette nue → telle qu’écrite dans la note', () => {
    expect(write('- 5X1 1 Clean Pull + 1 Power Clean @70-75%')!.complexNotes)
      .toEqual(['Complexe : 70-75 % (mouvement de référence non précisé)']);
  });
  it('référence hors du complexe, 1RM connu → charge calculée sous le libellé du contrat (règle 2)', () => {
    for (const ref of ['(RM C&J)', '(1RM C&J)', '(1 RM clean & jerk)', '(du RM Clean & Jerk)', 'Clean & Jerk', '1RM Clean & Jerk']) {
      expect(write(`- 4X1 1 Power Clean + 1 Push Jerk @70% ${ref}`)).toMatchObject({
        lines: ['Complexe — 1 Power Clean + 1 Push Jerk — 4 × 1 @ 70 %1RM Clean & Jerk'], complexNotes: [],
      });
    }
    expect(write('- 4X1 1 Hang Power Snatch + 1 Overhead Squat @70% (RM snatch)')!.lines)
      .toEqual(['Complexe — 1 Hang Power Snatch + 1 Overhead Squat — 4 × 1 @ 70 %1RM Snatch']);
  });
  it('référence écrite sans 1RM connu, ou fourchette → charge libre, jamais « le moins lourd » (règles 3 et 4)', () => {
    expect(write('- 4X1 1 Power Clean + 1 Push Jerk @70% (1RM Presse Démo)')!.lines)
      .toEqual(['Complexe — 1 Power Clean + 1 Push Jerk — 4 × 1 — charge 70 % du RM Presse Démo']);
    expect(write('- 4X1 1 Power Clean + 1 Push Jerk @70-75% (RM C&J)')!.lines)
      .toEqual(['Complexe — 1 Power Clean + 1 Push Jerk — 4 × 1 — charge 70-75 % du RM Clean & Jerk']);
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
      lines: ['Complexe — 1 Hang Power Clean + 1 Hang Power Clean + 1 Front Squat — 4 × 1 @ 70 %1RM le moins lourd'],
      complexInfo: ['Barre lâchée (DROP) après le premier Hang Power Clean'],
      complexNotes: [],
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
    expect(r.description).toBe('Complexe — 1 Snatch High Pull + 1 Power Snatch — 4 × 1 @ 65 %1RM le moins lourd\nComplexe — 1 Power Snatch + 1 Overhead Squat — 3 × 1 @ 70 %1RM le moins lourd');
    expect(r.notes).toBeNull();
  });
  it('renvois dans l’autre ordre (** défini avant *)', () => {
    const r = row('- 4X1 Complexe* @65%', '- 3X1 Complexe** @70%', '**1 Power Snatch + 1 Overhead Squat', '*1 Snatch High Pull + 1 Power Snatch');
    expect(r.description).toBe('Complexe — 1 Snatch High Pull + 1 Power Snatch — 4 × 1 @ 65 %1RM le moins lourd\nComplexe — 1 Power Snatch + 1 Overhead Squat — 3 × 1 @ 70 %1RM le moins lourd');
  });
  it('marque sans définition → ligne en note, carte signalée, jamais la définition d’une autre marque', () => {
    const lines = ['- 4X1 Complexe* @65%', '- 3X1 Complexe** @70%', '**Complexe = 1 Power Snatch + 1 Overhead Squat'];
    expect(row(...lines)).toMatchObject({
      description: 'Complexe — 1 Power Snatch + 1 Overhead Squat — 3 × 1 @ 70 %1RM le moins lourd', notes: '4X1 Complexe* @65%',
    });
    expect(haltero(...lines).warnings).toEqual(['complex-definition-missing']);
    expect(row('- 4X1 Complexe* @65%', 'Complexe = 1 Power Snatch + 1 Overhead Squat')).toMatchObject({
      description: null, notes: '4X1 Complexe* @65%\nComplexe = 1 Power Snatch + 1 Overhead Squat',
    });
  });
  it('« *Complexe = », « Complexe* = » et « ** 1 A + 1 B » : chaque marque la sienne', () => {
    for (const [one, two] of [
      ['*Complexe = 1 Snatch High Pull + 1 Power Snatch', '**Complexe = 1 Power Snatch + 1 Overhead Squat'],
      ['Complexe* = 1 Snatch High Pull + 1 Power Snatch', 'Complexe** : 1 Power Snatch + 1 Overhead Squat'],
      ['* 1 Snatch High Pull + 1 Power Snatch', '** 1 Power Snatch + 1 Overhead Squat'],
    ]) {
      for (const defs of [[one, two], [two, one]]) {
        const r = row('- 4X1 Complexe* @65%', '- 3X1 Complexe** @70% (RM Snatch)', ...defs);
        expect(r.description).toBe('Complexe — 1 Snatch High Pull + 1 Power Snatch — 4 × 1 @ 65 %1RM le moins lourd\nComplexe — 1 Power Snatch + 1 Overhead Squat — 3 × 1 @ 70 %1RM Snatch');
        expect(r.notes).toBeNull();
      }
    }
  });
  it('définition coupée sur deux lignes : recollée, la ligne suivante d’une autre nature reste à part', () => {
    const want = (moves: string) => `Complexe — ${moves} — 4 × 1 @ 65 %1RM le moins lourd`;
    for (const [first, second, moves] of [
      ['*Complexe = 4 Front Squat + 3', 'Hang Squat Clean', '4 Front Squat + 3 Hang Squat Clean'],
      ['*Complexe = 3 Power Clean +', '4 Front Squat', '3 Power Clean + 4 Front Squat'],
      ['*Complexe = 3 Power Clean', '+ 4 Front Squat', '3 Power Clean + 4 Front Squat'],
      ['*Complexe = 4 Power Snatch + 3 Snatch', 'High Pull + 2 Overhead Squat', '4 Power Snatch + 3 Snatch High Pull + 2 Overhead Squat'],
      ['*Complexe = 4 Clean Pull + 3 Low Hang', 'Squat Clean', '4 Clean Pull + 3 Low Hang Squat Clean'],
    ]) {
      const r = row('- 4X1 Complexe* @65%', first, second);
      expect([r.description, r.notes]).toEqual([want(moves), null]);
    }
    const r = row('- 4X1 Complexe* @65%', '*Complexe = 3 Power Clean + 4 Front Squat', 'Garde les coudes hauts');
    expect([r.description, r.notes]).toEqual([want('3 Power Clean + 4 Front Squat'), 'Garde les coudes hauts']);
  });
  it('même marque définie deux fois : chaque usage prend la définition écrite après lui', () => {
    expect(row('- 4X1 Complexe* @40%', '*Complexe = 3 Tall Clean + 4 Front Squat', '- 3X1 Complexe* @65%', '*Complexe = 4 Power Clean + 3 Push Jerk').description)
      .toBe('Complexe — 3 Tall Clean + 4 Front Squat — 4 × 1 @ 40 %1RM le moins lourd\nComplexe — 4 Power Clean + 3 Push Jerk — 3 × 1 @ 65 %1RM le moins lourd');
    expect(row('*Complexe = 3 Tall Clean + 4 Front Squat', '- 4X1 Complexe* @40%', '*Complexe = 4 Power Clean + 3 Push Jerk', '- 3X1 Complexe* @65%').description)
      .toBe('Complexe — 3 Tall Clean + 4 Front Squat — 4 × 1 @ 40 %1RM le moins lourd\nComplexe — 4 Power Clean + 3 Push Jerk — 3 × 1 @ 65 %1RM le moins lourd');
  });
  it('charge écrite dans la définition : prise si l’usage n’en a pas ; sur les deux, aucune n’est choisie', () => {
    expect(row('- 4X1 Complexe*', 'Complexe* = 1 Power Clean + 1 Push Jerk @65% (RM Power Clean)').description)
      .toBe('Complexe — 1 Power Clean + 1 Push Jerk — 4 × 1 @ 65 %1RM Power Clean');
    const both = row('- 4X1 Complexe* @60%', '*Complexe = 1 Power Clean + 1 Push Jerk @65%');
    expect(both.description).not.toContain('Push Jerk');
    expect(both.notes).toContain('*Complexe = 1 Power Clean + 1 Push Jerk @65%');
  });
  it('les définitions se lisent par marque', () => {
    const d = complexDefinitions(['Complexe = 1 A Move + 1 B Move', '*1 Deadlift + 1 Power Clean', '**1 Power Snatch + 1 Overhead Squat'], kplusPerf.synonyms);
    expect(d.map(x => x.mark)).toEqual(['', '*', '**']);
    expect(d[2].moves.map(m => m.name)).toEqual(['Power Snatch', 'Overhead Squat']);
  });
});

describe('signalement « à vérifier »', () => {
  it('fourchette nue → complex-reference-missing ; un seul %, ou référence écrite → plus de badge', () => {
    expect(haltero('- 5X1 1 Clean Pull + 1 Power Clean @70-75%').warnings).toContain('complex-reference-missing');
    expect(haltero('- 5X1 1 Clean Pull + 1 Power Clean @75%').warnings).toEqual([]);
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

describe('preview : référence retenue d’un complexe', () => {
  const text = (l: string) => complexRefText(parseInlineComplex(l, opts)!);
  it('« 70 % du moins lourd », « 75 % de Clean & Jerk », rien sans charge calculable', () => {
    expect(text('- 5X1 1 Clean Pull + 1 Power Clean @70%')).toBe('70 % du moins lourd');
    expect(text('- 5X1 1 Clean Pull + 1 Power Clean @75% (RM C&J)')).toBe('75 % de Clean & Jerk');
    for (const l of ['@70-75%', '@75% (RM Presse Démo)', '@60kg', '']) expect(text(`- 5X1 1 Clean Pull + 1 Power Clean ${l}`)).toBeNull();
  });
});
