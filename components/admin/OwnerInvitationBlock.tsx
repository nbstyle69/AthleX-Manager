'use client';

import { useState } from 'react';
import { Mail } from 'lucide-react';
import { Button } from '@/components/ui/button';

/**
 * Fiche d'une box, carte Propriétaire : le gérant invité n'est jamais venu.
 * Un nouveau lien part à chaque clic (l'ancien reste valable jusqu'à son expiration).
 */
export default function OwnerInvitationBlock({ boxId }: { boxId: string }) {
  const [etat, setEtat] = useState<'repos' | 'envoi' | 'envoyee'>('repos');
  const [erreur, setErreur] = useState('');

  async function renvoyer() {
    setEtat('envoi');
    setErreur('');
    const res = await fetch(`/api/admin/boxes/${boxId}/invitation`, { method: 'POST' }).catch(() => null);
    if (res?.ok) { setEtat('envoyee'); return; }
    const json = await res?.json().catch(() => null);
    setErreur(json?.error ?? 'L’e-mail d’invitation n’est pas parti. Réessaie plus tard.');
    setEtat('repos');
  }

  return (
    <div data-testid="invitation-gerant" className="mt-4 pt-4 border-t border-ax-border space-y-2">
      <span className="inline-flex items-center gap-1 text-[10px] font-bold text-ax-warning bg-ax-warning-soft px-2 py-0.5 rounded-ax-badge">
        <Mail size={10} /> Invitation envoyée, compte pas encore activé
      </span>
      <div>
        <Button variant="ax-outline" onClick={renvoyer} disabled={etat === 'envoi'}>
          {etat === 'envoi' ? 'Envoi…' : 'Renvoyer l’invitation'}
        </Button>
      </div>
      {etat === 'envoyee' && <p className="text-xs text-ax-success">Nouvelle invitation envoyée.</p>}
      {erreur && <p className="text-xs text-ax-danger">{erreur}</p>}
    </div>
  );
}
