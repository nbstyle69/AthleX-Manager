'use client';

import { useLanguage } from '@/components/language-provider';
import { Button } from '@/components/ui/button';

/** Route qui reçoit le bouton : c'est elle seule qui agit (#518). */
export const INVITATION_POST = '/api/auth/invitation-gerant';

/**
 * Écran du lien d'invitation d'un gérant : un bouton, rien d'autre. Le jeton
 * a été vérifié par la page ; le POST le revérifie avant tout effet.
 */
export default function InvitationGerantScreen({ userId, jeton }: { userId: string; jeton: string }) {
  const { t } = useLanguage();
  const i = t.funnel.invitationGerant;
  return (
    <div className="w-full max-w-sm mx-auto px-4">
      <div className="flex flex-col items-center mb-10 gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo.png" alt="AthleX" width={96} height={96} className="w-24 h-24 object-contain" />
        <p className="text-sm text-ax-text-secondary font-medium">{i.header}</p>
      </div>
      <div className="bg-ax-surface rounded-ax-card border border-ax-border p-8">
        <h1 className="text-lg font-bold text-ax-text mb-3">{i.title}</h1>
        <p className="text-sm text-ax-text-secondary mb-6">{i.body}</p>
        <form method="post" action={INVITATION_POST}>
          <input type="hidden" name="u" value={userId} />
          <input type="hidden" name="t" value={jeton} />
          <Button type="submit" variant="ax-white" className="w-full">{i.submit}</Button>
        </form>
      </div>
    </div>
  );
}
