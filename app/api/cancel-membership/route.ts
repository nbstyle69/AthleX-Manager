import { NextResponse } from 'next/server';
import Stripe from 'stripe';
import { createServiceClient, getServerUser } from '@/lib/supabase/server';
import { detachPlanChange } from '@/lib/membership/server';
import { ATHLEX_ARRET_KEY } from '@/lib/stripe/stopSubscription';

function getStripe() {
  return new Stripe(process.env.STRIPE_SECRET_KEY!, {
    apiVersion: '2023-10-16' as any,
  });
}

const ACTIVE_STATUSES = ['active', 'trialing', 'past_due'];

/**
 * Résilie l'abonnement de salle de l'utilisateur connecté à la fin de la période.
 * L'identité vient du cookie de session (sb-access-token) — un utilisateur ne peut
 * résilier que son propre abonnement.
 */
export async function POST() {
  const stripe = getStripe();
  try {
    const user = await getServerUser();
    if (!user?.id) {
      return NextResponse.json({ error: 'Non authentifié.' }, { status: 401 });
    }

    const supabase = createServiceClient();

    const { data: memberRaw } = await supabase.from('box_members')
      .select('id, box_id, subscription_status, stripe_subscription_id, commitment_end_date')
      .eq('member_id', user.id)
      .not('stripe_subscription_id', 'is', null)
      .order('joined_at', { ascending: false });

    const members = (memberRaw ?? []) as {
      id: string; box_id: string; subscription_status: string | null;
      stripe_subscription_id: string | null; commitment_end_date: string | null;
    }[];
    const m = members.find(x => ACTIVE_STATUSES.includes(x.subscription_status ?? '')) ?? null;

    if (!m?.stripe_subscription_id) {
      return NextResponse.json({ error: 'Aucun abonnement actif à résilier.' }, { status: 404 });
    }

    // Engagement encore en cours → la résiliation classique est bloquée.
    // L'athlète doit passer par une demande de résiliation anticipée (justificatif).
    if (m.commitment_end_date && new Date(m.commitment_end_date) > new Date()) {
      return NextResponse.json(
        {
          error: 'ENGAGEMENT_ACTIVE',
          commitment_end_date: m.commitment_end_date,
          message: 'Ton abonnement est engagé jusqu\'à cette date. Fais une demande de résiliation anticipée sur justificatif.',
        },
        { status: 409 },
      );
    }

    const { data: box } = await supabase
      .from('boxes')
      .select('stripe_account_id')
      .eq('id', m.box_id)
      .single();
    const stripeAccount = (box as { stripe_account_id: string | null } | null)?.stripe_account_id;
    if (!stripeAccount) {
      return NextResponse.json({ error: 'Compte de paiement de la box introuvable.' }, { status: 409 });
    }

    // Résilier annule le changement de formule programmé (et Stripe refuse de
    // modifier l'annulation d'un abonnement piloté par un échéancier).
    await detachPlanChange({ stripeAccount, subscriptionId: m.stripe_subscription_id, motif: 'resiliation' });
    // La marque dit que l'adhérent a résilié lui-même : un arrêt de box antérieur
    // ne sera jamais repris par-dessus (#501), même si l'abonnement était déjà en
    // fin de période (Stripe n'en garderait alors aucun autre signe).
    await stripe.subscriptions.update(
      m.stripe_subscription_id,
      { cancel_at_period_end: true, metadata: { [ATHLEX_ARRET_KEY]: 'adherent' } },
      { stripeAccount },
    );

    return NextResponse.json({ ok: true });
  } catch (err: any) {
    console.error('cancel-membership error:', err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
