'use client';

import { useEffect, useState } from 'react';
import { Check, ChevronRight, CreditCard, Crown, Zap } from 'lucide-react';
import { LandingHeader } from '@/components/landing/header';
import { useLanguage } from '@/components/language-provider';
import { useConfirmDialog } from '@/components/ui/confirm-dialog';
import { Button } from '@/components/ui/button';
import { entryRefusalFrom, entryRefusalInfo } from '@/lib/entryRefusalView';
import { PLANS, annualBilledEuros, isPlanId, monthlyDisplayEuros, type BillingPeriod, type PlanId } from '@/lib/plans';

/**
 * Page de paiement d'une box (/pricing?box_id=…) : le plan RÉEL de la box et
 * son prix réel, mensuel ou annuel (#482). Le plan vient du serveur ; le
 * navigateur n'envoie que la période, jamais le plan.
 */
export default function BoxPlanCheckout({ boxId }: { boxId: string }) {
  const { dialog, inform } = useConfirmDialog();
  const { t } = useLanguage();
  const b = t.funnel.boxCheckout;
  const [plan, setPlan] = useState<PlanId | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [billing, setBilling] = useState<BillingPeriod>('monthly');
  const [loading, setLoading] = useState(false);

  const loginUrl = `/login?next=${encodeURIComponent(`/pricing?box_id=${boxId}`)}`;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/box-plan?box_id=${encodeURIComponent(boxId)}`);
        if (res.status === 401) { window.location.href = loginUrl; return; }
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (res.status === 403) { setLoadError(b.ownerOnly); return; }
        if (!res.ok || !isPlanId(data.plan)) { setLoadError(b.loadError); return; }
        setPlan(data.plan);
      } catch {
        if (!cancelled) setLoadError(b.loadError);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxId]);

  async function handleSubscribe() {
    setLoading(true);
    try {
      const res = await fetch('/api/create-checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ box_id: boxId, billing }),
      });
      if (res.status === 401) { window.location.href = loginUrl; return; }
      const data = await res.json();
      const refusal = entryRefusalFrom(data);
      if (refusal) { inform(entryRefusalInfo(refusal)); setLoading(false); return; }
      if (data.url) {
        window.location.href = data.url;
      } else {
        inform({ kind: 'error', title: t.funnel.common.errorTitle, closeLabel: t.funnel.common.close, body: data.error ?? t.funnel.pricing.checkoutError });
      }
    } catch (err: unknown) {
      inform({ kind: 'error', title: t.funnel.common.errorTitle, closeLabel: t.funnel.common.close, body: err instanceof Error ? err.message : t.funnel.common.networkError });
    }
    setLoading(false);
  }

  return (
    <div className="min-h-screen bg-ax-background text-ax-text font-sans antialiased">
      {dialog}
      <LandingHeader />

      <section className="pt-16 pb-8 px-6 text-center">
        <div className="inline-flex items-center gap-2 bg-ax-hover border border-ax-border rounded-full px-4 py-1.5 text-[11px] font-extrabold uppercase tracking-widest text-ax-text mb-6">
          <Crown size={11} /> {b.badge}
        </div>
        {plan && (
          <>
            <h1 className="text-4xl md:text-6xl font-black leading-tight tracking-tight mb-4">
              {b.planPrefix}{PLANS[plan].label}
            </h1>
            <p className="text-lg text-ax-text-secondary max-w-xl mx-auto">{b.subtitle}</p>
          </>
        )}
      </section>

      {!plan && !loadError && (
        <div className="flex justify-center pb-20" role="status" aria-live="polite">
          <div className="w-6 h-6 border-2 border-ax-input-border border-t-ax-text rounded-full animate-spin" />
        </div>
      )}

      {loadError && (
        <section className="px-6 pb-20">
          <p role="alert" className="max-w-lg mx-auto bg-ax-surface border border-ax-border rounded-ax-card p-6 text-center text-sm font-semibold text-ax-text">
            {loadError}
          </p>
        </section>
      )}

      {plan && (
        <>
          <div className="flex justify-center mb-10 px-6">
            <div className="bg-ax-surface border border-ax-border rounded-ax-card p-1.5 flex gap-1">
              {(['monthly', 'annual'] as const).map((period) => (
                <button
                  key={period}
                  type="button"
                  onClick={() => setBilling(period)}
                  aria-pressed={billing === period}
                  className={`px-5 py-2.5 rounded-ax-control text-sm font-bold transition-all flex items-center gap-2 ${
                    billing === period ? 'bg-ax-text text-ax-background' : 'text-ax-text-muted hover:text-ax-text'
                  }`}
                >
                  {period === 'monthly' ? b.monthly : b.annual}
                  {period === 'annual' && (
                    <span className="text-[10px] font-extrabold bg-ax-success-soft text-ax-success border border-ax-success rounded px-1.5 py-0.5">
                      -20%
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>

          <section className="px-6 pb-20">
            <div className="max-w-lg mx-auto">
              <div className="bg-ax-surface border-2 border-ax-input-border rounded-ax-panel overflow-hidden relative">
                <div className="absolute -top-20 left-1/2 -translate-x-1/2 w-80 h-40 bg-ax-border rounded-full blur-3xl pointer-events-none" />

                <div className="relative p-6 sm:p-8">
                  <div className="flex items-center gap-3 mb-2">
                    <div className="w-11 h-11 rounded-ax-card bg-ax-hover flex items-center justify-center shrink-0">
                      <Crown size={22} className="text-ax-text" />
                    </div>
                    <h2 className="text-xl font-black">{b.planPrefix}{PLANS[plan].label}</h2>
                  </div>

                  <div className="flex flex-wrap items-baseline gap-x-1 mt-6 mb-1">
                    <span className="text-5xl font-black text-ax-text" data-testid="prix-affiche">
                      {monthlyDisplayEuros(plan, billing)} €
                    </span>
                    <span className="text-lg font-bold text-ax-text-muted">{b.perMonth}</span>
                    <span className="text-sm font-bold text-ax-text-muted ml-1">{b.ttc}</span>
                  </div>
                  {billing === 'annual' ? (
                    <p className="text-sm text-ax-text-muted">
                      {b.annualBilledBefore}
                      <span className="text-ax-text font-bold">{annualBilledEuros(plan)} €</span>
                      {b.annualBilledAfter}
                    </p>
                  ) : (
                    <p className="text-sm text-ax-text-muted">{b.noCommitment}</p>
                  )}

                  <div className="mt-8 space-y-3">
                    {b.features[plan].map((text) => (
                      <div key={text} className="flex items-center gap-3">
                        <div className="w-7 h-7 rounded-ax-control bg-ax-hover flex items-center justify-center shrink-0">
                          <Check size={14} className="text-ax-text" />
                        </div>
                        <span className="text-sm font-semibold text-ax-text">{text}</span>
                      </div>
                    ))}
                  </div>

                  <Button onClick={handleSubscribe} disabled={loading} variant="ax-white" className="w-full mt-8 text-base">
                    {loading ? (
                      <div className="w-5 h-5 border-2 border-ax-input-border border-t-ax-text rounded-full animate-spin" />
                    ) : (
                      <>
                        <CreditCard size={18} />
                        {b.subscribeCta}
                        <ChevronRight size={16} />
                      </>
                    )}
                  </Button>
                </div>
              </div>

              <div className="flex flex-wrap justify-center gap-5 mt-8">
                {b.trust.map((label) => (
                  <div key={label} className="flex items-center gap-2 text-xs text-ax-text-muted">
                    <Check size={12} className="text-ax-text" />{label}
                  </div>
                ))}
              </div>
            </div>
          </section>
        </>
      )}

      <footer className="border-t border-ax-border bg-ax-background py-8 px-6">
        <div className="max-w-6xl mx-auto flex flex-col md:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-ax-control bg-ax-hover flex items-center justify-center">
              <Zap size={13} className="text-ax-text" />
            </div>
            <span className="text-sm font-black">AthleX</span>
          </div>
          <p className="text-[11px] text-ax-text-muted">{t.funnel.pricing.rights}</p>
        </div>
      </footer>
    </div>
  );
}
