import { OFFRES_PUBLIQUES } from '@/lib/plans';
import PricingPage from './PricingPage';
// Cartes des trois offres : règles bornées à `.athlex-landing`.
import '../landing/landing.css';

// Page serveur : seule à lire OFFRES_PUBLIQUES (VERCEL_ENV), qu'elle passe à
// la page client. En production, l'ancienne page publique (#482 lot 7).
export default function Page() {
  return <PricingPage offres={OFFRES_PUBLIQUES} />;
}
