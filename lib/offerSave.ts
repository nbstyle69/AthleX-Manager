import { messageErreur } from '@/lib/erreurs';

/**
 * Enregistrement d'une offre Marketplace (#552). Sans DOM, testable sous Jest.
 *
 * « Enregistré » n'est pas un drapeau à éteindre : il s'affiche tant que le
 * formulaire à l'écran est celui qui a été enregistré. Chaque saisie crée un
 * nouvel objet formulaire, donc le message tombe de lui-même — y compris pour
 * une saisie faite pendant l'enregistrement.
 */
export const OFFER_SAVE_REFUSED = 'Enregistrement refusé : recharge la page et réessaie.';

export interface OfferSaveState<F> {
  error: string | null;
  /** Le formulaire enregistré, à l'identité près. */
  savedForm: F | null;
  /** Un enregistrement a réussi depuis l'ouverture : la liste est à relire à la fermeture. */
  reloadOnClose: boolean;
}

export const OFFER_SAVE_INITIAL = { error: null, savedForm: null, reloadOnClose: false };

export function saveStarted<F>(s: OfferSaveState<F>): OfferSaveState<F> {
  return { ...s, error: null, savedForm: null };
}

export function saveFailed<F>(s: OfferSaveState<F>, error: string): OfferSaveState<F> {
  return { ...s, error, savedForm: null };
}

export function saveSucceeded<F>(form: F): OfferSaveState<F> {
  return { error: null, savedForm: form, reloadOnClose: true };
}

export function showsSaved<F>(s: OfferSaveState<F>, form: F): boolean {
  return s.savedForm === form;
}

interface WriteResponse { data: { id: string }[] | null; error: { message: string } | null }

/**
 * Lance l'écriture et rend l'offre écrite ou l'erreur à afficher, jamais une
 * exception. Aucune ligne rendue = rien d'écrit (offre supprimée, droit perdu) :
 * PostgREST ne le signale pas comme une erreur.
 */
export async function runOfferSave(
  write: () => Promise<WriteResponse>,
): Promise<{ id: string } | { error: string }> {
  try {
    const { data, error } = await write();
    if (error) return { error: error.message };
    return data?.length ? { id: data[0].id } : { error: OFFER_SAVE_REFUSED };
  } catch (e) {
    return { error: messageErreur(e) };
  }
}
