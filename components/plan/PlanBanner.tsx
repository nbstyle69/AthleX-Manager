'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Crown } from 'lucide-react';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { PLANS, type PlanId } from '@/lib/plans';

interface Props {
  boxId: string;
  plan: PlanId;
  planLabel: string;
  /** « 25 athlètes actifs sur 30 · 1 coach sur 1 » */
  usage: string;
  /** Abonnement de la box actif (ni essai, ni impayé). */
  active: boolean;
}

const euros = (cents: number) => `${(cents / 100).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} €`;

/**
 * Bandeau du plan (#482, lot 5 PR 4 ; maquette 281:21883) : plan, usage et,
 * dans Réglages, prix TTC. Abonnement actif : affiché sur toutes les pages, à
 * la place de l'ancien « Plan Complet actif ». Sinon (essai, impayé) : dans
 * Réglages seulement, sous le bandeau d'état. Dans Réglages son bouton ouvre
 * « Changer de plan » ; ailleurs il garde sa destination d'avant.
 */
export default function PlanBanner({ boxId, plan, planLabel, usage, active }: Props) {
  const pathname = usePathname();
  const inSettings = pathname.startsWith('/settings');
  const [prix, setPrix] = useState<string | null>(null);

  // Le prix se lit chez Stripe (période et montant réels) : seulement dans
  // Réglages, pas à chaque page. Lecture refusée (co-gérant) ou en échec : le
  // bandeau reste, sans prix.
  useEffect(() => {
    if (!inSettings) return;
    let annule = false;
    fetch(`/api/box-plan?box_id=${encodeURIComponent(boxId)}&detail=1`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { period?: string | null; montantCents?: number | null; refus?: string | null } | null) => {
        if (annule || !d || d.refus === 'ABONNEMENT_OFFERT') return;
        const annuel = d.period === 'annual';
        const cents = typeof d.montantCents === 'number' ? d.montantCents : PLANS[plan].priceCents.monthly;
        setPrix(`${euros(cents)} TTC par ${annuel ? 'an' : 'mois'}`);
      })
      .catch(() => {});
    return () => { annule = true; };
  }, [boxId, plan, inSettings]);

  if (!active && !inSettings) return null;

  return (
    <div className={cn(
      'flex flex-wrap items-center gap-3 rounded-ax-card border px-4 py-3 mb-6',
      active ? 'bg-ax-success-soft border-ax-success' : 'bg-ax-surface border-ax-border',
    )}>
      <Crown size={18} className={cn('shrink-0', active ? 'text-ax-success' : 'text-ax-text-secondary')} aria-hidden />
      <div className="flex-1 min-w-0 basis-40">
        <p className={cn('text-sm font-bold', active ? 'text-ax-success' : 'text-ax-text')}>
          Plan {planLabel}{active ? ' actif' : ''}
        </p>
        <p className="text-xs text-ax-text-secondary">{usage}{prix ? ` · ${prix}` : ''}</p>
      </div>
      <Link
        href={inSettings ? '/settings/plan' : `/pricing/manage?box_id=${boxId}`}
        className={cn(buttonVariants({ variant: 'ax-outline', className: 'text-xs' }))}
      >
        Gérer →
      </Link>
    </div>
  );
}
