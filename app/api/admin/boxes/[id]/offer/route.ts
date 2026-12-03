import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient, getServerUser } from '@/lib/supabase/server';
import { getPlatformStripe } from '@/lib/stripeSubscription';
import { logStripeError } from '@/lib/membership/server';
import { changeBoxOffer } from '@/lib/boxOffer';

/**
 * Offrir une box, ou cesser de l'offrir (#482) — `super_admin` seul, même
 * garde que la remise : un simple admin, un gérant, un coach, un athlète et
 * un visiteur sont refusés.
 *
 * POST { action: 'offrir' | 'ne_plus_offrir' }
 *
 * Le cœur est dans `lib/boxOffer.ts`.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getServerUser();
    const service = createServiceClient();
    const { data: profile } = user
      ? await service.from('profiles').select('role').eq('id', user.id).single()
      : { data: null };
    if (!user || profile?.role !== 'super_admin') {
      return NextResponse.json({ error: 'Réservé aux super administrateurs.' }, { status: 403 });
    }
    const { id } = await params;
    const body = await req.json().catch(() => null) as { action?: unknown } | null;
    const action = body?.action;
    if (action !== 'offrir' && action !== 'ne_plus_offrir') {
      return NextResponse.json({ error: 'action : offrir ou ne_plus_offrir' }, { status: 400 });
    }
    const r = await changeBoxOffer({ supabase: service, stripe: getPlatformStripe() }, id, action, user.id);
    if (!r.ok) return NextResponse.json({ error: r.message, code: r.code }, { status: r.status });
    return NextResponse.json({ offerte: r.offerte, plan: r.plan, trial_ends_at: r.trial_ends_at, remise_retiree: r.remise_retiree });
  } catch (err: unknown) {
    logStripeError('admin-box-offer', 'ecriture', err);
    return NextResponse.json({ error: 'L’opération a échoué. Recharge la fiche pour voir où en est la box.' }, { status: 500 });
  }
}
