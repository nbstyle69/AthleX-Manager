import { NextRequest, NextResponse } from 'next/server';
import { requireBoxOwner } from '@/lib/requireBoxOwner';
import { planFromDatabase } from '@/lib/plans';

/**
 * Plan de la box, pour sa page de paiement (/pricing?box_id=…).
 *
 * Réservé au gérant de la box (même garde que la création de la session de
 * paiement). Le plan est lu en base : c'est lui que `create-checkout`
 * facturera, quel que soit le navigateur.
 */
export async function GET(req: NextRequest) {
  try {
    const boxId = req.nextUrl.searchParams.get('box_id');
    const guard = await requireBoxOwner(boxId);
    if (!guard.ok) return guard.response;

    const { data: sub, error } = await guard.service.from('box_subscriptions')
      .select('plan')
      .eq('box_id', boxId as string)
      .maybeSingle();
    if (error) throw new Error(error.message);

    // Une box sans ligne est en plan box, comme dans la base.
    return NextResponse.json({ plan: planFromDatabase((sub as { plan?: unknown } | null)?.plan) });
  } catch (err: unknown) {
    console.error('box-plan error:', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Lecture du plan impossible' }, { status: 500 });
  }
}
