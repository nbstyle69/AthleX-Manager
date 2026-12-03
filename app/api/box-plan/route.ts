import { NextRequest, NextResponse } from 'next/server';
import { requireBoxOwner } from '@/lib/requireBoxOwner';
import { refuseClosedBox } from '@/lib/boxEntryGuard';
import { isPlanId, planFromDatabase } from '@/lib/plans';
import { getPlatformStripe } from '@/lib/stripeSubscription';
import { PlanPriceMissingError } from '@/lib/stripe/planPrices';
import { logStripeError } from '@/lib/membership/server';
import { PLAN_CHANGE_MESSAGES, changeBoxPlan, readBoxPlanContext } from '@/lib/boxPlanChange';

const ROUTE = 'box-plan';

/**
 * Plan d'une box — réservé au gérant de la box (un co-gérant ou un coach est refusé).
 *
 * GET  ?box_id=…            → `{ plan }`, lu en base : la page de paiement
 *                             (/pricing?box_id=…) n'a besoin que de lui.
 * GET  ?box_id=…&detail=1   → l'état complet pour « Changer de plan » : plan,
 *                             période, situation, refus éventuel, descente
 *                             programmée. Lu en base PUIS chez Stripe.
 * POST { box_id, plan }     → change de plan (#482, lot 5 PR 3). Le plan visé
 *                             est la seule chose que le navigateur envoie.
 */
export async function GET(req: NextRequest) {
  try {
    const boxId = req.nextUrl.searchParams.get('box_id');
    const guard = await requireBoxOwner(boxId);
    if (!guard.ok) return guard.response;

    if (req.nextUrl.searchParams.get('detail') === '1') {
      const { state } = await readBoxPlanContext({ supabase: guard.service, stripe: getPlatformStripe() }, boxId as string);
      return NextResponse.json({
        ...state,
        refus_message: state.refus ? PLAN_CHANGE_MESSAGES[state.refus] : null,
      });
    }

    const { data: sub, error } = await guard.service.from('box_subscriptions')
      .select('plan')
      .eq('box_id', boxId as string)
      .maybeSingle();
    if (error) throw new Error(error.message);

    // Une box sans ligne est en plan box, comme dans la base.
    return NextResponse.json({ plan: planFromDatabase((sub as { plan?: unknown } | null)?.plan) });
  } catch (err: unknown) {
    logStripeError(ROUTE, 'lecture', err);
    return NextResponse.json({ error: 'Lecture du plan impossible' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const boxId = body?.box_id;
    const guard = await requireBoxOwner(boxId);
    if (!guard.ok) return guard.response;

    if (!isPlanId(body?.plan)) {
      return NextResponse.json({ error: 'Plan inconnu' }, { status: 400 });
    }

    // Box archivée ou en archivage programmé : refus, avant tout appel Stripe.
    const refus = await refuseClosedBox(guard.service, boxId, 'abonnement_box');
    if (refus) return refus;

    const result = await changeBoxPlan({ supabase: guard.service, stripe: getPlatformStripe() }, boxId, body.plan);
    if (!result.ok) {
      return NextResponse.json(
        { error: result.message, code: result.code, ...(result.refus ? { refus: result.refus } : {}) },
        { status: result.status },
      );
    }
    return NextResponse.json(result);
  } catch (err: unknown) {
    if (err instanceof PlanPriceMissingError) {
      // Déjà journalisée avec sa clé de recherche.
      return NextResponse.json(
        { error: 'Ce tarif est momentanément indisponible. Réessaie plus tard ou contacte le support AthleX.' },
        { status: 503 },
      );
    }
    logStripeError(ROUTE, 'changement', err);
    return NextResponse.json({ error: 'Le changement de plan a échoué. Rien n’a changé : réessaie dans un instant.' }, { status: 500 });
  }
}
