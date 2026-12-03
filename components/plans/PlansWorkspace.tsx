'use client';

import { useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { getMyBox } from '@/lib/getMyBox';
import { readBoxConnectStatus } from '@/lib/boxPayments';
import HelpButton from '@/components/help/HelpButton';
import MembershipPlansSection from '@/components/plans/MembershipPlansSection';
import PromoCodesSection from '@/components/plans/PromoCodesSection';
import { useBoxPlan } from '@/components/plan/PlanLimitBanner';

export default function PlansWorkspace() {
  const supabase = createClient();
  const [boxId, setBoxId] = useState<string | null>(null);
  const [paymentsReady, setPaymentsReady] = useState(false);
  // Plan de la box (#482) : types de formule proposés, codes promo (plan Box).
  const { plan: boxPlan } = useBoxPlan(boxId);

  useEffect(() => {
    let annule = false;
    (async () => {
      const active = await getMyBox(supabase);
      if (!active || annule) return;
      setBoxId(active.id);
      const connect = await readBoxConnectStatus(supabase, active.id);
      if (!annule) setPaymentsReady(connect.onboardingComplete);
    })();
    return () => { annule = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="max-w-6xl mx-auto px-6 py-8 space-y-8">
      <div>
        <div className="flex items-center gap-3">
          <h1 className="font-display text-2xl font-medium uppercase tracking-wide text-ax-text">Formules</h1>
          <HelpButton />
        </div>
        <p className="text-sm text-ax-text-secondary mt-1">
          {!boxPlan || boxPlan.droits.codes_promo ? 'Offres d’accès à la salle et codes promo' : 'Offres d’accès à la salle'}
        </p>
      </div>

      <MembershipPlansSection boxId={boxId} formules={boxPlan?.droits.formules ?? null} />
      {(!boxPlan || boxPlan.droits.codes_promo) && <PromoCodesSection boxId={boxId} paymentsReady={paymentsReady} />}
    </div>
  );
}
