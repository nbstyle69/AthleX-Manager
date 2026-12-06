import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { getServerUser } from '@/lib/supabase/server';
import { OFFRES_PUBLIQUES, creerMaBoxHref, planDemande } from '@/lib/plans';
import OnboardingPage from './OnboardingPage';

// Page serveur : lit OFFRES_PUBLIQUES (VERCEL_ENV) et la passe au tunnel. En
// production, le tunnel ignore ?plan= et crée une box Box, comme avant (#482 lot 7b).
// Avec les offres, une session active ne voit pas le tunnel de création de
// compte : elle part droit à « Créer ma box » avec son plan (absent ou inconnu
// → box). Session lue comme partout (getServerUser) ; en production, pas lue.
export default async function Page({ searchParams }: { searchParams: Promise<{ plan?: string | string[] }> }) {
  if (OFFRES_PUBLIQUES && (await getServerUser())) {
    redirect(creerMaBoxHref(planDemande((await searchParams).plan)));
  }
  return (
    <Suspense>
      <OnboardingPage offres={OFFRES_PUBLIQUES} />
    </Suspense>
  );
}
