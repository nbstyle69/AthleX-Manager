'use client';

import { useState } from 'react';
import { Crown, Zap } from 'lucide-react';
import { LandingHeader } from '@/components/landing/header';
import { useLanguage } from '@/components/language-provider';
import { PlanCards } from '@/components/landing-gym/plan-cards';
import { translations } from '@/data/landing';

/**
 * /pricing, les trois offres (#482 lot 7, maquettes 274:1957 et 274:2116).
 * Affichée seulement si OFFRES_PUBLIQUES (hors production). Les cartes sont
 * celles de la landing, sous `.athlex-landing` (app/landing/landing.css).
 */
export default function OffresPricing() {
  const { lang } = useLanguage();
  const t = translations[lang];
  const o = t.offres;
  const page = o.page;
  const [annual, setAnnual] = useState(false);

  const tab = (selected: boolean) =>
    `inline-flex items-center gap-2 px-5 py-2.5 rounded-ax-control text-sm font-bold transition-colors ${
      selected ? 'bg-ax-text text-ax-background' : 'text-ax-text-muted hover:text-ax-text'
    }`;

  return (
    <div className="min-h-screen bg-ax-background text-ax-text font-sans antialiased">
      <LandingHeader />

      <section className="pt-16 pb-6 px-6 text-center flex flex-col items-center">
        <div className="inline-flex items-center gap-2 bg-ax-hover border border-ax-border rounded-full px-4 py-1.5 text-[11px] font-extrabold uppercase tracking-[1.1px] text-ax-text mb-6">
          <Crown size={11} aria-hidden="true" /> {page.badge}
        </div>
        <h1 className="text-4xl md:text-6xl md:leading-[60px] font-black tracking-[-1px] mb-4">
          {page.titleLine1}<br />{page.titleLine2}
        </h1>
        <p className="text-lg leading-7 text-ax-text-secondary max-w-xl">{page.subtitle}</p>
      </section>

      <div className="flex justify-center pt-4 pb-10 px-6">
        <div role="group" aria-label={t.pricing.billing} className="bg-ax-surface border border-ax-border rounded-ax-card p-1.5 flex gap-1">
          <button type="button" aria-pressed={!annual} onClick={() => setAnnual(false)} className={tab(!annual)}>
            {t.pricing.monthly}
          </button>
          <button type="button" aria-pressed={annual} onClick={() => setAnnual(true)} className={tab(annual)}>
            {t.pricing.annually}
            <span className="text-[10px] leading-[14px] font-extrabold bg-ax-success-soft text-ax-success rounded-[3px] px-1.5 py-0.5">
              {o.discount}
            </span>
          </button>
        </div>
      </div>

      {/* Racine de landing.css pour les cartes seulement : ses remises à zéro
          (liens, boutons) ne touchent ni l'en-tête ni la bascule. */}
      <section className="athlex-landing px-6 pb-20">
        <PlanCards locale={lang} annual={annual} />
      </section>

      <section className="px-6 pb-20">
        <div className="max-w-lg mx-auto space-y-4">
          <h2 className="text-xl font-black text-center pb-2">{page.faqTitle}</h2>
          {page.faq.map(({ question, answer }) => (
            <div key={question} className="bg-ax-surface border border-ax-border rounded-ax-control p-5 space-y-2">
              <p className="text-sm font-bold text-ax-text">{question}</p>
              <p className="text-sm text-ax-text-muted">{answer}</p>
            </div>
          ))}
        </div>
      </section>

      <footer className="border-t border-ax-border bg-ax-background py-8 px-6">
        <div className="flex flex-col md:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-ax-control bg-ax-hover flex items-center justify-center">
              <Zap size={13} className="text-ax-text" aria-hidden="true" />
            </div>
            <span className="text-sm font-black">AthleX</span>
          </div>
          <p className="text-[11px] text-ax-text-muted">{page.rights}</p>
        </div>
      </footer>
    </div>
  );
}
