import Link from 'next/link';
import { Lock } from 'lucide-react';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { planRouteRefus } from '@/lib/authz/box-route';
import { PLAN_PAGES, type PlanPage } from '@/lib/planDroits';
import { PLANS } from '@/lib/plans';

/**
 * Garde par plan d'une page (#482, lot 5 PR 4) : rend la page si le plan de la
 * box l'inclut, sinon l'écran « Non inclus dans ton plan » avec le plan requis
 * et le lien vers « Changer de plan ».
 */
export default async function PlanGate({ page, children }: { page: PlanPage; children: React.ReactNode }) {
  const refus = await planRouteRefus(page);
  if (!refus) return <>{children}</>;
  const { label } = PLAN_PAGES[page];
  return (
    <div className="max-w-xl">
      <h1 className="font-display text-2xl font-medium uppercase tracking-wide text-ax-text">{label}</h1>
      <div className="mt-6 rounded-ax-card border border-ax-info bg-ax-info-soft p-5">
        <div className="flex items-start gap-3">
          <Lock size={18} className="mt-0.5 shrink-0 text-ax-info" aria-hidden />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-ax-text">Non inclus dans ton plan</h2>
            <p className="mt-1 text-[13px] leading-[18px] text-ax-text-secondary">
              La page {label} ne fait pas partie du plan {PLANS[refus.plan].label}. Elle est incluse à partir du plan {PLANS[refus.requis].label}.
            </p>
          </div>
        </div>
        <Link href="/settings/plan" className={cn(buttonVariants({ variant: 'ax-white' }), 'mt-4')}>
          Changer de plan
        </Link>
      </div>
    </div>
  );
}
