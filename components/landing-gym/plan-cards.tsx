import { ArrowRight } from "lucide-react";
import { translations, type Locale } from "@/data/landing";
import { PLAN_IDS, PLANS, monthlyDisplayEuros, onboardingHref, type PlanId } from "@/lib/plans";
import { CheckList } from "./sections";

/** Carte mise en avant (bordure menthe, pastille, bouton principal). */
const POPULAR: PlanId = "box";

/**
 * Les trois offres (#482 lot 7) : noms et prix lus dans lib/plans.ts, textes
 * dans data/landing.ts. Commun à la landing et à /pricing, sous `.athlex-landing`.
 * Ordre Coach, Coach+, Box ; en mobile Box, Coach+, Coach (landing.css).
 */
export function PlanCards({ locale, annual }: { locale: Locale; annual: boolean }) {
  const t = translations[locale];
  const o = t.offres;
  return (
    <div className="pricing-grid pricing-grid-3">
      {PLAN_IDS.map((id) => {
        const popular = id === POPULAR;
        return (
          <article
            key={id}
            data-plan={id}
            className={`card price-card plan-${id} ${popular ? "popular-plan" : ""}`}
          >
            <div className="plan-name">
              <h3 className="font-display">{PLANS[id].label}</h3>
              {popular && <span className="popular-badge">{t.pricing.popular}</span>}
            </div>
            <p className="plan-description">{o.descriptions[id]}</p>
            <div className="plan-price">
              <strong className="font-display">
                {monthlyDisplayEuros(id, annual ? "annual" : "monthly")} €
              </strong>
              <span>
                {o.perMonth}
                {annual && <small>{t.pricing.annualNote}</small>}
              </span>
            </div>
            <a
              className={`button ${popular ? "button-primary" : "button-secondary"}`}
              href={onboardingHref(id)}
            >
              {t.common.trial}
              {popular && <ArrowRight size={16} aria-hidden="true" />}
            </a>
            <CheckList items={o.features[id]} />
          </article>
        );
      })}
    </div>
  );
}
