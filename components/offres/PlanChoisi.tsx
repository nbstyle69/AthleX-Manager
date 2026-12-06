import Link from 'next/link';
import { textePlan, type PlanId } from '@/lib/plans';

export interface PlanChoisiTextes {
  title: string;
  price: string;
  trial: string;
  change: string;
}

/**
 * Rappel du plan choisi (#482 lot 7d, Figma 296:4346) : tunnel, étapes 1 et 2,
 * et « Créer ma box ». Nom, prix mensuel TTC et durée d'essai lus dans
 * lib/plans.ts. Affiché seulement avec les offres : l'appelant en décide.
 */
export function PlanChoisi({ plan, textes }: { plan: PlanId; textes: PlanChoisiTextes }) {
  return (
    <div
      data-testid="plan-choisi"
      className="flex items-center gap-3 rounded-lg border border-ax-border bg-ax-surface px-4 py-3.5 leading-[normal]"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-[10px] font-bold uppercase tracking-[0.5px] text-ax-text-muted">{textes.title}</p>
        <p className="text-sm font-bold text-ax-text" data-testid="plan-choisi-nom">{textePlan(textes.price, plan)}</p>
        <p className="text-xs text-ax-text-muted">{textePlan(textes.trial, plan)}</p>
      </div>
      <Link href="/pricing" className="shrink-0 text-xs font-bold text-ax-text underline" data-testid="plan-choisi-changer">
        {textes.change}
      </Link>
    </div>
  );
}
