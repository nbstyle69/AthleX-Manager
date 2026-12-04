import { NextRequest, NextResponse } from 'next/server';
import { getRequestUser } from '@/lib/auth/requestUser';
import { createServiceClient } from '@/lib/supabase/server';
import { getConnectStripe, logStripeError, optionalBoxId, releaseSchedule } from '@/lib/membership/server';
import { stopSubscription } from '@/lib/stripe/stopSubscription';
import { sendMemberEmail } from '@/lib/members/stopMembership';
import {
  type Acces, type AbonnementStripe, type Adhesion, type LigneJournal, type Raison, arreterAbonnements,
} from '@/lib/members/adherentStop';
import { textesArretAdherent } from '@/lib/members/adherentStopEmail';

const ROUTE = 'me/stop-my-subscriptions';
const LIGNE = 'id, applied_at, email_claimed_at, notified_at';

/**
 * POST /api/me/stop-my-subscriptions — l'adhérent arrête lui-même ses
 * abonnements de salle en ligne, à la fin de la période payée, avant de
 * quitter sa box ou de supprimer son compte (nbstyle69/athlex-app#673).
 *
 * Appelant : cookie du site ou Bearer de l'app (`getRequestUser`) ; jamais
 * un identifiant lu dans le corps. Corps : `{ reason: 'leave_box', box_id }`
 * ou `{ reason: 'delete_account' }`.
 *
 * 200 : `{ ok: true, boxes: [{ box_id, statut, fin, email }] }`.
 * 409 `STOP_FAILED` dès qu'une box échoue (les autres sont tentées) : l'app ne
 * supprime alors pas le compte. 401 sans session, 400 corps invalide, 404 sans
 * adhésion dans la box (départ).
 *
 * N'efface ni adhésion ni compte ; n'écrit ni `box_members` ni
 * `box_manager_notifications` (la base dépose « member_left » quand l'arrêt
 * est marqué fait). Logique : lib/members/adherentStop.ts.
 */
export async function POST(req: NextRequest) {
  const user = await getRequestUser(req);
  if (!user?.id) return NextResponse.json({ error: 'Non authentifié.' }, { status: 401 });

  const body = await req.json().catch(() => null);
  const reason = body?.reason as Raison | undefined;
  if (reason !== 'leave_box' && reason !== 'delete_account') {
    return NextResponse.json({ error: 'INVALID_BODY' }, { status: 400 });
  }
  let boxId: string | undefined;
  if (reason === 'leave_box') {
    const b = optionalBoxId(body?.box_id);
    if (!b) return NextResponse.json({ error: 'INVALID_BOX_ID' }, { status: 400 });
    boxId = b;
  }

  const acces = accesReels();
  try {
    const { trouvees, resultats } = await arreterAbonnements(acces, { userId: user.id, raison: reason, boxId }, textesArretAdherent);
    if (reason === 'leave_box' && trouvees === 0) {
      return NextResponse.json({ error: 'NOT_MEMBER' }, { status: 404 });
    }
    const echecs = resultats.filter((r) => 'code' in r);
    if (echecs.length > 0) {
      return NextResponse.json({ code: 'STOP_FAILED', box_ids: echecs.map((r) => r.box_id), boxes: resultats }, { status: 409 });
    }
    return NextResponse.json({ ok: true, boxes: resultats });
  } catch (err) {
    // Lecture des adhésions impossible : rien n'a été tenté.
    acces.journaliser('adherent-stop:lecture_adhesions', err);
    return NextResponse.json({ code: 'STOP_FAILED', box_ids: boxId ? [boxId] : [] }, { status: 409 });
  }
}

function accesReels(): Acces {
  const service = createServiceClient();
  const stripe = getConnectStripe();
  const lever = (code: string, error: unknown) => {
    if (error) throw Object.assign(new Error(code), { code: (error as { code?: string }).code ?? null });
  };
  return {
    depot: {
      async adhesions(userId, boxId) {
        let q = service.from('box_members')
          .select('id, box_id, member_id, stripe_subscription_id, stripe_schedule_id')
          .eq('member_id', userId);
        if (boxId) q = q.eq('box_id', boxId);
        const { data, error } = await q;
        lever('lecture_adhesions', error);
        return (data ?? []) as Adhesion[];
      },
      async boxPaiement(boxId) {
        const { data, error } = await service.from('boxes')
          .select('name, stripe_account_id, contact_email').eq('id', boxId).maybeSingle();
        lever('lecture_box', error);
        return data as any;
      },
      async profil(userId) {
        const { data } = await service.from('profiles').select('email, username, full_name').eq('id', userId).maybeSingle();
        return data as any;
      },
      async reserver(a: Adhesion, appliedAt) {
        const { data, error } = await service.from('box_member_subscription_actions').insert({
          box_id: a.box_id, box_member_id: a.id, member_id: a.member_id, actor_id: a.member_id,
          action: 'stop', mode: 'period_end', refund_cents: 0, motif: 'adherent',
          stripe_subscription_id: a.stripe_subscription_id, applied_at: appliedAt,
        }).select(LIGNE).single();
        if ((error as { code?: string } | null)?.code === '23505') return { conflit: true as const };
        lever('reservation', error);
        return { ligne: data as LigneJournal };
      },
      async ligneAdherent(subscriptionId) {
        const { data, error } = await service.from('box_member_subscription_actions')
          .select(LIGNE).eq('stripe_subscription_id', subscriptionId).eq('motif', 'adherent').maybeSingle();
        lever('relecture_journal', error);
        return data as LigneJournal | null;
      },
      async marquerFait(id) {
        const { data, error } = await service.from('box_member_subscription_actions')
          .update({ applied_at: new Date().toISOString() }).eq('id', id).is('applied_at', null).select('id');
        lever('marque_fait', error);
        return (data ?? []).length === 1;
      },
      async reserverEmail(id) {
        const { data, error } = await service.from('box_member_subscription_actions')
          .update({ email_claimed_at: new Date().toISOString() })
          .eq('id', id).is('email_claimed_at', null).not('applied_at', 'is', null).select('id');
        lever('reservation_email', error);
        return (data ?? []).length === 1;
      },
      async marquerEnvoye(id) {
        const { error } = await service.from('box_member_subscription_actions')
          .update({ notified_at: new Date().toISOString() }).eq('id', id).is('notified_at', null);
        lever('marque_envoye', error);
      },
    },
    stripe: {
      async lire(stripeAccount, subscriptionId) {
        const s: any = await stripe.subscriptions.retrieve(subscriptionId, {}, { stripeAccount });
        const item = s?.items?.data?.[0];
        return {
          id: s.id,
          status: s.status,
          cancel_at_period_end: !!s.cancel_at_period_end,
          cancel_at: s.cancel_at ?? null,
          current_period_end: s.current_period_end ?? item?.current_period_end ?? null,
          trial_end: s.trial_end ?? null,
          schedule: typeof s.schedule === 'string' ? s.schedule : s.schedule?.id ?? null,
        } satisfies AbonnementStripe;
      },
      async echeancier(stripeAccount, scheduleId) {
        const s = await stripe.subscriptionSchedules.retrieve(scheduleId, {}, { stripeAccount });
        return { status: s.status, metadata: (s.metadata ?? null) as Record<string, string> | null };
      },
      async relacher(stripeAccount, scheduleId) {
        await releaseSchedule(stripe, scheduleId, 'adherent', stripeAccount);
      },
      async arreter(stripeAccount, subscriptionId, idempotencyKey) {
        await stopSubscription({
          stripeAccount, subscriptionId, mode: 'period_end', idempotencyKey, source: 'adherent', detach: false,
        });
      },
    },
    envoyerEmail: (e) => sendMemberEmail({ ...e, tag: 'adherent-stop' }),
    journaliser(etape, err) {
      if (err === undefined) console.error(`${ROUTE} ${etape}`);
      else logStripeError(ROUTE, etape, err);
    },
    maintenant: () => new Date().toISOString(),
  };
}
