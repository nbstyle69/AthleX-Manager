'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loader2, OctagonX, RotateCw, Undo2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useModalEscape } from '@/lib/modalEscape';
import { cn } from '@/lib/utils';
import type { BoxStopState, StopMode } from '@/lib/boxStop';
import { adherentsAReprendreText, adherentsRestantsText, jourLong, stopDialogLines, stopHistoryLine, stopStateText, stopSuccessText } from '@/lib/boxStopText';

const CARD_TITLE = 'text-sm font-bold text-ax-text-secondary uppercase tracking-wider';
const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ax-focus';


async function appel(url: string, body: unknown): Promise<{ ok: boolean; data: any }> {
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { ok: res.ok, data: await res.json().catch(() => ({})) };
  } catch {
    return { ok: false, data: { error: 'Erreur réseau. Recharge la fiche pour voir où en est l’abonnement.' } };
  }
}

/**
 * Carte « Abonnement AthleX » de la fiche box /admin (#501) : état, arrêt
 * programmé, arrêter (fin de période ou immédiat), annuler l'arrêt, historique.
 * Réservée au super-admin : la route répond 403 à tout autre rôle, et la carte
 * ne s'affiche alors pas.
 */
export default function BoxStopCard({ boxId, version, onChanged }: { boxId: string; version: number; onChanged: () => void }) {
  const [state, setState] = useState<BoxStopState | null>(null);
  const [lecture, setLecture] = useState<'attente' | 'ok' | 'interdit' | 'erreur'>('attente');
  const [fenetre, setFenetre] = useState<null | 'arreter' | 'annuler'>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [reprise, setReprise] = useState(false);

  const url = `/api/admin/boxes/${boxId}/stop`;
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
  useEffect(() => { void load(); }, [load, version]);

  if (lecture === 'interdit') return null;

  const s = state;
  const ferme = s?.archive === 'archivee' ? 'Cette box est archivée : son abonnement est déjà arrêté.'
    : s?.archive === 'programmee' ? 'L’archivage de cette box est programmé : son abonnement s’arrête avec lui.' : null;
  const peutArreter = !!s && !ferme && s.abonnement === 'stripe';
  const peutAnnuler = !!s && !ferme && s.programme?.par === 'athlex';
  const restants = s ? adherentsRestantsText(s.adherents) : null;

  // Second clic sur le dernier arrêt : reprend les adhérents restants, sans e-mail.
  async function reprendre() {
    if (!s?.adherents.restants || reprise) return;
    setReprise(true); setMessage(null);
    const r = await appel(url, { action: 'arreter', mode: s.adherents.restants.mode, prevenir: false });
    setReprise(false);
    await done(r);
  }

  async function done(r: { ok: boolean; data: any }) {
    setFenetre(null);
    await load();
    onChanged();
    setMessage(r.ok ? { ok: true, text: stopSuccessText(r.data) } : { ok: false, text: r.data?.error ?? 'L’opération a échoué.' });
  }

  return (
    <>
      <Card className="p-6 space-y-3" data-testid="carte-abonnement-athlex">
        <h3 className={CARD_TITLE}>Abonnement AthleX</h3>
        {lecture === 'attente' && <p className="text-xs text-ax-text-secondary" role="status">Lecture de l’abonnement…</p>}
        {lecture === 'erreur' && (
          <p className="text-xs text-ax-danger" role="alert">
            L’abonnement ne se lit pas pour l’instant. Recharge la fiche avant de l’arrêter.
          </p>
        )}
        {s && (
          <>
            <p className="text-sm text-ax-text break-words" data-testid="abonnement-etat">{stopStateText(s)}</p>
            {ferme && <p className="text-xs text-ax-text-secondary">{ferme}</p>}
            {restants && !ferme && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-ax-warning" role="status" data-testid="adherents-restants">{restants}</p>
                <Button variant="ax-outline" onClick={() => void reprendre()} disabled={reprise} data-testid="reprendre-adherents">
                  <RotateCw size={16} className={reprise ? 'animate-spin motion-reduce:animate-none' : ''} /> Réessayer
                </Button>
              </div>
            )}
            {s.echeancier_etranger && !ferme && (
              <p className="text-xs text-ax-text-secondary">Cet abonnement suit un échéancier Stripe qui n’est pas le nôtre. Règle-le dans Stripe.</p>
            )}
            {message && (
              <p className={cn('text-xs break-words', message.ok ? 'text-ax-text-secondary' : 'font-semibold text-ax-danger')} role={message.ok ? 'status' : 'alert'} data-testid="abonnement-message">
                {message.text}
              </p>
            )}
            {(peutArreter || peutAnnuler) && (
              <div className="flex flex-wrap gap-2">
                {peutArreter && (
                  <Button variant="ax-outline" onClick={() => { setMessage(null); setFenetre('arreter'); }} data-testid="arreter-abonnement">
                    <OctagonX size={16} /> Arrêter l’abonnement
                  </Button>
                )}
                {peutAnnuler && (
                  <Button variant="ax-outline" onClick={() => { setMessage(null); setFenetre('annuler'); }} data-testid="annuler-arret">
                    <Undo2 size={16} /> Annuler l’arrêt
                  </Button>
                )}
              </div>
            )}
            {s.historique.length > 0 && (
              <div className="pt-3 border-t border-ax-border space-y-1.5" data-testid="historique-arrets">
                <p className="text-xs font-bold text-ax-text-secondary uppercase">Historique</p>
                <ul className="space-y-1">
                  {s.historique.map((l) => (
                    <li key={l.rang} className="text-xs text-ax-text-secondary break-words">{stopHistoryLine(l)}</li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </Card>

      {s && fenetre && (
        <StopDialog
          state={s}
          kind={fenetre}
          onClose={() => setFenetre(null)}
          onSubmit={(body) => appel(url, body)}
          onDone={done}
        />
      )}
    </>
  );
}

/** Fenêtre de confirmation : arrêter (deux modes) ou annuler l'arrêt, avec la case « Prévenir le gérant par e-mail ». */
function StopDialog({
  state, kind, onClose, onSubmit, onDone,
}: {
  state: BoxStopState;
  kind: 'arreter' | 'annuler';
  onClose: () => void;
  onSubmit: (body: Record<string, unknown>) => Promise<{ ok: boolean; data: any }>;
  onDone: (r: { ok: boolean; data: any }) => void;
}) {
  // Fin de période impossible en impayé, quand l'arrêt est déjà en voie ou sous
  // un échéancier qui n'est pas le nôtre : immédiat seulement.
  const finPossible = !state.impaye && !state.programme && !state.echeancier_etranger;
  const [mode, setMode] = useState<StopMode>(finPossible ? 'period_end' : 'now');
  const [prevenir, setPrevenir] = useState(true);
  const [busy, setBusy] = useState(false);

  const close = () => { if (!busy) onClose(); };
  useModalEscape(true, close);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    const r = await onSubmit(kind === 'arreter' ? { action: 'arreter', mode, prevenir } : { action: 'annuler', prevenir });
    setBusy(false);
    onDone(r);
  }

  const lignes = kind === 'arreter'
    ? stopDialogLines(state, mode, prevenir)
    : [
      `L’abonnement continue et sera prélevé le ${state.period_end ? jourLong(state.period_end) : '…'}.`,
      ...(adherentsAReprendreText(state.adherents) ? [adherentsAReprendreText(state.adherents)!] : []),
      ...(prevenir ? ['Le gérant est prévenu par e-mail.'] : []),
    ];
  const titre = kind === 'arreter' ? 'Arrêter l’abonnement de cette box ?' : 'Annuler l’arrêt ?';
  const choix: { value: StopMode; label: string; description: string; disabled: boolean }[] = [
    {
      value: 'period_end',
      label: `À la fin de la période${state.period_end ? `, le ${jourLong(state.period_end)}` : ''}`,
      description: 'La box garde son accès jusque-là. Aucun prélèvement ensuite.',
      disabled: !finPossible,
    },
    { value: 'now', label: 'Immédiatement', description: 'L’accès est coupé tout de suite. Aucun remboursement de la période en cours.', disabled: false },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ax-overlay backdrop-blur-ax-glass p-4" onClick={close}>
      <form
        role="dialog" aria-modal="true" aria-labelledby="arret-titre" noValidate
        onClick={(e) => e.stopPropagation()} onSubmit={submit}
        className="w-full max-w-md max-h-[90dvh] overflow-y-auto bg-ax-surface border border-ax-border rounded-ax-panel shadow-ax-panel p-6 space-y-4"
        data-testid="fenetre-arret"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 id="arret-titre" className="font-display text-xl font-medium tracking-wide text-ax-text break-words">{titre}</h2>
          <button type="button" onClick={close} aria-label="Fermer" className={`rounded-ax-control p-1 text-ax-text-secondary hover:text-ax-text hover:bg-ax-hover ${FOCUS}`}>
            <X size={20} />
          </button>
        </div>

        {kind === 'arreter' && (
          <fieldset className="space-y-2">
            <legend className="sr-only">Quand arrêter l’abonnement</legend>
            {choix.map((c) => (
              <label
                key={c.value}
                className={cn(
                  'flex items-start gap-3 rounded-ax-control border px-3 py-2.5 transition-colors motion-reduce:transition-none',
                  c.disabled ? 'cursor-not-allowed opacity-50 border-ax-border' : 'cursor-pointer',
                  !c.disabled && (mode === c.value ? 'border-ax-focus bg-ax-hover' : 'border-ax-border hover:border-ax-input-border'),
                )}
              >
                <input
                  type="radio" name="arret-mode" value={c.value} checked={mode === c.value} disabled={c.disabled || busy}
                  onChange={() => setMode(c.value)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-ax-accent"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-ax-text break-words">{c.label}</span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-ax-text-secondary break-words">{c.description}</span>
                </span>
              </label>
            ))}
          </fieldset>
        )}

        {lignes.length > 0 && (
          <div className="space-y-1" data-testid="arret-recap">
            {lignes.map((l) => <p key={l} className="text-sm leading-relaxed text-ax-text-secondary break-words">{l}</p>)}
          </div>
        )}

        <label className="flex items-center gap-2.5 text-sm text-ax-text cursor-pointer">
          <input
            type="checkbox" checked={prevenir} disabled={busy} onChange={(e) => setPrevenir(e.target.checked)}
            className="h-4 w-4 shrink-0 accent-ax-accent" data-testid="prevenir-gerant"
          />
          Prévenir le gérant par e-mail
        </label>

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
          <Button type="button" variant="ax-outline" onClick={close} disabled={busy}>{kind === 'annuler' ? 'Fermer' : 'Annuler'}</Button>
          <Button type="submit" variant={kind === 'arreter' ? 'ax-danger' : 'ax-white'} disabled={busy} data-testid="confirmer-arret">
            {busy && <Loader2 size={15} className="animate-spin" aria-hidden />}
            {kind === 'arreter' ? 'Arrêter l’abonnement' : 'Annuler l’arrêt'}
          </Button>
        </div>
      </form>
    </div>
  );
}
