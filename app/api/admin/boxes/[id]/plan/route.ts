import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient, getServerUser } from '@/lib/supabase/server';
import { isPlanId } from '@/lib/plans';
import { changeOfferedPlan } from '@/lib/boxOfferedPlan';

/**
 * Plan d'une box offerte (#482, lot 5 PR 6) — `super_admin` seul. Une box
 * abonnée par Stripe est refusée : son plan suit son abonnement.
 *
 * POST { plan: 'coach' | 'coach_plus' | 'box' }
 *
 * Le cœur est dans `lib/boxOfferedPlan.ts`.
 */
async function checkSuperAdmin() {
  const user = await getServerUser();
  if (!user) return null;
  const service = createServiceClient();
  const { data: profile } = await service.from('profiles').select('role').eq('id', user.id).single();
  if (!profile || profile.role !== 'super_admin') return null;
  return user;
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await checkSuperAdmin();
    if (!user) return NextResponse.json({ error: 'Réservé aux super administrateurs.' }, { status: 403 });

    const { id } = await params;
    const body = await req.json().catch(() => null) as { plan?: unknown } | null;
    if (!isPlanId(body?.plan)) return NextResponse.json({ error: 'Plan inconnu' }, { status: 400 });

    const r = await changeOfferedPlan(createServiceClient(), id, body.plan, user.id);
    if (!r.ok) {
      return NextResponse.json({ error: r.message, code: r.code, ...(r.refus ? { refus: r.refus } : {}) }, { status: r.status });
    }
    return NextResponse.json({ plan: r.plan });
  } catch (err: any) {
    console.error('admin-box-plan error', JSON.stringify({ code: err?.code ?? null }));
    return NextResponse.json({ error: 'Le changement de plan a échoué. Rien n’a changé : réessaie dans un instant.' }, { status: 500 });
  }
}
