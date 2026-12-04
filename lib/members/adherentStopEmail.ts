import { bonjour, fullDate, memberFirstName } from '@/lib/members/stopMembership';
import type { Profil, Raison } from '@/lib/members/adherentStop';

/**
 * E-mail à l'adhérent qui a arrêté lui-même son abonnement (athlex-app #673).
 * Français seul : aucun e-mail du Manager ne lit encore la langue du profil.
 * Date en heure de Paris (`fullDate`, comme les autres e-mails d'arrêt).
 */
export function textesArretAdherent(o: { raison: Raison; boxName: string; fin: string | null; profil: Profil | null }) {
  const { raison, boxName, fin, profil } = o;
  const date = fin ? `le ${fullDate(fin)}` : 'à la fin de la période payée';
  const apres = fin ? `après le ${fullDate(fin)}` : 'après cette date';
  const subject = `Ton abonnement à ${boxName} prendra fin ${date}`;
  const salut = bonjour(memberFirstName(profil));
  const bodyText = raison === 'leave_box'
    ? `${salut} ton départ de ${boxName} est bien enregistré : ton abonnement prendra fin ${date}. Tu gardes l'accès à ta box jusqu'à cette date incluse. Aucun prélèvement n'aura lieu ${apres}.\n\nPour toute question, réponds simplement à cet e-mail : il arrive directement à ${boxName}.`
    : `${salut} ta demande de suppression de compte est bien enregistrée : ton compte AthleX est supprimé tout de suite, et ton abonnement à ${boxName} prendra fin ${date}. Aucun prélèvement n'aura lieu ${apres}.\n\nPour toute question sur ton abonnement, réponds à cet e-mail : il arrive directement à ${boxName}.`;
  return { subject, bodyText };
}
