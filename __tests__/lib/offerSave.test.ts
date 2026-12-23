import { readFileSync } from 'fs';
import {
  OFFER_SAVE_INITIAL, OFFER_SAVE_REFUSED, OfferSaveState, runOfferSave, saveFailed, saveStarted, saveSucceeded, showsSaved,
} from '@/lib/offerSave';

type Form = { title: string };
const form: Form = { title: 'Cycle Démo' };
const initial: OfferSaveState<Form> = OFFER_SAVE_INITIAL;

describe('message « Enregistré »', () => {
  it('absent à l\'ouverture, affiché après une réussite', () => {
    expect(showsSaved(initial, form)).toBe(false);
    expect(showsSaved(saveSucceeded(form), form)).toBe(true);
  });
  it('effacé dès qu\'un champ change, même pour y remettre la même valeur', () => {
    expect(showsSaved(saveSucceeded(form), { ...form, title: 'Autre' })).toBe(false);
    expect(showsSaved(saveSucceeded(form), { ...form })).toBe(false);
  });
  it('effacé, comme l\'erreur, quand un nouvel enregistrement démarre', () => {
    expect(showsSaved(saveStarted(saveSucceeded(form)), form)).toBe(false);
    expect(saveStarted(saveFailed(initial, 'Titre requis')).error).toBeNull();
  });
  it('jamais en même temps qu\'une erreur', () => {
    const failed = saveFailed(saveSucceeded(form), 'Titre requis');
    expect(failed.error).toBe('Titre requis');
    expect(showsSaved(failed, form)).toBe(false);
    expect(saveSucceeded(form).error).toBeNull();
  });
});

describe('rechargement de la liste à la fermeture', () => {
  it('seulement après une réussite', () => {
    expect(initial.reloadOnClose).toBe(false);
    expect(saveStarted(initial).reloadOnClose).toBe(false);
    expect(saveFailed(initial, 'refus').reloadOnClose).toBe(false);
    expect(saveSucceeded(form).reloadOnClose).toBe(true);
  });
  it('gardé si un enregistrement suivant échoue', () => {
    expect(saveFailed(saveStarted(saveSucceeded(form)), 'refus').reloadOnClose).toBe(true);
  });
});

describe('runOfferSave', () => {
  it('rend l\'offre écrite', async () => {
    expect(await runOfferSave(async () => ({ data: [{ id: 'o1' }], error: null }))).toEqual({ id: 'o1' });
  });
  it('zéro ligne = refus', async () => {
    expect(await runOfferSave(async () => ({ data: [], error: null }))).toEqual({ error: OFFER_SAVE_REFUSED });
    expect(await runOfferSave(async () => ({ data: null, error: null }))).toEqual({ error: OFFER_SAVE_REFUSED });
  });
  it('garde le message de la base', async () => {
    expect(await runOfferSave(async () => ({ data: null, error: { message: 'refus RLS' } }))).toEqual({ error: 'refus RLS' });
  });
  it('une exception devient une erreur', async () => {
    expect(await runOfferSave(async () => { throw new Error('réseau coupé'); })).toEqual({ error: 'réseau coupé' });
  });
});

// Jest tourne en node, sans rendu : le branchement de la fenêtre se vérifie sur la source.
describe('branchement dans OfferEditor', () => {
  const src = readFileSync('components/marketplace/MarketplaceWorkspace.tsx', 'utf8');
  const editor = src.slice(src.indexOf('function OfferEditor('));
  it('la mise à jour demande les lignes touchées et n\'écrit pas la box éditrice', () => {
    expect(editor).toContain(".update({ ...payload, publisher_box_id: undefined }).eq('id', offerId).select('id')");
  });
  it('la croix et le fond ferment par le même chemin, et la liste n\'est relue que là', () => {
    expect(editor.match(/onClick=\{close\}/g)).toHaveLength(2);
    expect(editor).toContain('onClose(save.reloadOnClose)');
    expect(src).toContain('onClose={(changed) => { setEditing(null); if (changed) onChanged(); }}');
    expect(src).not.toContain('onSaved');
  });
  it('la zone status est toujours dans la page', () => {
    expect(editor).toMatch(/^ {10}<p role="status"/m);
  });
});
