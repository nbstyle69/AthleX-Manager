import { NextRequest, NextResponse } from 'next/server';
import Stripe from 'stripe';
import { requireBoxOwner } from '@/lib/requireBoxOwner';
import { SITE_URL } from '@/lib/site-url';
import { refuseClosedBox } from '@/lib/boxEntryGuard';
import { TRIAL_DAYS, parseBillingPeriod, planFromDatabase } from '@/lib/plans';
import { PlanPriceMissingError, resolvePlanPriceId } from '@/lib/stripe/planPrices';
import { activeDiscountCoupon } from '@/lib/boxDiscountServer';
import { BOX_OFFERTE_SOUSCRIPTION } from '@/lib/boxOffer';

function getStripe() {
  return new Stripe(process.env.STRIPE_SECRET_KEY!, {
    apiVersion: '2023-10-16' as any,
  });
}

export async function POST(req: NextRequest) {
  const stripe = getStripe();
  try {
    // Le corps ne porte que la box et la période. Le plan facturé est celui de
    // la box, lu en base plus bas : il n'est jamais reçu du navigateur.
    const body = await req.json();
    const box_id = body?.box_id;
    const billing = parseBillingPeriod(body?.billing);
    if (!billing) {
      return NextResponse.json({ error: 'Période de facturation inconnue' }, { status: 400 });
    }

    const guard = await requireBoxOwner(box_id);
    if (!guard.ok) return guard.response;
    const supabase = guard.service;

    // Archivage (PR 2) : box archivée ou en archivage programmé → refus.
    const refus = await refuseClosedBox(supabase, box_id, 'abonnement_box');
    if (refus) return refus;

    // Get box + owner info
    const { data: box, error: boxErr } = await supabase
      .from('boxes')
      .select('id, owner_id, name')
      .eq('id', box_id)
      .single();

    if (boxErr || !box) {
      return NextResponse.json({ error: 'Box not found' }, { status: 404 });
    }

    // Get owner email
    const { data: profile } = await supabase
      .from('profiles')
      .select('email')
      .eq('id', (box as any).owner_id)
      .single();

    // Get or create subscription record
    const { data: sub } = await supabase.from('box_subscriptions')
      .select('stripe_customer_id, is_early_adopter, status, trial_ends_at, plan, billing_source')
      .eq('box_id', box_id)
      .maybeSingle();

    // Box offerte (#482) : son abonnement est tenu par AthleX, rien ne se souscrit ici.
    if ((sub as { billing_source?: string | null } | null)?.billing_source === 'manual') {
      return NextResponse.json({ error: BOX_OFFERTE_SOUSCRIPTION, code: 'BOX_OFFERTE' }, { status: 409 });
    }

    let customerId = sub?.stripe_customer_id;

    if (!customerId) {
      const customer = await stripe.customers.create({
        email: (profile as any)?.email ?? undefined,
        metadata: {
          box_id: box_id,
          box_name: (box as any).name,
          supabase_owner_id: (box as any).owner_id,
        },
      });
      customerId = customer.id;

      if (sub) {
        // Record exists but no customer → update
        await supabase.from('box_subscriptions')
          .update({ stripe_customer_id: customerId })
          .eq('box_id', box_id);
      } else {
        // No record at all → create one
        await supabase.from('box_subscriptions')
          .insert({
            box_id: box_id,
            status: 'trialing',
            stripe_customer_id: customerId,
            plan_tier: 'complete',
            trial_ends_at: new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000).toISOString(),
            is_early_adopter: false,
          });
      }
    }

    // Calculate remaining trial days
    let trialPeriodDays: number | undefined;
    if (sub?.status === 'trialing' && sub?.trial_ends_at) {
      const remaining = Math.ceil(
        (new Date(sub.trial_ends_at).getTime() - Date.now()) / (1000 * 60 * 60 * 24)
      );
      trialPeriodDays = Math.max(remaining, 0) || undefined;
    }

    // Une box sans ligne est en plan box, comme dans la base.
    const plan = planFromDatabase((sub as { plan?: unknown } | null)?.plan);
    const priceId = await resolvePlanPriceId(stripe, plan, billing);
    const baseUrl = SITE_URL;
    // Remise posée par AthleX sur cette box (PR 6) : son bon est appliqué à la
    // souscription. Il vient de la base, jamais du navigateur.
    const bonRemise = await activeDiscountCoupon(supabase, box_id);

    const session = await stripe.checkout.sessions.create({
      customer: customerId,
      mode: 'subscription',
      payment_method_types: ['card'],
      line_items: [{ price: priceId, quantity: 1 }],
      ...(bonRemise ? { discounts: [{ coupon: bonRemise }] } : {}),
      ...(trialPeriodDays && trialPeriodDays > 0
        ? { subscription_data: { trial_period_days: trialPeriodDays } }
        : {}),
      success_url: `${baseUrl}/pricing/success?box_id=${box_id}`,
      cancel_url: `${baseUrl}/pricing?box_id=${box_id}`,
      metadata: {
        box_id: box_id,
        supabase_owner_id: (box as any).owner_id,
      },
    });

    return NextResponse.json({ url: session.url });
  } catch (err: any) {
    if (err instanceof PlanPriceMissingError) {
      // Déjà journalisée avec sa clé de recherche : aucun autre prix n'est essayé.
      return NextResponse.json(
        { error: 'Ce tarif est momentanément indisponible. Réessaie plus tard ou contacte le support AthleX.' },
        { status: 503 },
      );
    }
    console.error('create-checkout error:', err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
