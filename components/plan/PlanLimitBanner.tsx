'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Upload } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';
import { parseBoxPlan, type BandeauLimite, type BoxPlan } from '@/lib/planDroits';

/**
 * Plan, droits et usage de la box, lus par l'écran (`get_box_plan_droits`).
 * null tant que la lecture n'a pas abouti : rien n'est alors grisé, et la base
 * refuse toujours ce que le plan n'inclut pas. `reload` après une écriture qui
 * change l'usage. `loaded` passe à vrai dès la première réponse, lisible ou
 * non, et le reste : un écran qui dépend du plan attend ce moment pour ne pas
 * montrer puis retirer des champs.
 */
export function useBoxPlan(boxId: string | null): { plan: BoxPlan | null; loaded: boolean; reload: () => Promise<void> } {
  const [plan, setPlan] = useState<BoxPlan | null>(null);
  const [loaded, setLoaded] = useState(false);
  const reload = useCallback(async () => {
    if (!boxId) return;
    const { data, error } = await createClient().rpc('get_box_plan_droits', { p_box_id: boxId });
    setPlan(error ? null : parseBoxPlan(data));
    setLoaded(true);
  }, [boxId]);
  useEffect(() => { void reload(); }, [reload]);
  return { plan, loaded, reload };
}

/**
 * Bandeau de limite du plan (#482, lot 5 PR 4 ; maquettes 281:12342 et
 * 281:12783) : alerte à 80 %, puis limite atteinte. Le bouton ouvre « Changer
 * de plan ».
 */
export default function PlanLimitBanner({ bandeau }: { bandeau: BandeauLimite | null }) {
  if (!bandeau) return null;
  const atteinte = bandeau.niveau === 'atteinte';
  return (
    <div
      role="status"
      className={cn(
        'flex flex-wrap items-center gap-x-4 gap-y-3 rounded-lg border px-4 py-3.5',
        atteinte ? 'border-ax-warning bg-ax-warning-soft' : 'border-ax-info bg-ax-info-soft',
      )}
    >
      <div className="flex-1 min-w-0 basis-56 space-y-0.5">
        <p className="text-sm font-semibold text-ax-text">{bandeau.title}</p>
        <p className="text-[13px] leading-[18px] text-ax-text-secondary">{bandeau.body}</p>
      </div>
      <Link
        href="/settings/plan"
        className="flex shrink-0 items-center gap-1 rounded-ax-control bg-ax-text px-3 py-2 text-xs font-bold text-ax-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ax-focus focus-visible:ring-offset-2 focus-visible:ring-offset-ax-background"
      >
        <Upload size={13} aria-hidden /> {bandeau.action}
      </Link>
    </div>
  );
}
