import * as React from 'react';
import { redirect } from 'next/navigation';
import AuthLayout from '@/app/(auth)/layout';
import { createServiceClient } from '@/lib/supabase/server';
import { compteInvitable } from '@/lib/ownerInvitation';
import InvitationGerantScreen from './InvitationGerantScreen';

export const dynamic = 'force-dynamic';

/**
 * Lien de l'e-mail d'invitation d'un gérant (#518), public : `?u=<compte>&t=<jeton>`.
 *
 * Aucun effet sur un GET : le jeton est vérifié en lecture seule, puis la page
 * n'affiche qu'un bouton. Un scanner de liens qui suit ce lien ne fait donc
 * rien. Refus : la page de mot de passe affiche le message d'invitation, sans
 * donnée du compte dans l'URL.
 */
export default async function InvitationGerantPage({
  searchParams,
}: {
  searchParams: Promise<{ u?: string | string[]; t?: string | string[] }>;
}) {
  const sp = await searchParams;
  const userId = typeof sp.u === 'string' ? sp.u : '';
  const jeton = typeof sp.t === 'string' ? sp.t : '';
  const compte = await compteInvitable(createServiceClient() as any, userId, jeton);
  if (!compte) redirect('/update-password?error=invitation');
  return (
    <AuthLayout>
      <InvitationGerantScreen userId={userId} jeton={jeton} />
    </AuthLayout>
  );
}
