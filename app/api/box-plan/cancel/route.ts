import { NextRequest, NextResponse } from 'next/server';
import { requireBoxOwner } from '@/lib/requireBoxOwner';
import { getPlatformStripe } from '@/lib/stripeSubscription';
import { logStripeError } from '@/lib/membership/server';
import { cancelScheduledDescent } from '@/lib/boxPlanChange';

/**
 * Annule la descente de plan programmée (#482, lot 5 PR 3). Réservé au gérant
 * de la box. L'état est lu chez Stripe ; sans descente programmée, rien n'est
 * fait et la réponse le dit (rejouable).
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const boxId = body?.box_id;
    const guard = await requireBoxOwner(boxId);
    if (!guard.ok) return guard.response;

    const result = await cancelScheduledDescent({ supabase: guard.service, stripe: getPlatformStripe() }, boxId);
    if (!result.ok) {
      return NextResponse.json({ error: result.message, code: result.code }, { status: result.status });
    }
    return NextResponse.json(result);
  } catch (err: unknown) {
    logStripeError('box-plan/cancel', 'annulation', err);
    return NextResponse.json({ error: 'L’annulation a échoué : réessaie dans un instant.' }, { status: 500 });
  }
}
