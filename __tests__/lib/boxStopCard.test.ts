// Carte « Abonnement AthleX » de la fiche box /admin (#501) : textes validés
// (plan de #501) et case « Prévenir le gérant par e-mail ».

import fs from 'fs';
import path from 'path';
import {
  adherentsAArreterText, adherentsAReprendreText, adherentsRestantsText, stopDialogLines, stopHistoryLine, stopStateText, stopSuccessText,
} from '@/lib/boxStopText';
import { STOP_MESSAGES, type BoxStopState } from '@/lib/boxStop';

const etat = (plus: Partial<BoxStopState> = {}): BoxStopState => ({
  abonnement: 'stripe', plan: 'coach_plus', status: 'active', period_end: '2027-01-15T10:00:00.000Z', impaye: false,
  programme: null, descente: null, echeancier_etranger: false, remise_percent: null, archive: null, historique: [],
  adherents: { a_arreter: 0, impayes: 0, restants: null, a_reprendre: 0 }, ...plus,
});

describe('état de la carte', () => {
  it.each([
    [etat(), 'Abonnement Coach+, prochaine échéance le 15 janvier 2027.'],
    [etat({ impaye: true }), 'Abonnement Coach+ en impayé.'],
    [etat({ programme: { par: 'athlex', at: '2027-01-15T10:00:00.000Z', auteur: 'nab' } }), 'Arrêt programmé le 15 janvier 2027 par nab.'],
    [etat({ programme: { par: 'gerant', at: '2027-01-15T10:00:00.000Z', auteur: null } }), 'Résiliation programmée par le gérant le 15 janvier 2027.'],
    [etat({ abonnement: 'aucun' }), 'Cette box n’a pas d’abonnement Stripe à arrêter.'],
    [etat({ abonnement: 'offert' }), 'Cette box est offerte : elle n’a pas d’abonnement à arrêter.'],
  ])('%#', (s, texte) => expect(stopStateText(s)).toBe(texte));
});

describe('fenêtre d’arrêt', () => {
  it('la ligne « Le gérant est prévenu par e-mail. » suit la case', () => {
    expect(stopDialogLines(etat(), 'period_end', true)).toEqual([AUCUN, 'Le gérant est prévenu par e-mail.']);
    expect(stopDialogLines(etat(), 'period_end', false)).toEqual([AUCUN]);
  });
  it('descente annulée ; remise retirée en arrêt immédiat seulement', () => {
    const s = etat({ descente: 'coach', remise_percent: 30 });
    expect(stopDialogLines(s, 'period_end', false)).toEqual(['Sa descente vers Coach est annulée.', AUCUN]);
    expect(stopDialogLines(s, 'now', true)).toEqual(['Sa descente vers Coach est annulée.', 'Sa remise de 30 % est retirée.', AUCUN, 'Le gérant est prévenu par e-mail.']);
  });
});

// #501 : les adhérents, en nombres seulement, aucun nom.
const AUCUN = 'Aucun abonnement d’adhérent en ligne à arrêter. Les adhérents au comptoir ne sont pas touchés.';
const adh = (plus: Partial<BoxStopState['adherents']>) => ({ a_arreter: 0, impayes: 0, restants: null, a_reprendre: 0, ...plus });
describe('adhérents', () => {
  it.each([
    [adh({ a_arreter: 1 }), '1 abonnement d’adhérent en ligne sera arrêté à la fin de sa période. Les adhérents au comptoir ne sont pas touchés.'],
    [adh({ a_arreter: 3 }), '3 abonnements d’adhérents en ligne seront arrêtés à la fin de leur période. Les adhérents au comptoir ne sont pas touchés.'],
    [adh({ a_arreter: 3, impayes: 1 }), '3 abonnements d’adhérents en ligne seront arrêtés à la fin de leur période (1 en impayé : tout de suite). Les adhérents au comptoir ne sont pas touchés.'],
  ])('fenêtre d’arrêt %#', (a, texte) => expect(adherentsAArreterText(a)).toBe(texte));

  it('fenêtre d’annulation : ceux qui reprennent, et ce qui n’est pas rétabli', () => {
    expect(adherentsAReprendreText(adh({}))).toBeNull();
    expect(adherentsAReprendreText(adh({ a_reprendre: 2 })))
      .toBe('2 abonnements d’adhérents arrêtés avec la box reprendront. Engagement et changement de formule ne sont pas rétablis.');
  });

  it('carte : ce qui reste à arrêter', () => {
    expect(adherentsRestantsText(adh({}))).toBeNull();
    expect(adherentsRestantsText(adh({ restants: { mode: 'now', nombre: 1 } }))).toBe('1 abonnement d’adhérent en ligne reste à arrêter.');
    expect(adherentsRestantsText(adh({ restants: { mode: 'period_end', nombre: 4 } }))).toBe('4 abonnements d’adhérents en ligne restent à arrêter.');
  });

  it('historique : adhérents arrêtés, puis repris et non repris après annulation (aucun nom)', () => {
    const l = {
      rang: 1, mode: 'period_end' as const, effective_at: '2027-01-15T10:00:00.000Z', created_at: '2026-12-03T10:00:00.000Z', auteur: 'nab',
      applique: true, gerant_prevenu: true, canceled_at: null, annule_par: null, annulation_prevenue: false, adherents: { arretes: 3, repris: 0 },
    };
    expect(stopHistoryLine(l)).toBe('Fin de période, le 15 janv. 2027 — posé le 3 déc. 2026 par nab, gérant prévenu ; adhérents : 3 arrêtés');
    expect(stopHistoryLine({ ...l, canceled_at: '2026-12-04T10:00:00.000Z', annule_par: 'nab', annulation_prevenue: true, adherents: { arretes: 3, repris: 2 } }))
      .toBe('Fin de période, le 15 janv. 2027 — posé le 3 déc. 2026 par nab, gérant prévenu ; annulé le 4 déc. 2026 par nab, gérant prévenu ; adhérents : 3 arrêtés, 2 repris, 1 non repris');
  });

  it('résultat d’une annulation : repris, non repris, en échec', () => {
    expect(stopSuccessText({ mode: 'annulation', effective_at: null, email: 'envoye', adherents: { traites: 2, echecs: 0, non_repris: 1 } }))
      .toBe('Arrêt annulé : l’abonnement continue. Abonnements d’adhérents : 2 repris, 1 non repris, 0 en échec.');
  });

  it('résultat : nombre arrêtés (ou repris) et nombre en échec', () => {
    expect(stopSuccessText({ mode: 'period_end', effective_at: '2027-01-15T10:00:00.000Z', email: 'envoye', adherents: { traites: 3, echecs: 1 } }))
      .toBe('Arrêt programmé le 15 janvier 2027. Abonnements d’adhérents : 3 arrêtés, 1 en échec.');
    expect(stopSuccessText({ mode: 'now', effective_at: 'x', email: 'non_parti', adherents: { traites: 1, echecs: 0 } }))
      .toBe('Abonnement arrêté. Abonnements d’adhérents : 1 arrêté, 0 en échec. L’e-mail au gérant n’est pas parti.');
    expect(stopSuccessText({ mode: 'annulation', effective_at: null, email: 'envoye', adherents: { traites: 2, echecs: 0 } }))
      .toBe('Arrêt annulé : l’abonnement continue. Abonnements d’adhérents : 2 repris, 0 non repris, 0 en échec.');
  });
});

describe('réussites', () => {
  it.each([
    [{ mode: 'period_end', effective_at: '2027-01-15T10:00:00.000Z', email: 'envoye' }, 'Arrêt programmé le 15 janvier 2027.'],
    [{ mode: 'now', effective_at: 'x', email: 'non_demande' }, 'Abonnement arrêté.'],
    [{ mode: 'annulation', effective_at: null, email: 'envoye' }, 'Arrêt annulé : l’abonnement continue.'],
    [{ mode: 'now', effective_at: 'x', email: 'non_parti' }, 'Abonnement arrêté. L’e-mail au gérant n’est pas parti.'],
  ] as const)('%#', (r, texte) => expect(stopSuccessText(r)).toBe(texte));
});

it('historique : le journal garde si le gérant a été prévenu', () => {
  expect(stopHistoryLine({
    rang: 1, mode: 'period_end', effective_at: '2027-01-15T10:00:00.000Z', created_at: '2026-12-03T10:00:00.000Z', auteur: 'nab',
    applique: true, gerant_prevenu: false, canceled_at: '2026-12-04T10:00:00.000Z', annule_par: 'nab', annulation_prevenue: true, adherents: null,
  })).toBe('Fin de période, le 15 janv. 2027 — posé le 3 déc. 2026 par nab, gérant non prévenu ; annulé le 4 déc. 2026 par nab, gérant prévenu');
});

it('refus, au mot près', () => {
  expect(STOP_MESSAGES).toEqual({
    BOX_INTROUVABLE: 'Box introuvable.',
    BOX_OFFERTE: 'Cette box est offerte : elle n’a pas d’abonnement à arrêter.',
    SANS_ABONNEMENT: 'Cette box n’a pas d’abonnement Stripe à arrêter.',
    DEJA_ARRETE: 'Cet abonnement est déjà arrêté.',
    DEJA_PROGRAMME: 'L’arrêt de cet abonnement est déjà programmé le {date}.',
    IMPAYE_IMMEDIAT: 'Cet abonnement est en impayé : il ne peut être arrêté qu’immédiatement.',
    BOX_ARCHIVEE: 'Cette box est archivée : son abonnement est déjà arrêté.',
    BOX_ARCHIVAGE_PROGRAMME: 'L’archivage de cette box est programmé : son abonnement s’arrête avec lui.',
    ECHEANCIER_ETRANGER: 'Cet abonnement suit un échéancier Stripe qui n’est pas le nôtre. Règle-le dans Stripe.',
    AUCUN_ARRET: 'Aucun arrêt programmé par AthleX à annuler.',
  });
});

it('écran : carte au-dessus de « Box offerte », case cochée par défaut, envoyée au serveur', () => {
  const lire = (...p: string[]) => fs.readFileSync(path.join(__dirname, '..', '..', ...p), 'utf8');
  const bloc = lire('components', 'admin', 'BoxDiscountBlock.tsx');
  expect(bloc.indexOf('<BoxStopCard')).toBeGreaterThan(0);
  expect(bloc.indexOf('<BoxStopCard')).toBeLessThan(bloc.indexOf('data-testid="carte-box-offerte"'));
  const carte = lire('components', 'admin', 'BoxStopCard.tsx');
  for (const t of ['Abonnement AthleX', 'Arrêter l’abonnement de cette box ?', 'Annuler l’arrêt ?', 'Prévenir le gérant par e-mail',
    'La box garde son accès jusque-là. Aucun prélèvement ensuite.', 'L’accès est coupé tout de suite. Aucun remboursement de la période en cours.',
    'L’abonnement continue et sera prélevé le']) expect(carte).toContain(t);
  expect(carte).toContain('const [prevenir, setPrevenir] = useState(true);');
  expect(carte).toContain("{ action: 'arreter', mode, prevenir }");
  expect(carte).toContain("{ action: 'annuler', prevenir }");
  // Second clic (« Réessayer ») : les adhérents restants seulement, jamais d'e-mail au gérant.
  expect(carte).toContain("{ action: 'arreter', mode: s.adherents.restants.mode, prevenir: false }");
});
