'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { useConfirmDialog } from '@/components/ui/confirm-dialog';
import { ERROR_TITLE } from '@/lib/confirmDialog';
import { cn } from '@/lib/utils';
import { parisDate } from '@/lib/datetime';
import { translations } from '@/lib/translations';
import { PLAN_IDS, PLANS, isPlanId, monthlyDisplayEuros, type BillingPeriod, type PlanId } from '@/lib/plans';
import { descenteRefuseeMessage, parseDescenteRefus, type PlanDescenteRefus } from '@/lib/planRefus';

/**
 * Écran « Changer de plan » (maquette Figma 282:1657). Nom, accroche, liste et
 * mentions de prix : ceux des cartes de tarifs validées. Toute écriture passe
 * par `/api/box-plan` ; l'écran n'envoie que le plan visé.
 */

type Situation = 'sans_stripe' | 'stripe_essai' | 'stripe_actif';
interface Etat {
  plan: PlanId;
  period: BillingPeriod | null;
  situation: Situation | null;
  refus: string | null;
  refus_message: string | null;
  programmee: { plan: PlanId; at: string } | null;
}

const cartes = translations.fr.funnel.boxCheckout;
const rang = (p: PlanId) => (PLAN_IDS as readonly string[]).indexOf(p);
const jour = (iso: string) => parisDate(iso, { day: 'numeric', month: 'long', year: 'numeric' });

export default function ChangePlan({ boxId }: { boxId: string }) {
  const { dialog, ask, inform } = useConfirmDialog();
  const [etat, setEtat] = useState<Etat | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [descenteRefusee, setDescenteRefusee] = useState<PlanDescenteRefus | null>(null);
  const [fait, setFait] = useState<string | null>(null);
  const [occupe, setOccupe] = useState<PlanId | 'annulation' | null>(null);

  const charger = useCallback(async () => {
    try {
      const res = await fetch(`/api/box-plan?box_id=${encodeURIComponent(boxId)}&detail=1`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !isPlanId(data.plan)) {
        setErreur(res.status === 403
          ? 'Seul le gérant de la box peut changer de plan.'
          : 'Impossible de lire le plan de ta box. Réessaie dans un instant.');
        return;
      }
      setErreur(null);
      setEtat(data as Etat);
    } catch {
      setErreur('Impossible de lire le plan de ta box. Réessaie dans un instant.');
    }
  }, [boxId]);

  useEffect(() => { charger(); }, [charger]);

  async function changer(cible: PlanId) {
    if (!etat) return;
    const monter = rang(cible) > rang(etat.plan);
    const nom = PLANS[cible].label;
    const immediat = etat.situation !== 'stripe_actif';
    let echec: string | null = null;
    const ok = await ask({
      title: monter ? `Passer au plan ${nom} ?` : `Descendre au plan ${nom} ?`,
      body: immediat
        ? 'Le changement prend effet tout de suite.'
        : monter
          ? 'Le changement prend effet tout de suite. Tu paies aujourd’hui la différence au prorata du temps restant sur ta période.'
          : 'Le changement prend effet à la fin de ta période en cours. D’ici là, rien ne change.',
      confirmLabel: monter ? `Passer à ${nom}` : `Descendre à ${nom}`,
      cancelLabel: 'Annuler',
      run: async () => { echec = await executer(cible, nom); },
    });
    if (ok && echec) await inform({ kind: 'error', title: ERROR_TITLE, body: echec });
  }

  /** Rend le message d'erreur à afficher, ou null. */
  async function executer(cible: PlanId, nom: string): Promise<string | null> {
    let echec: string | null = null;
    setOccupe(cible);
    setDescenteRefusee(null);
    setFait(null);
    try {
      const res = await fetch('/api/box-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ box_id: boxId, plan: cible }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setFait(data.mode === 'programme'
          ? `C’est noté : ta box passera au plan ${nom} le ${jour(data.effective_at)}.`
          : `Ta box est maintenant au plan ${nom}.`);
      } else if (data.code === 'PLAN_DESCENTE') {
        setDescenteRefusee(parseDescenteRefus(data.refus) ?? { code: 'PLAN_DESCENTE', plan_cible: cible, blocages: [] });
      } else {
        echec = data.error ?? 'Le changement de plan a échoué. Réessaie dans un instant.';
      }
    } catch {
      echec = 'Le changement de plan a échoué. Réessaie dans un instant.';
    }
    await charger();
    setOccupe(null);
    return echec;
  }

  async function annulerDescente() {
    if (!etat?.programmee) return;
    const nom = PLANS[etat.programmee.plan].label;
    let echec: string | null = null;
    const ok = await ask({
      title: 'Annuler la descente programmée ?',
      body: `Ta box restera au plan ${PLANS[etat.plan].label}. La descente au plan ${nom} prévue le ${jour(etat.programmee.at)} est annulée.`,
      confirmLabel: 'Annuler la descente',
      cancelLabel: 'Fermer',
      run: async () => { echec = await executerAnnulation(PLANS[etat.plan].label); },
    });
    if (ok && echec) await inform({ kind: 'error', title: ERROR_TITLE, body: echec });
  }

  async function executerAnnulation(planGarde: string): Promise<string | null> {
    let echec: string | null = null;
    setOccupe('annulation');
    setFait(null);
    try {
      const res = await fetch('/api/box-plan/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ box_id: boxId }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) setFait(`La descente est annulée : ta box reste au plan ${planGarde}.`);
      else echec = data.error ?? 'L’annulation a échoué. Réessaie dans un instant.';
    } catch {
      echec = 'L’annulation a échoué. Réessaie dans un instant.';
    }
    await charger();
    setOccupe(null);
    return echec;
  }

  const period: BillingPeriod = etat?.period ?? 'monthly';
  const bloque = !!etat?.refus || occupe !== null;
  const refusee = descenteRefusee ? descenteRefuseeMessage(descenteRefusee) : null;

  return (
    <div className="space-y-8">
      {dialog}

      <header className="text-center">
        <p className="font-display text-sm font-medium uppercase tracking-widest text-ax-accent-text text-left">
          <Link href="/settings" className="hover:underline">Réglages</Link> · Abonnement
        </p>
        <h1 className="font-display text-4xl md:text-5xl font-medium uppercase tracking-wide text-ax-text mt-4">Changer de plan</h1>
        <p className="text-base text-ax-text-secondary mt-3">
          Monter prend effet tout de suite, au prorata. Descendre prend effet à la fin de la période.
        </p>
        {etat && etat.situation !== 'stripe_actif' && !etat.refus && (
          <p className="text-sm text-ax-text-muted mt-2" data-testid="note-essai">
            Pendant ton essai, le changement prend effet tout de suite, dans les deux sens.
          </p>
        )}
      </header>

      {erreur && (
        <p role="alert" className="rounded-ax-card border border-ax-border bg-ax-surface p-6 text-center text-sm font-semibold text-ax-text">
          {erreur}
        </p>
      )}

      {!etat && !erreur && (
        <div className="flex justify-center py-12" role="status" aria-live="polite">
          <div className="w-6 h-6 border-2 border-ax-input-border border-t-ax-text rounded-full animate-spin" />
        </div>
      )}

      {etat?.refus_message && (
        <p role="status" data-testid="bandeau-refus"
          className="rounded-ax-card border border-ax-warning bg-ax-warning-soft px-4 py-3 text-sm font-semibold text-ax-text">
          {etat.refus_message}
        </p>
      )}

      {etat?.programmee && (
        <div data-testid="bandeau-programmee"
          className="rounded-ax-card border border-ax-border bg-ax-surface px-4 py-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-ax-text">
            <span className="font-bold">Descente programmée.</span>{' '}
            Ta box passera au plan {PLANS[etat.programmee.plan].label} le {jour(etat.programmee.at)}.
          </p>
          <Button variant="ax-outline" size="ax-compact" onClick={annulerDescente} disabled={occupe !== null} className="shrink-0">
            Annuler la descente
          </Button>
        </div>
      )}

      {fait && (
        <p role="status" data-testid="bandeau-fait"
          className="rounded-ax-card border border-ax-success bg-ax-success-soft px-4 py-3 text-sm font-semibold text-ax-text">
          {fait}
        </p>
      )}

      {etat && (
        <div className="grid gap-6 lg:grid-cols-3">
          {PLAN_IDS.map((id) => {
            const actuel = id === etat.plan;
            const monter = rang(id) > rang(etat.plan);
            const programme = etat.programmee?.plan === id;
            const c = cartes.plans[id];
            return (
              <Card key={id} data-plan={id} className={cn('bg-ax-surface border-ax-border', id === 'box' && 'border-ax-accent')}>
                <CardContent className="p-6 sm:p-8">
                  <h2 className="font-display text-2xl font-medium uppercase tracking-wide text-ax-text">{c.name}</h2>
                  <p className="text-sm text-ax-text-secondary mt-4 lg:min-h-[2.5rem]">{c.tagline}</p>

                  <div className="flex flex-wrap items-baseline gap-x-2 mt-6">
                    <span className="font-display text-5xl font-medium text-ax-text">{monthlyDisplayEuros(id, period)} €</span>
                    <span className="text-base text-ax-text-secondary">{cartes.perMonth}</span>
                  </div>
                  <p className="text-xs text-ax-text-muted mt-2 min-h-[1rem]">{period === 'annual' ? cartes.annualBilled : ''}</p>

                  {actuel ? (
                    <Button variant="ax-outline" disabled className="w-full mt-4">Plan actuel</Button>
                  ) : (
                    <Button
                      variant={monter ? 'ax-mint' : 'ax-outline'}
                      className="w-full mt-4"
                      disabled={bloque || programme}
                      onClick={() => changer(id)}
                    >
                      {occupe === id ? (
                        <span className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
                      ) : monter ? (
                        <>Passer à {c.name} <ArrowRight size={16} /></>
                      ) : (
                        <>Descendre à {c.name}</>
                      )}
                    </Button>
                  )}

                  <ul className="mt-6 space-y-3">
                    {c.features.map((texte) => (
                      <li key={texte} className="flex items-start gap-3 text-sm text-ax-text-secondary">
                        <Check size={16} className="text-ax-accent-text shrink-0 mt-0.5" />
                        <span>{texte}</span>
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {refusee && (
        <div role="alert" data-testid="bandeau-descente-refusee"
          className="rounded-ax-card border border-ax-warning bg-ax-warning-soft px-4 py-3">
          <p className="text-sm font-bold text-ax-text">{refusee.title}</p>
          <p className="text-xs text-ax-text-secondary mt-1">{refusee.body}</p>
        </div>
      )}
    </div>
  );
}
