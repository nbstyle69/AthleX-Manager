import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createClient, createServiceClient, getAdminBoxes, getMyDestination, getServerUser } from '@/lib/supabase/server';
import { DESTINATION_ROUTE } from '@/lib/auth/destination';
import { OFFRES_PUBLIQUES } from '@/lib/plans';
import { CreditCard, Ticket, Dumbbell, CalendarClock, Search, Building2 } from 'lucide-react';
import AccountProfileForm from './AccountProfileForm';
import ManageSubscription from './ManageSubscription';
import { selectMembership, type MembershipBillingRow } from '@/lib/compte/membership';
import { parisDate } from '@/lib/datetime';
import { readOverview, type MembershipOverview } from '@/lib/membership/overview';
import { getConnectStripe, loadPendingCancellation } from '@/lib/membership/server';
import { counterAccessView } from '@/lib/compte/counterAccess';
import { perMonthSuffix } from '@/lib/monthlyPrice';

export const dynamic = 'force-dynamic';

interface ProfileRow {
  id: string; username: string | null;
  full_name: string | null; bio: string | null; avatar_url: string | null;
}

interface PlanRef {
  name: string | null; color: string | null; price_cents: number | null;
  is_active: boolean | null; plan_type: string | null; commitment_months: number | null;
  description: string | null; max_sessions_per_week: number | null; terms: string | null;
}

/** Colonnes ajoutées par le comptoir P1 (get_my_membership_billing). */
interface CounterBillingColumns {
  past_due_since?: string | null;
  has_stripe_subscription?: boolean | null;
  cash_access_until?: string | null;
  box_sells_online?: boolean | null;
}
interface BoxRef { id: string; name: string | null; slug: string | null; terms_pdf_url?: string | null }

interface CreditRow {
  id: string; credits_total: number; credits_used: number;
  expires_at: string; status: string;
  plan: { name: string | null; plan_type: string | null } | { name: string | null; plan_type: string | null }[] | null;
  box: BoxRef | BoxRef[] | null;
}

interface ProgramRow {
  id: string; status: string | null; purchased_at: string | null; amount_cents: number | null;
  program: { title: string | null } | { title: string | null }[] | null;
}

function one<T>(v: T | T[] | null): T | null {
  if (!v) return null;
  return Array.isArray(v) ? (v[0] ?? null) : v;
}

function fmtPrice(cents: number | null | undefined): string {
  if (!cents) return '—';
  return (cents / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', minimumFractionDigits: cents % 100 === 0 ? 0 : 2 });
}

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  return parisDate(iso, { day: '2-digit', month: 'short', year: 'numeric' });
}

const SUB_STATUS_LABEL: Record<string, string> = {
  active: 'Actif', trialing: 'Essai', past_due: 'Paiement en retard',
  canceled: 'Arrêté', cancelled: 'Arrêté', unpaid: 'Impayé', incomplete: 'Incomplet',
  expired: 'Accès terminé',
};

export default async function AccountPage() {
  const user = await getServerUser();
  if (!user) redirect('/login');

  const supabase = await createClient();

  // Lecture de SON profil par RPC : `full_name` n'est plus lisible en colonne
  // par `authenticated` (Lot 0-bis), et un droit de colonne révoqué fait
  // échouer toute la requête qui le mentionne. L'e-mail du compte connecté
  // vient de la session auth, qui le porte déjà.
  const { data: profileRows } = await supabase.rpc('get_my_profile');
  // Ce que ce compte administre déjà : décide si on propose « Créer ma box »
  // ou « Mon Manager ». C'est le seul chemin d'un athlète vers le rôle de
  // gérant (issue #342) : le tunnel d'inscription refuse un compte existant.
  const adminBoxes = await getAdminBoxes(supabase);
  const ownsBox = adminBoxes.some((b) => b.my_role === 'owner');
  // « Mon Manager » : pour tout compte que la base envoie au Manager, gérant
  // comme coach. Le lien passe par la route de destination, qui choisit la
  // page et la box.
  const { destination } = await getMyDestination();
  const hasManager = destination === 'manager_owner' || destination === 'manager_coach';
  const profile = ((profileRows ?? []) as ProfileRow[])[0] ?? null;

  // Son propre abonnement : les colonnes nominatives (plan_id, subscription_*,
  // amount_cents) ne sont plus lisibles en direct (Lot 6). La RPC filtre sur
  // auth.uid() côté serveur — l'appelant ne choisit pas de qui il lit.
  const { data: billingRaw } = await supabase.rpc('get_my_membership_billing');
  const selection = selectMembership((billingRaw ?? []) as (MembershipBillingRow & CounterBillingColumns)[]);
  const activeSub = selection.membership;
  // Un encaissement au comptoir pose aussi subscription_status ('active', puis
  // 'expired') : seul un abonnement Stripe fait une adhésion « en ligne ».
  const stripeBacked = selection.stripeBacked && activeSub?.has_stripe_subscription !== false;

  // « Mon abonnement » : la même lecture serveur que /api/membership/overview
  // (formules proposables, changement programmé, demande en attente, motif de
  // blocage, moyen de paiement). Indisponible : la section reste lisible, sans actions.
  let overview: MembershipOverview | null = null;
  if (activeSub?.status === 'active') {
    try {
      overview = await readOverview(createServiceClient(), getConnectStripe(), user.id);
    } catch (err) {
      console.error('compte: overview indisponible', err instanceof Error ? err.message : 'error');
    }
  }
  // Demande de résiliation anticipée en attente (#519) : remplace le bouton par son état.
  const cancellationRequestPending = activeSub?.status === 'active'
    ? await loadPendingCancellation(createServiceClient(), activeSub.box_id, user.id)
    : null;

  // La formule et la box se lisent à la clé de l'adhérent : `member_see_plans`
  // sert aussi une formule désactivée, et les colonnes publiques de `boxes`
  // sont lisibles sans session.
  let subPlan: PlanRef | null = null;
  let subBox: BoxRef | null = null;
  if (activeSub) {
    const [planRes, boxRes] = await Promise.all([
      activeSub.plan_id
        ? supabase.from('membership_plans')
            .select('name, color, price_cents, is_active, plan_type, commitment_months, description, max_sessions_per_week, terms')
            .eq('id', activeSub.plan_id).maybeSingle()
        : Promise.resolve({ data: null }),
      supabase.from('boxes').select('id, name, slug, terms_pdf_url').eq('id', activeSub.box_id).maybeSingle(),
    ]);
    subPlan = (planRes.data ?? null) as PlanRef | null;
    subBox = (boxRes.data ?? null) as BoxRef | null;
  }

  // Comptoir P1 : accès payé à la box (date de fin, fin proche, accès terminé).
  const counter = activeSub
    ? counterAccessView(
        {
          has_stripe_subscription: activeSub.has_stripe_subscription ?? null,
          cash_access_until: activeSub.cash_access_until ?? null,
          subscription_status: activeSub.subscription_status,
          box_sells_online: activeSub.box_sells_online ?? null,
        },
        !!subPlan?.is_active && (subPlan.price_cents ?? 0) > 0 && (subPlan.plan_type ?? 'subscription') === 'subscription',
      )
    : null;

  const { data: creditRaw } = await supabase
    .from('member_class_credits')
    .select('id, credits_total, credits_used, expires_at, status, plan:membership_plans(name, plan_type), box:boxes(id, name, slug)')
    .eq('member_id', user.id)
    .order('created_at', { ascending: false });
  const credits = (creditRaw ?? []) as CreditRow[];

  const { data: programRaw } = await supabase
    .from('program_members')
    .select('id, status, purchased_at, amount_cents, program:programs(title)')
    .eq('user_id', user.id)
    .order('purchased_at', { ascending: false });
  const programs = (programRaw ?? []) as ProgramRow[];

  return (
    <div className="max-w-3xl mx-auto px-4 py-10 space-y-8">
      <div>
        <h1 className="text-2xl font-black text-white tracking-tight">Mon compte</h1>
        <p className="text-sm text-gray-400 mt-1">Gère tes informations, ton abonnement et tes crédits de séances.</p>
      </div>

      {/* Infos personnelles */}
      <section className="bg-[#111] border border-white/[0.06] rounded-2xl p-6">
        <h2 className="text-base font-black text-white mb-4">Informations personnelles</h2>
        <AccountProfileForm
          userId={user.id}
          email={user.email ?? ''}
          username={profile?.username ?? ''}
          fullName={profile?.full_name ?? ''}
          bio={profile?.bio ?? ''}
          avatarUrl={profile?.avatar_url ?? ''}
        />
      </section>

      {/* Abonnement */}
      <section className="bg-[#111] border border-white/[0.06] rounded-2xl p-6">
        <h2 className="text-base font-black text-white mb-4 flex items-center gap-2">
          <CreditCard size={18} className="text-emerald-400" /> Abonnement
        </h2>
        {activeSub ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-white font-bold">{subPlan?.name ?? 'Formule'}</p>
                <p className="text-xs text-gray-500">{subBox?.name ?? 'Ma box'}</p>
              </div>
              <div className="text-right">
                <span className={`text-[11px] px-2 py-0.5 rounded-md font-bold ${
                  counter?.kind === 'ended' ? 'bg-red-500/10 text-red-400'
                  : !stripeBacked ? (activeSub.status === 'active' ? 'bg-emerald-500/10 text-emerald-400' : 'bg-gray-500/10 text-gray-400')
                  : ['active', 'trialing'].includes(activeSub.subscription_status ?? '') ? 'bg-emerald-500/10 text-emerald-400'
                  : activeSub.subscription_status === 'past_due' ? 'bg-amber-500/10 text-amber-400'
                  : 'bg-red-500/10 text-red-400'}`}>
                  {counter?.kind === 'ended'
                    ? SUB_STATUS_LABEL.expired
                    : stripeBacked
                    ? (SUB_STATUS_LABEL[activeSub.subscription_status ?? ''] ?? activeSub.subscription_status)
                    : (activeSub.status === 'active' ? 'Adhésion active' : 'Adhésion inactive')}
                </span>
                <p className="text-sm font-black text-white mt-1">{fmtPrice(activeSub.amount_cents ?? subPlan?.price_cents)}<span className="text-[10px] text-gray-500">{perMonthSuffix()}</span></p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 text-xs text-gray-500">
              <CalendarClock size={13} />{' '}
              {stripeBacked
                ? <>Prochaine échéance : {fmtDate(activeSub.subscription_current_period_end)}</>
                : counter
                ? <span data-testid="ligne-acces-comptoir">{counter.line}</span>
                : <>Sans abonnement en ligne — formule attribuée ou payée à la box{activeSub.joined_at ? ` depuis le ${fmtDate(activeSub.joined_at)}` : ''}</>}
            </div>
            {overview?.mode === 'online' && overview.payment_method && (
              <div className="flex items-center gap-1.5 text-xs text-gray-500" data-testid="moyen-de-paiement">
                <CreditCard size={13} /> Moyen de paiement : {overview.payment_method}
              </div>
            )}
            {overview && (
            <ManageSubscription
              overview={overview}
              pastDueSince={activeSub.past_due_since ?? null}
              boxId={activeSub.box_id}
              commitmentEndDate={activeSub.commitment_end_date}
              cancelAtPeriodEnd={!!activeSub.subscription_cancel_at_period_end}
              periodEnd={activeSub.subscription_current_period_end}
              paused={!!activeSub.subscription_paused}
              pauseResumesAt={activeSub.pause_resumes_at}
              termsPdfUrl={subBox?.terms_pdf_url ?? null}
              cancellationRequestPending={cancellationRequestPending}
              counter={counter && {
                view: counter,
                subscribe: activeSub.plan_id && counter.cta ? {
                  planId: activeSub.plan_id,
                  planName: subPlan?.name ?? 'Formule',
                  priceLabel: fmtPrice(subPlan?.price_cents),
                  commitmentMonths: subPlan?.commitment_months ?? 0,
                  description: subPlan?.description ?? null,
                  maxSessionsPerWeek: subPlan?.max_sessions_per_week ?? null,
                  terms: subPlan?.terms ?? null,
                  termsPdfUrl: subBox?.terms_pdf_url ?? null,
                  otherPlansHref: subBox?.slug ? `/box/${subBox.slug}` : null,
                  cashUntil: counter.kind === 'ended' ? null : counter.until,
                } : null,
              }}
            />
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-gray-500">Aucun abonnement actif. Trouve ta box pour t'abonner ou prendre une offre.</p>
            <Link
              href="/box"
              className="inline-flex items-center gap-2 bg-white hover:bg-gray-100 text-[#0A0A0A] text-sm font-bold px-4 py-2.5 rounded-xl transition-colors"
            >
              <Search size={15} /> Trouver une box
            </Link>
          </div>
        )}
      </section>

      {/* Ma box : l'accès au Manager, et le chemin par lequel un athlète devient gérant */}
      {(hasManager || !ownsBox) && (
        <section className="bg-[#111] border border-white/[0.06] rounded-2xl p-6" data-testid="section-ma-box">
          <h2 className="text-base font-black text-white mb-4 flex items-center gap-2">
            <Building2 size={18} className="text-emerald-400" /> Ma box
          </h2>
          {hasManager && (
            <div className="space-y-3">
              <p className="text-sm text-gray-500">
                {ownsBox
                  ? `Tu gères ${adminBoxes.length > 1 ? 'des box' : `la box ${adminBoxes[0]?.name ?? ''}`}.`
                  : `Tu es coach ${adminBoxes.length > 1 ? 'de plusieurs box' : `de la box ${adminBoxes[0]?.name ?? ''}`}.`}
              </p>
              {/* Une route serveur qui redirige : lien plein, pas de navigation client. */}
              <a href={DESTINATION_ROUTE} className="inline-flex items-center gap-2 bg-white hover:bg-gray-100 text-[#0A0A0A] text-sm font-bold px-4 py-2.5 rounded-xl transition-colors" data-testid="mon-manager">
                <Building2 size={15} /> Mon Manager
              </a>
            </div>
          )}
          {!ownsBox && (
            <div className={hasManager ? 'space-y-3 mt-5' : 'space-y-3'}>
              <p className="text-sm text-gray-500">Tu gères une salle ? Crée ta box depuis ce compte : tu en deviens le gérant, ton historique d&apos;athlète reste intact.</p>
              <Link href={OFFRES_PUBLIQUES ? '/pricing' : '/compte/creer-ma-box'} className="inline-flex items-center gap-2 border border-white/20 hover:border-white/40 text-white text-sm font-bold px-4 py-2.5 rounded-xl transition-colors" data-testid="creer-ma-box-lien">
                <Building2 size={15} /> Créer ma box
              </Link>
            </div>
          )}
        </section>
      )}

      {/* Crédits : Drop-in & Carnet */}
      <section className="bg-[#111] border border-white/[0.06] rounded-2xl p-6">
        <h2 className="text-base font-black text-white mb-4 flex items-center gap-2">
          <Ticket size={18} className="text-blue-400" /> Drop-in & Carnets
        </h2>
        {credits.length === 0 ? (
          <p className="text-sm text-gray-500">Aucun crédit de séance. Achète un Drop-in ou un carnet sur la page de ta box.</p>
        ) : (
          <div className="grid gap-3">
            {credits.map(c => {
              const plan = one(c.plan);
              const box = one(c.box);
              const remaining = Math.max(0, c.credits_total - c.credits_used);
              const expired = new Date(c.expires_at) < new Date();
              const usable = c.status === 'active' && remaining > 0 && !expired;
              return (
                <div key={c.id} className={`border rounded-xl p-4 ${usable ? 'border-white/[0.08]' : 'border-white/[0.04] opacity-60'}`}>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className={`text-[10px] px-2 py-0.5 rounded-md font-bold ${plan?.plan_type === 'drop_in' ? 'bg-blue-500/10 text-blue-400' : 'bg-purple-500/10 text-purple-400'}`}>
                        {plan?.plan_type === 'drop_in' ? 'Drop-in' : 'Carnet'}
                      </span>
                      <span className="text-white font-bold text-sm">{plan?.name ?? 'Crédits'}</span>
                    </div>
                    <span className="text-sm font-black text-white">{remaining}<span className="text-xs text-gray-500">/{c.credits_total}</span></span>
                  </div>
                  <p className="text-xs text-gray-500 mt-1">{box?.name ?? 'Ma box'}</p>
                  <p className="text-xs mt-1">
                    {expired
                      ? <span className="text-red-400">Expiré le {fmtDate(c.expires_at)}</span>
                      : remaining === 0
                      ? <span className="text-amber-400">Épuisé</span>
                      : <span className="text-gray-500">Valable jusqu'au {fmtDate(c.expires_at)}</span>}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Programmes achetés */}
      <section className="bg-[#111] border border-white/[0.06] rounded-2xl p-6">
        <h2 className="text-base font-black text-white mb-4 flex items-center gap-2">
          <Dumbbell size={18} className="text-white" /> Mes programmes
        </h2>
        {programs.length === 0 ? (
          <p className="text-sm text-gray-500">Aucun programme acheté.</p>
        ) : (
          <div className="grid gap-2">
            {programs.map(pr => {
              const prog = one(pr.program);
              return (
                <div key={pr.id} className="flex items-center justify-between border border-white/[0.06] rounded-xl px-4 py-3">
                  <span className="text-sm text-white font-semibold">{prog?.title ?? 'Programme'}</span>
                  <span className="text-xs text-gray-500">{fmtDate(pr.purchased_at)}</span>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
