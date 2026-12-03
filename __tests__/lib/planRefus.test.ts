// Refus de plan rendus par la base (#482) : reconnus et traduits.

import {
  blocageEnClair, descenteRefusFromError, descenteRefuseeMessage, parseDescenteRefus, planRefusCode, planRefusMessage,
} from '@/lib/planRefus';

const REFUS = { code: 'PLAN_DESCENTE', plan_actuel: 'box', plan_cible: 'coach', blocages: [
  { code: 'athletes', compte: 42, limite: 30 }, { code: 'coachs', compte: 2, limite: 1 }, { code: 'formules', compte: 3, types: ['subscription'] },
], message: 'technique' };

describe('planRefusCode', () => {
  it('reconnaît PLAN_DESCENTE et PLAN_LIMITE (23514 + préfixe du message)', () => {
    expect(planRefusCode({ code: '23514', message: 'PLAN_DESCENTE: x' })).toBe('PLAN_DESCENTE');
    expect(planRefusCode({ code: '23514', message: 'PLAN_LIMITE: x' })).toBe('PLAN_LIMITE');
  });
  it('rien d’autre n’est un refus de plan', () => {
    expect(planRefusCode(null)).toBeNull();
    expect(planRefusCode({ code: '23514', message: 'violates check constraint' })).toBeNull();
    expect(planRefusCode({ code: '42501', message: 'PLAN_DESCENTE: x' })).toBeNull();
    expect(planRefusCode({ code: '23514', message: 'erreur PLAN_DESCENTE: x' })).toBeNull();
    expect(planRefusCode({ code: '23514' })).toBeNull();
  });
});

describe('parseDescenteRefus', () => {
  it('objet ou texte JSON : plan visé et blocages connus seulement', () => {
    const attendu = { code: 'PLAN_DESCENTE', plan_cible: 'coach', blocages: REFUS.blocages };
    expect(parseDescenteRefus(REFUS)).toEqual(attendu);
    expect(parseDescenteRefus(JSON.stringify(REFUS))).toEqual(attendu);
    expect(parseDescenteRefus({ ...REFUS, blocages: [{ code: 'inconnu', compte: 1 }, { code: 'athletes', compte: 'x' }, null, REFUS.blocages[0]] })!.blocages).toEqual([REFUS.blocages[0]]);
  });
  it('NULL de la base (pas de blocage), texte illisible, autre code, plan inconnu : null', () => {
    expect(parseDescenteRefus(null)).toBeNull();
    expect(parseDescenteRefus('pas du json')).toBeNull();
    expect(parseDescenteRefus({ ...REFUS, code: 'PLAN_LIMITE' })).toBeNull();
    expect(parseDescenteRefus({ ...REFUS, plan_cible: 'complete' })).toBeNull();
    expect(parseDescenteRefus({ ...REFUS, blocages: 'x' })).toBeNull();
  });
  it('porté par le DETAIL d’une erreur d’écriture', () => {
    expect(descenteRefusFromError({ code: '23514', message: 'PLAN_DESCENTE: x', details: JSON.stringify(REFUS) })!.blocages).toHaveLength(3);
    expect(descenteRefusFromError({ code: '23514', message: 'PLAN_LIMITE: x', details: JSON.stringify(REFUS) })).toBeNull();
    expect(descenteRefusFromError({ code: '23514', message: 'PLAN_DESCENTE: x' })).toBeNull();
  });
});

describe('messages en clair', () => {
  it('chaque blocage, singulier et pluriel', () => {
    expect(blocageEnClair({ code: 'athletes', compte: 42, limite: 30 })).toBe('42 athlètes actifs (30 au plus)');
    expect(blocageEnClair({ code: 'athletes', compte: 1 })).toBe('1 athlète actif');
    expect(blocageEnClair({ code: 'coachs', compte: 2, limite: 1 })).toBe('2 coachs (1 au plus)');
    expect(blocageEnClair({ code: 'cogerants', compte: 1 })).toBe('1 co-gérant');
    expect(blocageEnClair({ code: 'cogerants', compte: 2, limite: 0 })).toBe('2 co-gérants');
    expect(blocageEnClair({ code: 'formules', compte: 3 })).toBe('3 formules actives');
    expect(blocageEnClair({ code: 'tournois', compte: 1 })).toBe('1 tournoi en cours');
  });
  it('bandeau de la maquette (282:1657) : titre au plan visé, liste rendue par la base', () => {
    expect(descenteRefuseeMessage(parseDescenteRefus(REFUS)!)).toEqual({
      title: 'Tu ne peux pas descendre au plan Coach pour l’instant',
      body: 'Ta box dépasse ce plan : 42 athlètes actifs (30 au plus), 2 coachs (1 au plus), 3 formules actives. Règle ces points, puis réessaie.',
    });
    expect(descenteRefuseeMessage({ code: 'PLAN_DESCENTE', plan_cible: 'coach_plus', blocages: [] })).toEqual({
      title: 'Tu ne peux pas descendre au plan Coach+ pour l’instant',
      body: 'Ta box dépasse ce plan. Règle ces points, puis réessaie.',
    });
  });
  it('message de repli, jamais le texte technique', () => {
    expect(planRefusMessage('PLAN_DESCENTE')).toBe('Ta box dépasse le plan visé : le changement n’a pas été fait.');
    expect(planRefusMessage('PLAN_LIMITE')).toBe('Ce changement n’est pas inclus dans le plan de ta box.');
  });
});
