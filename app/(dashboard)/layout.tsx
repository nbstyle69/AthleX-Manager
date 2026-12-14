import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { createClient, createServiceClient, getActiveBox, getAdminBoxes, getBoxBillingState, getMyDestination, getServerUser } from '@/lib/supabase/server';
import { destinationPath } from '@/lib/auth/destination';
import { boxAccessState } from '@/lib/boxAccess';
import { syncBoxSubscriptionFromStripe } from '@/lib/syncBoxSubscription';
import PaymentFailedBanner from '@/components/PaymentFailedBanner';
import Sidebar from '@/components/layout/Sidebar';
import { MAIN_CONTENT_ID } from '@/components/layout/mainContent';
import SessionGate from '@/components/auth/SessionGate';
import TrialBanner from '@/components/TrialBanner';
import ArchiveScheduledBanner from '@/components/dashboard/ArchiveScheduledBanner';
import { loadArchiveBanner } from '@/lib/boxArchiveBanner';
import PaywallOverlay from '@/components/PaywallOverlay';
import MultiBoxUpgradeOverlay from '@/components/MultiBoxUpgradeOverlay';
import { getOwnerPricing } from '@/lib/owner-pricing';
import PlanBanner from '@/components/plan/PlanBanner';
import { ligneUsage, pagesMasquees, parseBoxPlan, pastillePlan } from '@/lib/planDroits';
import { PLANS } from '@/lib/plans';

/**
 * Messages non lus : mêmes règles que la tuile du dashboard (messages des
 * autres dans les groupes de la box depuis la dernière ouverture de /messages,
 * horodatée dans un cookie). Les groupes lus dépendent du titre : le coach ne
 * voit que ceux dont il est membre, la RLS s'en charge.
 */
async function countUnreadMessages(
  supabase: Awaited<ReturnType<typeof createClient>>,
  boxId: string,
  userId: string,
): Promise<number> {
  const { data: messageGroups } = await supabase
    .from('message_groups')
    .select('id')
    .eq('box_id', boxId);
  const groupIds = (messageGroups ?? []).map((g) => g.id);
  if (groupIds.length === 0) return 0;

  const messagesSeenAt = (await cookies()).get(`msg_seen_${boxId}`)?.value;
  let q = supabase
    .from('group_messages')
    .select('id', { count: 'exact', head: true })
    .in('group_id', groupIds)
    .neq('sender_id', userId);
  if (messagesSeenAt) q = q.gt('created_at', messagesSeenAt);
  const { count } = await q;
  return count ?? 0;
}

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const user = await getServerUser();
  if (!user) redirect('/login');

  const supabase = await createClient();

  // Admin → /admin : c'est la base qui le dit (get_my_destination).
  const { destination } = await getMyDestination();
  if (destination === 'admin') redirect(destinationPath(destination));

  const boxes = await getAdminBoxes(supabase);
  const box = await getActiveBox(supabase);
  // Aucune box administrée = un adhérent, pas un gérant mal configuré. Le
  // cul-de-sac « Box non configurée » lui annonçait une panne de sa box alors
  // qu'il n'en gère aucune : il part chez lui. `getAdminBoxes` lève sur panne
  // de la RPC, donc « zéro box » est bien un titre, pas une erreur avalée.
  if (!box) redirect('/compte');
  // Le sélecteur ne propose que les box du titre retenu : la base ne suit pas
  // un cookie qui désigne une box d'un autre titre (gérant de A, coach de B).
  const switchable = boxes
    .filter((b) => b.my_role === box.my_role)
    .map((b) => ({ id: b.id, name: b.name }));

  // Archivage programmé (PR 3) : bandeau pour le gérant et le staff, sans action.
  // Clé serveur : la date se lit aussi dans la facturation, fermée au coach.
  const archiveBanner = await loadArchiveBanner(createServiceClient(), { id: box.id, name: box.name });

  // Coach : périmètre `CoachTabs` (Whiteboard, Horaires, Messages) et rien
  // d'autre. La facturation de la box lui est refusée en lecture (RLS
  // `is_box_owner_admin`), donc on ne l'interroge pas : la lire renverrait
  // « aucun abonnement » et l'enfermerait derrière le paywall du gérant.
  if (box.my_role === 'coach') {
    return (
      <div className="min-h-screen bg-ax-background flex flex-col lg:flex-row">
        <Sidebar
          box={{ name: box.name, plan: 'none' }}
          email={user.email ?? ''}
          unreadCount={await countUnreadMessages(supabase, box.id, user.id)}
          boxes={switchable}
          activeBoxId={box.id}
          isOwnerAdmin={false}
        />
        <main id={MAIN_CONTENT_ID} tabIndex={-1} className="flex-1 lg:ml-60 min-h-screen p-4 sm:p-6 lg:p-8 overflow-y-auto outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ax-focus">
          {archiveBanner && <ArchiveScheduledBanner {...archiveBanner} />}
          <SessionGate>{children}</SessionGate>
        </main>
      </div>
    );
  }

  // Fetch subscription for this box
  const { data: sub } = await supabase
    .from('box_subscriptions')
    .select('*')
    .eq('box_id', box.id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const trialEndsAt = sub?.trial_ends_at ?? null;
  let subStatus = sub ? (sub.status as string) : 'none';

  // Accès : active / past_due (bandeau) / essai en cours ouvrent, le reste
  // verrouille. Ligne Stripe active dont la période est dépassée de plus de
  // 7 jours : on relit Stripe avant de trancher (le webhook a pu être manqué)
  // et on ne verrouille que si Stripe confirme. Une ligne offerte (manual)
  // n'est jamais resynchronisée. Voir lib/boxAccess.ts.
  let access = boxAccessState(sub);
  if (access.needsResync) {
    try {
      const synced = await syncBoxSubscriptionFromStripe(createServiceClient(), box.id);
      if (synced.updated) {
        subStatus = synced.status;
        access = boxAccessState({ ...sub, status: synced.status, current_period_end: synced.current_period_end });
      }
    } catch (err) {
      console.error('resync au rendu échouée, accès maintenu :', err);
    }
  }
  const daysLeft = Math.max(0, access.daysLeft);

  // Owner-level Solo/Multi entitlement. Additional boxes are locked behind the
  // Multi plan; the Multi plan also supersedes the legacy per-box paywall.
  const billing = await getBoxBillingState({ id: box.id, owner_id: box.owner_id });

  const legacyLocked = access.locked;
  const showPaymentFailed = access.banner === 'past_due' || billing.ownerPastDue;

  // Primary box: keep legacy gate unless Multi already covers it.
  // Additional box: gated purely by the Multi plan.
  const locked = billing.requiresMulti
    ? false // handled by the Multi upgrade overlay below
    : billing.coveredByMulti
      ? false
      : legacyLocked;

  // Support: unread replies for this box, and admin inbox visibility/unread.
  const { count: supportUnread } = await supabase
    .from('support_tickets')
    .select('id', { count: 'exact', head: true })
    .eq('box_id', box.id)
    .eq('requester_unread', true);

  const unreadMessages = await countUnreadMessages(supabase, box.id, user.id);

  // Invitations « à encaisser » : mode comptoir, paiement pas encore encaissé.
  const { count: invitationsToCollect } = await supabase
    .from('box_invitations')
    .select('id', { count: 'exact', head: true })
    .eq('box_id', box.id)
    .eq('status', 'pending')
    .eq('payment_mode', 'box')
    .eq('cash_collected', false);

  const { data: isSupportAdmin } = await supabase.rpc('is_support_admin');
  let supportAdminUnread = 0;
  if (isSupportAdmin) {
    const { count } = await supabase
      .from('support_tickets')
      .select('id', { count: 'exact', head: true })
      .eq('admin_unread', true);
    supportAdminUnread = count ?? 0;
  }

  // Plan de la box (#482) : menus et bandeau du plan. Lecture en échec : rien
  // n'est masqué, la base refuse toujours ce que le plan n'inclut pas.
  const { data: planData, error: planError } = await supabase.rpc('get_box_plan_droits', { p_box_id: box.id });
  if (planError) console.error('get_box_plan_droits a échoué :', planError.code ?? 'error');
  const boxPlan = planError ? null : parseBoxPlan(planData);

  // Resolve Multi-box amounts from Stripe only when the upgrade overlay is shown.
  const ownerPricing = billing.requiresMulti
    ? await getOwnerPricing()
    : { basePrice: 0, extraPerBox: 0 };

  return (
    <div className="min-h-screen bg-ax-background flex flex-col lg:flex-row">
      <Sidebar
        box={{ name: box.name, plan: (sub?.plan_tier as string) ?? 'none', planName: pastillePlan(sub?.plan_tier as string | undefined, boxPlan) }}
        email={user.email ?? ''}
        unreadCount={unreadMessages}
        supportUnread={supportUnread ?? 0}
        invitationsToCollect={invitationsToCollect ?? 0}
        isSupportAdmin={!!isSupportAdmin}
        supportAdminUnread={supportAdminUnread}
        boxes={switchable}
        activeBoxId={box.id}
        isOwnerAdmin
        hiddenHrefs={pagesMasquees(boxPlan)}
      />
      <main id={MAIN_CONTENT_ID} tabIndex={-1} className="flex-1 lg:ml-60 min-h-screen p-4 sm:p-6 lg:p-8 overflow-y-auto outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ax-focus">
        {showPaymentFailed ? (
          <PaymentFailedBanner boxId={box.id} />
        ) : (
          <TrialBanner
            status={subStatus}
            daysLeft={daysLeft}
            trialEndsAt={trialEndsAt}
            isEarlyAdopter={sub?.is_early_adopter ?? false}
            boxId={box.id}
          />
        )}
        {boxPlan && (
          <PlanBanner
            boxId={box.id}
            plan={boxPlan.plan}
            planLabel={PLANS[boxPlan.plan].label}
            usage={ligneUsage(boxPlan)}
            active={!showPaymentFailed && subStatus === 'active'}
          />
        )}
        {archiveBanner && <ArchiveScheduledBanner {...archiveBanner} />}
        <SessionGate>{children}</SessionGate>
      </main>
      {locked && <PaywallOverlay boxId={box.id} trialEndsAt={trialEndsAt} />}
      {billing.requiresMulti && (
        <MultiBoxUpgradeOverlay
          boxName={box.name}
          boxCount={billing.boxCount}
          primaryBoxId={boxes[0]?.id ?? null}
          basePrice={ownerPricing.basePrice}
          extraPerBox={ownerPricing.extraPerBox}
        />
      )}
    </div>
  );
}
