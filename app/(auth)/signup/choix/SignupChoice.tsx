'use client';

import Link from 'next/link';
import { ArrowLeft, Dumbbell, Building2, ChevronRight } from 'lucide-react';
import { useLanguage } from '@/components/language-provider';
import { translations } from '@/data/landing';
import { onboardingHref } from '@/lib/plans';

/**
 * « Crée ton compte » depuis la connexion. `offres` (OFFRES_PUBLIQUES, lue par
 * la page serveur) : trois entrées, coach et box avec leur plan présélectionné
 * (#482 lot 7b, maquettes 274:2266 et 274:2301). Sinon (production) : les deux
 * entrées d'avant, inchangées.
 */
export default function SignupChoicePage({ offres }: { offres: boolean }) {
  const { t, lang } = useLanguage();
  const c = t.funnel.signupChoice;
  const s = translations[lang].offres.signup;
  const cards = offres
    ? [
        { href: '/signup', icon: Dumbbell, title: s.athleteTitle, desc: s.athleteDesc },
        { href: onboardingHref('coach'), icon: Building2, title: s.coachTitle, desc: s.coachDesc },
        { href: onboardingHref('box'), icon: Building2, title: s.boxTitle, desc: s.boxDesc },
      ]
    : [
        { href: '/signup', icon: Dumbbell, title: c.athleteTitle, desc: c.athleteDesc },
        { href: '/pricing/onboarding', icon: Building2, title: c.ownerTitle, desc: c.ownerDesc },
      ];

  return (
    <div className="w-full max-w-md mx-auto px-4">
      <Link
        href="/login"
        className="inline-flex items-center gap-2 text-sm text-ax-text-secondary hover:text-ax-text transition-colors mb-6"
      >
        <ArrowLeft size={16} />
        {t.funnel.common.backLogin}
      </Link>

      <div className="flex flex-col items-center mb-10 gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo.png" alt="AthleX" width={96} height={96} className="w-24 h-24 object-contain" />
        <p className="text-sm text-ax-text-secondary font-medium">{offres ? s.subtitle : c.subtitle}</p>
      </div>

      <div className="space-y-3">
        {cards.map(({ href, icon: Icon, title, desc }) => (
          <Link
            key={href}
            href={href}
            className="group flex items-center gap-4 bg-ax-surface border border-ax-border rounded-ax-card p-5 hover:border-ax-input-border transition-colors"
          >
            <div className="w-12 h-12 rounded-ax-control bg-ax-hover flex items-center justify-center shrink-0">
              <Icon size={22} className="text-ax-text" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-base font-bold text-ax-text">{title}</p>
              <p className="text-sm text-ax-text-secondary mt-0.5">{desc}</p>
            </div>
            <ChevronRight size={18} className="text-ax-text-muted group-hover:text-ax-text transition-colors shrink-0" />
          </Link>
        ))}
      </div>
    </div>
  );
}
