import { Suspense } from 'react';
import { OFFRES_PUBLIQUES } from '@/lib/plans';
import OnboardingPage from './OnboardingPage';

// Page serveur : lit OFFRES_PUBLIQUES (VERCEL_ENV) et la passe au tunnel. En
// production, le tunnel ignore ?plan= et crée une box Box, comme avant (#482 lot 7b).
export default function Page() {
  return (
    <Suspense>
      <OnboardingPage offres={OFFRES_PUBLIQUES} />
    </Suspense>
  );
}
