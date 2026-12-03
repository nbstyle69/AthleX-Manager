'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import HelpButton from '@/components/help/HelpButton';
import { useRouter } from 'next/navigation';
import QRCode from 'qrcode';
import {
  Loader2, Mail, MailWarning, Copy, Check, QrCode, RefreshCw, Ban, Banknote,
  UserPlus, CreditCard, X,
} from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { getMyBox } from '@/lib/getMyBox';
import CsvImport from '@/components/invitations/CsvImport';
import PlanLimitBanner, { useBoxPlan } from '@/components/plan/PlanLimitBanner';
import { bandeauAthletes, sansFormules } from '@/lib/planDroits';
import { planRefusEnClair } from '@/lib/planRefus';
import { SITE_URL } from '@/lib/site-url';
import { Badge } from '@/components/ui/badge';
import { useConfirmDialog } from '@/components/ui/confirm-dialog';
import { countOf } from '@/lib/plural';
import { entryRefusalFrom, entryRefusalInfo } from '@/lib/entryRefusalView';
import { parisDate } from '@/lib/datetime';
import { addMonths, parisYmd, ymdString } from '@/lib/membershipBilling';
import { euros } from '@/lib/monthlyPrice';
import CashPaymentDialog, { type CashPaymentRequest } from '@/components/comptoir/CashPaymentDialog';
import { COUNTER_DURATIONS, FREE_PLAN_NOTE, cashAmountCents, counterPeriod, isPayablePlan, shortDate } from '@/lib/comptoir/counter';

const supabase = createClient();

const INPUT_CLS =
  'w-full min-h-11 px-3 py-2.5 rounded-ax-control bg-ax-surface border border-ax-input-border text-base sm:text-sm text-ax-text placeholder:text-ax-text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ax-focus focus-visible:ring-offset-2 focus-visible:ring-offset-ax-surface transition-colors';

interface Plan {
  id: string;
  name: string;
  price_cents: number | null;
  plan_type: string | null;
}

interface Invitation {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  plan_id: string | null;
  payment_mode: 'box' | 'stripe';
  cash_collected: boolean;
  status: 'pending' | 'accepted' | 'revoked';
  expires_at: string;
  created_at: string;
  last_sent_at: string | null;
  last_send_error: string | null;
  send_count: number;
  next_due_date: string | null;
}

/** Lien vivant : le jeton n'étant stocké que haché, il n'existe qu'ici. */
interface FreshLink {
  invitationId: string;
  email: string;
  url: string;
  qr: string | null;
  emailState: 'idle' | 'sending' | 'sent' | 'failed';
  emailError: string | null;
}

function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: '2-digit' });
}

function rpcMessage(error: { message: string } | null): string | null {
  if (!error) return null;
  // Refus du plan de la box (#482) : traduit à partir du détail rendu par la base.
  const plan = planRefusEnClair(error);
  if (plan) return plan;
  const m = error.message;
  if (m.includes('INVITATION_EXISTS')) return 'Une invitation est déjà en attente pour cette adresse.';
  if (m.includes('PLAN_NOT_IN_BOX')) return 'Cette formule n’appartient pas à la box.';
  if (m.includes('INVALID_EMAIL')) return 'Adresse e-mail invalide.';
  if (m.includes('MEMBER_EXISTS')) return 'Cette personne est déjà membre de ta box.';
  if (m.includes('MEMBER_BANNED')) return 'Cette personne est exclue de la box.';
  if (m.includes('NOT_PENDING')) return 'Cette invitation n’est plus en attente : recrée-la.';
  if (m.includes('ALREADY_ACCEPTED')) return 'Cette invitation a déjà été utilisée.';
  if (m.includes('DUE_DATE_INVALID')) return 'Prochaine échéance invalide : choisis une date dans le calendrier.';
  if (m.includes('DUE_DATE_PAST')) return 'La prochaine échéance doit tomber après aujourd’hui.';
  if (m.includes('DUE_DATE_TOO_FAR')) return 'La prochaine échéance doit tomber dans les 12 mois.';
  if (m.includes('INVALID_DURATION')) return 'Choisis une durée payée de 1, 3 ou 12 mois.';
  if (m.includes('FORBIDDEN')) return 'Vous n’administrez pas cette box.';
  return m;
}

export default function InvitationsPage() {
  const router = useRouter();
  const { dialog, ask, inform } = useConfirmDialog();
  const [boxId, setBoxId] = useState<string | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Plan de la box : bandeau à 80 % de la limite, formulaire et import grisés à la limite.
  const { plan: boxPlan, loaded: planLu, reload: reloadPlan } = useBoxPlan(boxId);
  const bandeau = bandeauAthletes(boxPlan);
  const plein = bandeau?.niveau === 'atteinte';
  // Ventes au comptoir : plan Box. Sinon l'invitation se règle en ligne seulement.
  const sansComptoir = !!boxPlan && !boxPlan.droits.comptoir;
  const modes: ('box' | 'stripe')[] = sansComptoir ? ['stripe'] : ['box', 'stripe'];
  // Plan sans formules (Coach) : ni formule, ni mode de paiement, ni échéance à choisir.
  const sansFormule = sansFormules(boxPlan);
  // Après un refus de plan : le bandeau de limite (lu par l'écran) et le bandeau
  // du plan (rendu par le serveur) reprennent tous deux le vrai nombre d'athlètes.
  const rafraichirPlan = useCallback(() => { void reloadPlan(); router.refresh(); }, [reloadPlan, router]);
  useEffect(() => { if (sansComptoir) setPaymentMode('stripe'); }, [sansComptoir]);
  const [onlyToCollect, setOnlyToCollect] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [link, setLink] = useState<FreshLink | null>(null);
  const [copied, setCopied] = useState(false);

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [planId, setPlanId] = useState('');
  const [paymentMode, setPaymentMode] = useState<'box' | 'stripe'>('box');
  const [cashCollected, setCashCollected] = useState(false);
  // Comptoir P1 : durée payée d'une invitation « déjà encaissée ».
  const [cashMonths, setCashMonths] = useState(1);
  const [cashRequest, setCashRequest] = useState<CashPaymentRequest | null>(null);
  const [dueDate, setDueDate] = useState('');
  const [creating, setCreating] = useState(false);
  // Bornes du calendrier (la base revérifie) : du lendemain à 12 mois, heure de Paris.
  const dueBounds = useMemo(() => {
    const today = parisYmd(new Date());
    const tomorrow = new Date(Date.UTC(today.y, today.m - 1, today.d + 1));
    return {
      min: tomorrow.toISOString().slice(0, 10),
      max: ymdString(addMonths(today, 12)),
    };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { router.push('/login'); return; }
    const box = await getMyBox(supabase);
    if (!box) { router.push('/login'); return; }
    setBoxId(box.id);

    const [{ data: plansData }, { data: invitationsData, error: invError }] = await Promise.all([
      supabase.from('membership_plans')
        .select('id, name, price_cents, plan_type')
        .eq('box_id', box.id).eq('is_active', true)
        .order('sort_order', { ascending: true }),
      supabase.from('box_invitations')
        .select('id, email, first_name, last_name, plan_id, payment_mode, cash_collected, status, expires_at, created_at, last_sent_at, last_send_error, send_count, next_due_date')
        .eq('box_id', box.id)
        .order('created_at', { ascending: false }),
    ]);

    setPlans((plansData ?? []) as Plan[]);
    setInvitations((invitationsData ?? []) as Invitation[]);
    setError(invError ? invError.message : null);
    setLoading(false);
  }, [router]);

  useEffect(() => { load(); }, [load]);

  const openLink = useCallback(async (invitationId: string, to: string, token: string) => {
    // Le lien et le QR partent chez un adhérent : ils portent le domaine public,
    // pas l'origine du navigateur du gérant (preview Vercel, localhost).
    const url = `${SITE_URL}/rejoindre/${token}`;
    const qr = await QRCode.toDataURL(url, { width: 320, margin: 1 }).catch(() => null);
    setCopied(false);
    setLink({ invitationId, email: to, url, qr, emailState: 'idle', emailError: null });
  }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!boxId) return;
    setCreating(true);
    setError(null);
    const { data, error: rpcError } = await supabase.rpc('create_box_invitation', {
      p_box_id: boxId,
      p_email: email.trim().toLowerCase(),
      p_first_name: firstName.trim() || null,
      p_last_name: lastName.trim() || null,
      p_plan_id: sansFormule ? null : planId || null,
      p_payment_mode: paymentMode,
      p_cash_collected: paymentMode === 'box' && cashCollected,
      // Encaissement box : l'échéance est masquée, la durée payée la remplace.
      p_next_due_date: !sansFormule && paymentMode === 'stripe' ? dueDate || null : null,
      p_cash_months: cashMonths,
    });
    setCreating(false);

    const message = rpcMessage(rpcError);
    // Refus : la box a pu se remplir entre-temps, le bandeau se remet à jour.
    if (message) { setError(message); rafraichirPlan(); return; }

    const created = data as { id: string; token: string; email: string };
    setFirstName(''); setLastName(''); setEmail(''); setCashCollected(false); setDueDate(''); setCashMonths(1);
    await load();
    await openLink(created.id, created.email, created.token);
  }

  async function resend(invitation: Invitation) {
    setBusy(invitation.id);
    setError(null);
    const { data, error: rpcError } = await supabase.rpc('rotate_box_invitation_token', {
      p_invitation_id: invitation.id,
    });
    setBusy(null);
    const message = rpcMessage(rpcError);
    if (message) { setError(message); return; }
    const rotated = data as { token: string; email: string };
    await load();
    await openLink(invitation.id, rotated.email, rotated.token);
  }

  function askRevoke(invitation: Invitation) {
    const who = [invitation.first_name, invitation.last_name].filter(Boolean).join(' ') || invitation.email;
    ask({
      title: 'Révoquer cette invitation ?',
      element: `${who}${sansFormule ? '' : ` · ${planName(invitation.plan_id)}`}, valable jusqu’au ${fmtDate(invitation.expires_at)}`,
      body: 'Le lien envoyé ne fonctionnera plus. Pour inviter à nouveau cette personne, il faudra créer une nouvelle invitation.'
        + (invitation.cash_collected ? ' Le paiement déjà enregistré reste dans le journal des encaissements.' : ''),
      confirmLabel: 'Révoquer l’invitation',
      danger: true,
      run: () => revoke(invitation),
    });
  }

  async function revoke(invitation: Invitation) {
    setBusy(invitation.id);
    const { error: rpcError } = await supabase.rpc('revoke_box_invitation', {
      p_invitation_id: invitation.id,
    });
    setBusy(null);
    setError(rpcMessage(rpcError));
    await load();
  }

  // « Encaissé » : la fenêtre « Encaissement reçu » (durée, montant, période),
  // puis mark_box_invitation_paid avec la durée choisie.
  function askMarkPaid(invitation: Invitation) {
    const plan = plans.find(p => p.id === invitation.plan_id) ?? null;
    setCashRequest({
      target: { kind: 'invitation', invitationId: invitation.id },
      who: [invitation.first_name, invitation.last_name].filter(Boolean).join(' ') || invitation.email,
      planName: plan?.name ?? null,
      priceCents: plan?.price_cents ?? null,
      currentUntil: null,
    });
  }

  async function sendEmail() {
    if (!link) return;
    setLink({ ...link, emailState: 'sending', emailError: null });

    const token = link.url.split('/rejoindre/')[1] ?? '';
    let sent = false;
    let failure: string | null = null;
    try {
      const res = await fetch('/api/invitations/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ invitation_id: link.invitationId, token }),
      });
      const payload = await res.json().catch(() => ({}));
      const refusal = entryRefusalFrom(payload);
      if (refusal) void inform(entryRefusalInfo(refusal));
      sent = res.ok && payload?.sent === true;
      failure = sent ? null : (payload?.error ?? `Erreur ${res.status}`);
    } catch (err) {
      failure = err instanceof Error ? err.message : 'Envoi impossible';
    }

    // La trace passe par la RPC (soumise à is_box_admin), pas par la route.
    await supabase.rpc('mark_box_invitation_sent', {
      p_invitation_id: link.invitationId,
      p_error: failure,
    });

    setLink(prev => prev && prev.invitationId === link.invitationId
      ? { ...prev, emailState: sent ? 'sent' : 'failed', emailError: failure }
      : prev);
    await load();
  }

  const planName = useCallback(
    (id: string | null) => plans.find(p => p.id === id)?.name ?? 'Sans formule',
    [plans],
  );

  const toCollectCount = useMemo(
    () => invitations.filter(i => i.status === 'pending' && i.payment_mode === 'box' && !i.cash_collected).length,
    [invitations],
  );

  const visible = useMemo(
    () => (onlyToCollect
      ? invitations.filter(i => i.status === 'pending' && i.payment_mode === 'box' && !i.cash_collected)
      : invitations),
    [invitations, onlyToCollect],
  );

  // Tant que le plan n'est pas lu, la page attend : ni champs de formule montrés
  // puis retirés, ni formulaire incomplet, ni saut de mise en page.
  if (loading || (!!boxId && !planLu)) {
    return <div className="flex items-center justify-center py-24"><Loader2 className="animate-spin text-ax-text-muted" /></div>;
  }

  return (
    <div className="space-y-6">
      {dialog}
      <CashPaymentDialog request={cashRequest} onClose={() => setCashRequest(null)} onDone={load} />
      <div>
        <div className="flex items-center gap-3">
          <h1 className="font-display text-2xl font-medium uppercase tracking-wide text-ax-text">Invitations</h1>
          <HelpButton />
        </div>
        <p className="text-sm text-ax-text-secondary mt-1">
          Inscris un adhérent nominativement : il reçoit un lien personnel, choisit son pseudo et son mot de passe, et arrive dans ta box{sansFormule ? '.' : ' avec sa formule.'}
        </p>
      </div>

      <PlanLimitBanner bandeau={bandeau} />

      {error && (
        <div className="rounded-ax-control border border-ax-danger bg-ax-danger-soft px-4 py-3 text-sm text-ax-danger">{error}</div>
      )}

      <form onSubmit={create} aria-disabled={plein || undefined} className={`bg-ax-surface border border-ax-border rounded-ax-card p-5 ${plein ? 'opacity-75' : ''}`}>
        {/* Limite du plan atteinte : le formulaire reste lisible, mais grisé et inactif. */}
        <fieldset disabled={plein} className="space-y-4 min-w-0">
        <h2 className="text-sm font-bold text-ax-text flex items-center gap-2"><UserPlus size={15} /> Nouvelle invitation</h2>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <input className={INPUT_CLS} placeholder="Prénom" value={firstName} onChange={e => setFirstName(e.target.value)} />
          <input className={INPUT_CLS} placeholder="Nom" value={lastName} onChange={e => setLastName(e.target.value)} />
          <input className={INPUT_CLS} type="email" required placeholder="E-mail" value={email} onChange={e => setEmail(e.target.value)} />
        </div>

        {!sansFormule && (<>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <select className={INPUT_CLS} value={planId} onChange={e => setPlanId(e.target.value)}>
            <option value="">Sans formule</option>
            {plans.map(p => (
              <option key={p.id} value={p.id}>
                {p.name}{p.price_cents ? ` — ${(p.price_cents / 100).toFixed(2)} €` : ''}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-2">
            {modes.map(mode => (
              <button key={mode} type="button" onClick={() => setPaymentMode(mode)} aria-pressed={paymentMode === mode}
                className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-ax-control text-xs font-bold border transition-colors ${paymentMode === mode ? 'border-ax-input-border bg-ax-surface-secondary text-ax-text' : 'border-ax-border text-ax-text-secondary hover:text-ax-text'}`}>
                {mode === 'box' ? <Banknote size={13} /> : <CreditCard size={13} />}
                {mode === 'box' ? 'Encaissement box' : 'Paiement Stripe'}
              </button>
            ))}
          </div>
        </div>

        {paymentMode === 'box' ? (
          <>
            <label className="flex items-center gap-2 text-xs text-ax-text-secondary">
              <input type="checkbox" checked={cashCollected} onChange={e => setCashCollected(e.target.checked)} />
              Paiement déjà encaissé — le membre est actif dès qu’il crée son compte
            </label>
            {cashCollected && (() => {
              const price = plans.find(p => p.id === planId)?.price_cents ?? null;
              if (!isPayablePlan(price)) return <p className="text-xs text-ax-text-secondary" data-testid="duree-gratuite">{FREE_PLAN_NOTE}</p>;
              return (
                <div className="space-y-1.5" data-testid="duree-payee">
                  <p className="text-xs font-semibold text-ax-text" id="duree-payee">Durée payée</p>
                  <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-labelledby="duree-payee">
                    {COUNTER_DURATIONS.map(d => (
                      <button key={d} type="button" role="radio" aria-checked={cashMonths === d} onClick={() => setCashMonths(d)}
                        className={`min-h-9 px-4 rounded-ax-control border text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ax-focus ${cashMonths === d ? 'bg-ax-text text-ax-background border-ax-text' : 'bg-ax-surface text-ax-text border-ax-input-border hover:bg-ax-hover'}`}>
                        {d} mois
                      </button>
                    ))}
                  </div>
                  <p className="text-xs text-ax-text-secondary">
                    Accès jusqu’au {shortDate(counterPeriod(null, cashMonths).until)} · {euros(cashAmountCents(price!, cashMonths))} entrent dans le journal des encaissements. Le membre est prévenu avant la fin et invité à passer au paiement en ligne.
                  </p>
                </div>
              );
            })()}
          </>
        ) : (
          <p className="text-xs text-ax-text-muted">
            Le membre créera son compte puis paiera par Stripe. Il ne sera actif qu’une fois le paiement confirmé.
          </p>
        )}

        {paymentMode === 'stripe' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-start" data-testid="prochaine-echeance">
          <label className="block">
            <span className="block text-xs font-semibold text-ax-text-secondary mb-1.5">Prochaine échéance (facultatif)</span>
            <input type="date" className={INPUT_CLS} value={dueDate} min={dueBounds.min} max={dueBounds.max}
              onChange={e => setDueDate(e.target.value)} />
          </label>
          <p className="text-xs text-ax-text-muted md:pt-7">
            Pour un adhérent qui paie encore son ancienne salle : il enregistre sa carte ou son mandat SEPA, et rien n’est prélevé avant cette date.
          </p>
        </div>
        )}
        </>)}

        <button type="submit" disabled={creating || !email.trim()}
          className="flex items-center gap-2 px-4 py-2.5 rounded-ax-control bg-ax-text text-ax-background text-sm font-bold disabled:opacity-40">
          {creating ? <Loader2 size={15} className="animate-spin" /> : <UserPlus size={15} />} Créer l’invitation
        </button>
        </fieldset>
      </form>

      {boxId && (
        <CsvImport boxId={boxId} plans={plans} onImported={load} onPlanRefus={rafraichirPlan} sansFormule={sansFormule} disabled={plein} />
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button onClick={() => setOnlyToCollect(v => !v)} aria-pressed={onlyToCollect}
          className={`flex items-center gap-1.5 px-3 py-2 rounded-ax-control text-xs font-bold border transition-colors ${onlyToCollect ? 'border-ax-input-border bg-ax-surface-secondary text-ax-text' : 'border-ax-border text-ax-text-secondary hover:text-ax-text'}`}>
          <Banknote size={13} /> À encaisser{toCollectCount > 0 ? ` (${toCollectCount})` : ''}
        </button>
        <span className="text-xs text-ax-text-muted">{countOf(visible.length, 'invitation', 'invitations')}</span>
      </div>

      <div className="space-y-2">
        {visible.length === 0 && (
          <p className="text-xs text-ax-text-muted italic">Aucune invitation.</p>
        )}
        {visible.map(inv => {
          const expired = inv.status === 'pending' && new Date(inv.expires_at).getTime() < Date.now();
          const toCollect = inv.status === 'pending' && inv.payment_mode === 'box' && !inv.cash_collected;
          return (
            <div key={inv.id} className="bg-ax-surface border border-ax-border rounded-ax-control px-4 py-3 flex flex-wrap items-center gap-3">
              <div className="min-w-0 basis-[14rem] flex-1">
                <p className="text-sm font-semibold text-ax-text break-words">
                  {[inv.first_name, inv.last_name].filter(Boolean).join(' ') || inv.email}
                </p>
                <p className="text-xs text-ax-text-muted [overflow-wrap:anywhere]">{inv.email}{sansFormule ? '' : ` · ${planName(inv.plan_id)}`}</p>
              </div>

              <Badge
                variant={inv.status === 'accepted' ? 'success' : inv.status === 'revoked' ? 'neutral' : expired ? 'warning' : 'info'}
                className="text-[10px] font-bold px-2 py-1">
                {inv.status === 'accepted' ? 'Acceptée' : inv.status === 'revoked' ? 'Révoquée' : expired ? 'Expirée' : `Valide jusqu’au ${fmtDate(inv.expires_at)}`}
              </Badge>

              {toCollect && (
                <Badge variant="warning" className="text-[10px] font-bold px-2 py-1 gap-1">
                  <Banknote size={11} /> À encaisser
                </Badge>
              )}

              {!sansFormule && inv.payment_mode === 'stripe' && (
                <Badge variant="neutral" className="text-[10px] font-bold px-2 py-1 gap-1">
                  <CreditCard size={11} /> Stripe
                </Badge>
              )}

              {inv.next_due_date && (
                <Badge variant="neutral" className="text-[10px] font-bold px-2 py-1">
                  Échéance le {parisDate(inv.next_due_date, { day: 'numeric', month: 'short', year: '2-digit' })}
                </Badge>
              )}

              {inv.last_send_error ? (
                <Badge variant="danger" title={inv.last_send_error} className="text-[10px] font-bold px-2 py-1 gap-1">
                  <MailWarning size={11} className="shrink-0" /> e-mail non parti — utilise le QR ou le lien
                </Badge>
              ) : inv.last_sent_at ? (
                <Badge variant="neutral" className="text-[10px] font-bold px-2 py-1 gap-1">
                  <Mail size={11} /> envoyé le {fmtDate(inv.last_sent_at)}
                </Badge>
              ) : null}

              {inv.status === 'pending' && (
                <div className="flex flex-wrap items-center gap-1.5 ml-auto">
                  {toCollect && (
                    <button onClick={() => askMarkPaid(inv)} disabled={busy === inv.id}
                      className="flex items-center gap-1 px-2.5 py-1.5 rounded-ax-control bg-ax-text text-ax-background text-xs font-bold disabled:opacity-40">
                      <Banknote size={12} /> Encaissé
                    </button>
                  )}
                  <button onClick={() => resend(inv)} disabled={busy === inv.id}
                    title="Régénère le lien : l’ancien devient inutilisable"
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-ax-control border border-ax-border text-ax-text-secondary hover:text-ax-text text-xs font-bold disabled:opacity-40">
                    {busy === inv.id ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />} Relancer
                  </button>
                  <button onClick={() => askRevoke(inv)} disabled={busy === inv.id}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-ax-control border border-ax-border text-ax-text-secondary hover:text-ax-text text-xs font-bold disabled:opacity-40">
                    <Ban size={12} /> Révoquer
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {link && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ax-overlay backdrop-blur-ax-glass px-4">
          <div className="w-full max-w-md bg-ax-surface border border-ax-border rounded-ax-panel shadow-ax-panel p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-ax-text flex items-center gap-2"><QrCode size={15} /> Lien d’invitation</h3>
                <p className="text-xs text-ax-text-muted mt-1 [overflow-wrap:anywhere]">Pour {link.email}</p>
              </div>
              <button onClick={() => setLink(null)} aria-label="Fermer" className="shrink-0 p-1 rounded-ax-control text-ax-text-muted hover:text-ax-text hover:bg-ax-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ax-focus focus-visible:ring-offset-2 focus-visible:ring-offset-ax-surface"><X size={16} /></button>
            </div>

            <p className="text-xs text-ax-text-muted">
              Ce lien n’est affiché qu’une fois : il n’est pas conservé en clair. Tu pourras en régénérer un avec « Relancer ».
            </p>

            {link.qr && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={link.qr} alt="QR code du lien d’invitation" className="w-56 h-56 mx-auto rounded-ax-control bg-white p-2" />
            )}

            <div className="flex items-center gap-2">
              <input readOnly value={link.url} className={`${INPUT_CLS} text-xs`} />
              <button onClick={() => { navigator.clipboard.writeText(link.url); setCopied(true); }}
                className="flex items-center gap-1 px-3 py-2 rounded-ax-control bg-ax-text text-ax-background text-xs font-bold">
                {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copié' : 'Copier'}
              </button>
            </div>

            <button onClick={sendEmail} disabled={link.emailState === 'sending'}
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-ax-control border border-ax-border text-ax-text text-sm font-bold disabled:opacity-40">
              {link.emailState === 'sending' ? <Loader2 size={15} className="animate-spin" /> : <Mail size={15} />}
              Envoyer par e-mail
            </button>

            {link.emailState === 'sent' && (
              <p className="text-xs text-ax-text-secondary flex items-center gap-1.5"><Check size={13} /> E-mail envoyé à {link.email}.</p>
            )}
            {link.emailState === 'failed' && (
              <div className="rounded-ax-control border border-ax-border bg-ax-surface-secondary px-3 py-2">
                <p className="text-xs text-ax-text font-bold flex items-center gap-1.5">
                  <MailWarning size={13} /> E-mail non parti — utilise le QR code ou le lien.
                </p>
                <p className="text-[10px] text-ax-text-muted mt-1 break-all">{link.emailError}</p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
