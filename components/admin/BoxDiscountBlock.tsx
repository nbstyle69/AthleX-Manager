'use client';

import { useCallback, useEffect, useState } from 'react';
import { Gift, Pencil, Plus, RotateCw, Save, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useConfirmDialog } from '@/components/ui/confirm-dialog';
import { ERROR_TITLE } from '@/lib/confirmDialog';
import { parisDate } from '@/lib/datetime';
import { useModalEscape } from '@/lib/modalEscape';
import { cn } from '@/lib/utils';
import { PLANS, PLAN_IDS, TRIAL_DAYS, type PlanId } from '@/lib/plans';
import { blocageEnClair, parseDescenteRefus } from '@/lib/planRefus';
import {
  DISCOUNT_DURATIONS, DISCOUNT_DURATION_LABELS, discountDurationText, discountRecap, discountSummary, discountedCents,
  parseDiscountInput, pricePerPeriod, type DiscountDuration, type DiscountField,
} from '@/lib/boxDiscount';
import type { BoxDiscountState, DiscountLine } from '@/lib/boxDiscountServer';
import BoxStopCard from '@/components/admin/BoxStopCard';

const CARD_TITLE = 'text-sm font-bold text-ax-text-secondary uppercase tracking-wider';
const FIELD_LABEL = 'block text-xs font-bold text-ax-text-secondary uppercase mb-1.5';
const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ax-focus';

const jourCourt = (iso: string) => parisDate(iso, { day: 'numeric', month: 'short', year: 'numeric' });
const jourLong = (iso: string) => parisDate(iso, { day: 'numeric', month: 'long', year: 'numeric' });

/** Libellé de la date selon l'état : une remise réservée n'est pas « appliquée ». */
export const DATE_LABELS = { reservee: 'Réservée le', a_la_souscription: 'Enregistrée le', appliquee: 'Appliquée le', terminee: 'Appliquée le' } as const;

/** Une ligne de l'historique : « 50 % · 6 mois — posée le 2 déc. 2026 par X, retirée le 4 déc. 2026 par Y ». */
export function historyLine(l: DiscountLine): string {
  const par = (qui: string | null) => (qui ? ` par ${qui}` : '');
  return `${discountSummary(l)} — posée le ${jourCourt(l.created_at)}${par(l.auteur)}`
    + (l.removed_at ? `, retirée le ${jourCourt(l.removed_at)}${par(l.retire_par)}` : '');
}

async function appel(url: string, body: unknown): Promise<{ ok: boolean; data: any }> {
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { ok: res.ok, data: await res.json().catch(() => ({})) };
  } catch {
    return { ok: false, data: { error: 'Erreur réseau. Recharge la fiche pour voir où en est la remise.' } };
  }
}

/**
 * Fiche d'une box dans /admin, onglet Infos : remise sur l'abonnement AthleX,
 * arrêt de cet abonnement (#501) et, pour une box offerte, choix de son plan
 * (#482, lot 5 PR 6).
 *
 * Réservé au super-admin : la route répond 403 à tout autre rôle, et le bloc
 * ne s'affiche alors pas du tout. Le gérant n'a aucun écran pour cela.
 */
export default function BoxDiscountBlock({ boxId }: { boxId: string }) {
  const { dialog, ask, inform } = useConfirmDialog();
  const [state, setState] = useState<BoxDiscountState | null>(null);
  const [lecture, setLecture] = useState<'attente' | 'ok' | 'interdit' | 'erreur'>('attente');
  const [fenetre, setFenetre] = useState<null | 'poser' | 'modifier'>(null);
  const [busy, setBusy] = useState(false);
  const [offreMessage, setOffreMessage] = useState<{ ok: boolean; text: string } | null>(null);
  // La carte « Abonnement AthleX » se relit après une offre (#501).
  const [version, setVersion] = useState(0);

  const url = `/api/admin/boxes/${boxId}/discount`;
  const load = useCallback(async () => {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (res.status === 403) { setLecture('interdit'); return; }
      if (!res.ok) { setLecture('erreur'); return; }
      setState(await res.json());
      setLecture('ok');
    } catch {
      setLecture('erreur');
    }
  }, [url]);
  useEffect(() => { void load(); }, [load]);

  if (lecture === 'interdit') return null;

  const remise = state?.remise ?? null;
  const offerte = state?.abonnement === 'offert';

  async function offre(action: 'offrir' | 'ne_plus_offrir') {
    setOffreMessage(null);
    const r = await appel(`/api/admin/boxes/${boxId}/offer`, { action });
    await load();
    setVersion((v) => v + 1);
    setOffreMessage(r.ok
      ? { ok: true, text: r.data.offerte ? 'Box offerte.' : `Cette box n’est plus offerte : essai jusqu’au ${jourLong(r.data.trial_ends_at)}.` }
      : { ok: false, text: r.data.error ?? 'L’opération a échoué.' });
  }

  function askOffre() {
    if (!state) return;
    const plan = PLANS[state.plan].label;
    void ask(offerte ? {
      title: 'Ne plus offrir cette box ?',
      body: `Elle repasse en essai de ${TRIAL_DAYS} jours à partir de maintenant, sur le plan ${plan}. Passé ce délai, son gérant devra souscrire.`,
      confirmLabel: 'Ne plus offrir',
      danger: true,
      run: () => offre('ne_plus_offrir'),
    } : {
      title: 'Offrir cette box ?',
      body: `Elle garde son plan ${plan} et ne paie plus d’abonnement AthleX.${remise ? ` Sa remise de ${remise.percent_off} % est retirée.` : ''}`,
      confirmLabel: 'Offrir',
      run: () => offre('offrir'),
    });
  }

  async function action(body: Record<string, unknown>, echec: string) {
    setBusy(true);
    const r = await appel(url, body);
    setBusy(false);
    await load();
    if (!r.ok) void inform({ kind: 'error', title: ERROR_TITLE, body: r.data.error ?? echec });
  }

  function askRetirer() {
    if (!remise) return;
    void ask({
      title: 'Retirer la remise ?',
      element: discountSummary(remise),
      body: remise.etat === 'appliquee'
        ? 'La box repasse au plein tarif dès sa prochaine facture. La remise reste dans l’historique.'
        : 'La remise ne s’appliquera pas. Elle reste dans l’historique.',
      confirmLabel: 'Retirer la remise',
      danger: true,
      run: () => action({ action: 'retirer' }, 'La remise n’a pas été retirée.'),
    });
  }

  return (
    <>
      {dialog}
      <Card className="p-6 space-y-4" data-testid="carte-remise">
        <h3 className={CARD_TITLE}>Remise sur l’abonnement</h3>

        {lecture === 'attente' && <p className="text-xs text-ax-text-secondary" role="status">Lecture de la remise…</p>}
        {lecture === 'erreur' && (
          <p className="text-xs text-ax-danger" role="alert">
            La remise ne se lit pas pour l’instant. Recharge la fiche avant de régler quoi que ce soit.
          </p>
        )}

        {state && (
          <>
            <div className="space-y-3">
              <Row label="Plan" value={`${PLANS[state.plan].label} · ${pricePerPeriod(state.prix_cents, state.period)}`} />
              {remise && (
                <>
                  <Row label="Remise" value={`${remise.percent_off} %`} />
                  <Row
                    label="Durée"
                    value={`${discountDurationText(remise.duration, remise.duration_months)}${remise.fin ? `, jusqu’au ${jourLong(remise.fin)}` : ''}`}
                  />
                  <Row label="Prix remisé" value={pricePerPeriod(discountedCents(state.prix_cents, remise.percent_off), state.period)} />
                  <Row label={DATE_LABELS[remise.etat]} value={jourCourt(remise.created_at)} mono />
                  <Row label="Par" value={remise.auteur ?? 'Compte supprimé'} />
                </>
              )}
            </div>

            {state.abonnement === 'offert' && !remise && (
              <p className="text-xs text-ax-text-secondary">
                Cette box est offerte : elle n’a pas d’abonnement Stripe, donc pas de remise à poser.
              </p>
            )}
            {state.abonnement !== 'offert' && !remise && (
              <p className="text-xs text-ax-text-secondary" data-testid="remise-vide">
                Aucune remise sur l’abonnement de cette box.
              </p>
            )}
            {remise?.etat === 'reservee' && (
              <p className="rounded-ax-control border border-ax-warning bg-ax-warning-soft px-3 py-2 text-sm font-semibold text-ax-warning" role="status" data-testid="remise-reservee">
                Remise réservée, pas encore appliquée chez Stripe
              </p>
            )}
            {remise?.etat === 'a_la_souscription' && (
              <p className="text-xs text-ax-text-secondary" data-testid="remise-a-la-souscription">
                Cette box n’a pas encore d’abonnement Stripe : la remise s’appliquera à la souscription.
              </p>
            )}
            {remise?.etat === 'terminee' && (
              <p className="rounded-ax-control border border-ax-border bg-ax-hover px-3 py-2 text-sm font-semibold text-ax-text" role="status" data-testid="remise-terminee">
                Remise terminée chez Stripe : elle ne s’applique plus aux factures.
              </p>
            )}

            <div className="flex flex-wrap gap-2">
              {state.abonnement !== 'offert' && (!remise || remise.etat === 'terminee') && (
                <Button variant="ax-outline" onClick={() => setFenetre('poser')} disabled={busy} data-testid="ajouter-remise">
                  <Plus size={16} /> Ajouter une remise
                </Button>
              )}
              {remise?.etat === 'reservee' && (
                <>
                  <Button variant="ax-mint" onClick={() => void action({ action: 'reessayer' }, 'La remise n’est toujours pas appliquée chez Stripe.')} disabled={busy} data-testid="reessayer-remise">
                    <RotateCw size={16} className={busy ? 'animate-spin motion-reduce:animate-none' : ''} /> Réessayer
                  </Button>
                  <Button variant="ax-outline" onClick={askRetirer} disabled={busy} data-testid="retirer-remise">
                    <X size={16} /> Retirer
                  </Button>
                </>
              )}
              {(remise?.etat === 'appliquee' || remise?.etat === 'a_la_souscription') && (
                <>
                  <Button variant="ax-outline" onClick={() => setFenetre('modifier')} disabled={busy} data-testid="modifier-remise">
                    <Pencil size={16} /> Modifier la remise
                  </Button>
                  <Button variant="ax-outline" onClick={askRetirer} disabled={busy} data-testid="retirer-remise">
                    <X size={16} /> Retirer la remise
                  </Button>
                </>
              )}
            </div>

            {state.historique.length > 0 && (
              <div className="pt-3 border-t border-ax-border space-y-1.5" data-testid="historique-remises">
                <p className="text-xs font-bold text-ax-text-secondary uppercase">Historique</p>
                <ul className="space-y-1">
                  {state.historique.map((l) => (
                    <li key={l.rang} className="text-xs text-ax-text-secondary break-words">{historyLine(l)}</li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </Card>

      {state && <BoxStopCard boxId={boxId} version={version} onChanged={() => void load()} />}

      {state && (
        <Card className="p-6 space-y-3" data-testid="carte-box-offerte">
          <h3 className={CARD_TITLE}>Box offerte</h3>
          <p className="text-xs text-ax-text-secondary">
            {offerte
              ? 'Cette box est offerte : elle ne paie pas d’abonnement AthleX.'
              : 'Une box offerte garde son plan et ne paie pas d’abonnement AthleX.'}
          </p>
          {offreMessage && (
            <p className={cn('text-xs break-words', offreMessage.ok ? 'text-ax-text-secondary' : 'font-semibold text-ax-danger')} role={offreMessage.ok ? 'status' : 'alert'} data-testid="box-offerte-message">
              {offreMessage.text}
            </p>
          )}
          <Button variant="ax-outline" onClick={askOffre} disabled={busy} data-testid={offerte ? 'ne-plus-offrir' : 'offrir-box'}>
            {offerte ? <><X size={16} /> Ne plus offrir cette box</> : <><Gift size={16} /> Offrir cette box</>}
          </Button>
        </Card>
      )}

      {state?.abonnement === 'offert' && (
        <OfferedPlanCard boxId={boxId} plan={state.plan} onSaved={() => void load()} />
      )}

      {state && fenetre && (
        <DiscountDialog
          state={state}
          mode={fenetre}
          onClose={() => setFenetre(null)}
          onSubmit={(body) => appel(url, { action: fenetre, ...body })}
          onDone={() => { setFenetre(null); void load(); }}
        />
      )}
    </>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <span className="text-xs text-ax-text-secondary font-semibold shrink-0">{label}</span>
      <span className={cn('min-w-0 text-sm text-ax-text text-right break-words', mono && 'font-bold text-[13px] bg-ax-neutral-soft px-1.5 py-0.5 rounded-ax-badge')}>{value}</span>
    </div>
  );
}

/** Fenêtre « Remise sur l’abonnement » (maquette 287:4244) : erreurs sous le champ concerné. */
function DiscountDialog({
  state, mode, onClose, onSubmit, onDone,
}: {
  state: BoxDiscountState;
  mode: 'poser' | 'modifier';
  onClose: () => void;
  onSubmit: (body: Record<string, unknown>) => Promise<{ ok: boolean; data: any }>;
  onDone: () => void;
}) {
  const depart = mode === 'modifier' ? state.remise : null;
  const [percent, setPercent] = useState(depart ? String(depart.percent_off) : '');
  const [duration, setDuration] = useState<DiscountDuration | ''>(depart?.duration ?? '');
  const [months, setMonths] = useState(depart?.duration_months ? String(depart.duration_months) : '');
  const [erreur, setErreur] = useState<{ field: DiscountField | null; message: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const close = () => { if (!busy) onClose(); };
  useModalEscape(true, close);

  const saisie = parseDiscountInput({ percent_off: percent, duration, duration_months: months });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!saisie.ok) { setErreur({ field: saisie.field, message: saisie.message }); return; }
    setBusy(true); setErreur(null);
    const r = await onSubmit({ ...saisie.value });
    setBusy(false);
    // Remise réservée mais pas appliquée : la fiche le dit, avec « Réessayer ».
    if (r.ok || r.data?.code === 'REMISE_RESERVEE') { onDone(); return; }
    setErreur({ field: (r.data?.field as DiscountField | undefined) ?? null, message: r.data?.error ?? 'La remise n’a pas été appliquée.' });
  }

  const sous = (field: DiscountField) => erreur?.field === field && (
    <p id={`remise-erreur-${field}`} className="mt-1.5 text-xs font-semibold text-ax-danger" role="alert">{erreur.message}</p>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ax-overlay backdrop-blur-ax-glass p-4" onClick={close}>
      <form
        role="dialog" aria-modal="true" aria-labelledby="remise-titre" noValidate
        onClick={(e) => e.stopPropagation()} onSubmit={submit}
        className="w-full max-w-md max-h-[90dvh] overflow-y-auto bg-ax-surface border border-ax-border rounded-ax-panel shadow-ax-panel p-6 space-y-4"
        data-testid="fenetre-remise"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 id="remise-titre" className="font-display text-xl font-medium tracking-wide text-ax-text">Remise sur l’abonnement</h2>
          <button type="button" onClick={close} aria-label="Fermer" className={`rounded-ax-control p-1 text-ax-text-secondary hover:text-ax-text hover:bg-ax-hover ${FOCUS}`}>
            <X size={20} />
          </button>
        </div>

        <div>
          <label htmlFor="remise-pourcentage" className={FIELD_LABEL}>Pourcentage de remise *</label>
          <Input
            id="remise-pourcentage" inputMode="numeric" autoFocus value={percent}
            onChange={(e) => setPercent(e.target.value)}
            aria-invalid={erreur?.field === 'percent_off'} aria-describedby="remise-aide-pourcentage"
          />
          {sous('percent_off')}
          <p id="remise-aide-pourcentage" className="mt-1.5 text-xs text-ax-text-secondary">De 1 à 100. À 100 %, la box est offerte.</p>
        </div>

        <fieldset>
          <legend className={FIELD_LABEL}>Durée *</legend>
          <div className="space-y-1.5">
            {DISCOUNT_DURATIONS.map((d) => (
              <label
                key={d}
                className={cn(
                  'flex items-center gap-2.5 rounded-ax-control border px-3 py-2.5 text-sm text-ax-text cursor-pointer transition-colors motion-reduce:transition-none',
                  // Contour du choix retenu : `accent-text`, lisible (AA) en clair comme en sombre.
                  duration === d ? 'border-ax-accent-text' : 'border-ax-input-border hover:bg-ax-hover',
                )}
              >
                <input
                  type="radio" name="remise-duree" value={d} checked={duration === d}
                  onChange={() => setDuration(d)}
                  className="h-4 w-4 accent-[var(--ax-accent-text)]"
                />
                {DISCOUNT_DURATION_LABELS[d]}
              </label>
            ))}
          </div>
          {sous('duration')}
        </fieldset>

        {duration === 'repeating' && (
          <div>
            <label htmlFor="remise-mois" className={FIELD_LABEL}>Nombre de mois *</label>
            <Input
              id="remise-mois" inputMode="numeric" value={months}
              onChange={(e) => setMonths(e.target.value)}
              aria-invalid={erreur?.field === 'duration_months'}
            />
            {sous('duration_months')}
          </div>
        )}

        {saisie.ok && (
          <p className="text-xs text-ax-text-secondary" data-testid="remise-recap">
            {discountRecap(state.prix_cents, state.period, saisie.value, state.abonnement === 'stripe')}
          </p>
        )}
        {erreur && erreur.field === null && <p className="text-xs font-semibold text-ax-danger" role="alert">{erreur.message}</p>}

        <Button type="submit" variant="ax-mint" disabled={busy} className="w-full" data-testid="appliquer-remise">
          {busy ? 'Application…' : 'Appliquer la remise'}
        </Button>
      </form>
    </div>
  );
}

/** Plan d'une box offerte : le super-admin choisit, la base contrôle la descente. */
function OfferedPlanCard({ boxId, plan, onSaved }: { boxId: string; plan: PlanId; onSaved: () => void }) {
  const [choix, setChoix] = useState<PlanId>(plan);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { setChoix(plan); }, [plan]);

  async function save() {
    setBusy(true); setMessage(null);
    const r = await appel(`/api/admin/boxes/${boxId}/plan`, { plan: choix });
    setBusy(false);
    if (r.ok) { setMessage({ ok: true, text: `Plan enregistré : ${PLANS[choix].label}.` }); onSaved(); return; }
    const refus = parseDescenteRefus(r.data?.refus);
    const liste = refus?.blocages.map(blocageEnClair).join(', ');
    setMessage({
      ok: false,
      text: r.data?.code === 'PLAN_DESCENTE'
        ? `Descente refusée : cette box dépasse le plan ${PLANS[choix].label}${liste ? ` (${liste})` : ''}.`
        : r.data?.error ?? 'Le plan n’a pas été enregistré.',
    });
  }

  return (
    <Card className="p-6 space-y-3" data-testid="carte-plan-offert">
      <h3 className={CARD_TITLE}>Plan de la box offerte</h3>
      <p className="text-xs text-ax-text-secondary">
        Cette box est offerte : son plan se règle ici. Une descente est refusée tant que la box dépasse le plan visé.
      </p>
      <div className="space-y-1.5" role="radiogroup" aria-label="Plan de la box offerte">
        {PLAN_IDS.map((p) => (
          <label
            key={p}
            className={cn(
              'flex items-center gap-2.5 rounded-ax-control border px-3 py-2.5 text-sm font-bold text-ax-text cursor-pointer transition-colors motion-reduce:transition-none',
              choix === p ? 'border-ax-accent-text bg-ax-accent-soft' : 'border-ax-border hover:border-ax-input-border',
            )}
          >
            <input
              type="radio" name={`plan-offert-${boxId}`} value={p} checked={choix === p}
              onChange={() => { setChoix(p); setMessage(null); }}
              className="h-4 w-4 accent-[var(--ax-accent-text)]"
            />
            {PLANS[p].label}
            {p === plan && <span className="text-[9px] font-black text-ax-text-secondary uppercase">plan actuel</span>}
          </label>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        {message && (
          <span className={cn('text-xs break-words min-w-0', message.ok ? 'text-ax-text-secondary' : 'font-semibold text-ax-danger')} role={message.ok ? 'status' : 'alert'} data-testid="plan-offert-message">
            {message.text}
          </span>
        )}
        <Button variant="ax-mint" onClick={save} disabled={busy || choix === plan} className="ml-auto" data-testid="enregistrer-plan-offert">
          <Save size={14} /> {busy ? 'Enregistrement…' : 'Enregistrer le plan'}
        </Button>
      </div>
    </Card>
  );
}
