import { OFFRES_PUBLIQUES } from '@/lib/plans';
import SignupChoice from './SignupChoice';

// Page serveur : lit OFFRES_PUBLIQUES (VERCEL_ENV). En production, les deux
// entrées d'avant ; ailleurs, les trois entrées du lot 7b (#482).
export default function Page() {
  return <SignupChoice offres={OFFRES_PUBLIQUES} />;
}
