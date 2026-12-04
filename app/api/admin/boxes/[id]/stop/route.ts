import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient, getServerUser } from '@/lib/supabase/server';
import { getPlatformStripe } from '@/lib/stripeSubscription';
import { logStripeError } from '@/lib/membership/server';
import { annulerArret, arreterAbonnement, readBoxStop, type StopResult } from '@/lib/boxStop';

const ROUTE = 'admin-box-stop';

/**
 * Arrêter l'abonnement AthleX d'une box (nbstyle69/AthleX-Manager#501) —
 * `super_admin` seul, même garde que la remise et l'offre : un simple admin,
 * un gérant, un coach, un athlète et un visiteur sont refusés.
 *
 * GET  → état de l'abonnement (base puis Stripe), arrêt programmé, historique.
 * POST { action: 'arreter', mode: 'period_end' | 'now', prevenir: boolean }
 *      { action: 'annuler', prevenir: boolean } : annule l'arrêt programmé par AthleX.
 *
 * `prevenir` : e-mail au gérant (case « Prévenir le gérant par e-mail »).
 * Les abonnements en ligne des adhérents suivent (#501) : arrêtés à la
 * confirmation de l'arrêt, repris à son annulation ; la réponse en donne les
 * nombres (traités, en échec). Un second « arreter » du même mode, sur un arrêt
 * déjà fait, reprend seulement les adhérents restants.
 * Le cœur est dans `lib/boxStop.ts`.
 */
async function checkSuperAdmin() {
  const user = await getServerUser();
  if (!user) return null;
  const service = createServiceClient();
  const { data: profile } = await service.from('profiles').select('role').eq('id', user.id).single();
  if (!profile || profile.role !== 'super_admin') return null;
  return user;
}

const INTERDIT = () => NextResponse.json({ error: 'Réservé aux super administrateurs.' }, { status: 403 });

function reponse(r: StopResult) {
  if (r.ok) return NextResponse.json({ mode: r.mode, effective_at: r.effective_at, email: r.email, adherents: r.adherents });
  return NextResponse.json({ error: r.message, code: r.code }, { status: r.status });
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await checkSuperAdmin();
    if (!user) return INTERDIT();
    const { id } = await params;
    const state = await readBoxStop({ supabase: createServiceClient(), stripe: getPlatformStripe() }, id);
    if (!state) return NextResponse.json({ error: 'Box introuvable.' }, { status: 404 });
    return NextResponse.json(state);
  } catch (err: unknown) {
    logStripeError(ROUTE, 'lecture', err);
    return NextResponse.json({ error: 'Lecture de l’abonnement impossible. Réessaie dans un instant.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await checkSuperAdmin();
    if (!user) return INTERDIT();
    const { id } = await params;
    const body = await req.json().catch(() => null) as Record<string, unknown> | null;
    const action = body?.action;
    const prevenir = body?.prevenir;
    if (typeof prevenir !== 'boolean') {
      return NextResponse.json({ error: 'prevenir : true ou false' }, { status: 400 });
    }
    const deps = { supabase: createServiceClient(), stripe: getPlatformStripe() };

    if (action === 'arreter') {
      const mode = body?.mode;
      if (mode !== 'period_end' && mode !== 'now') {
        return NextResponse.json({ error: 'mode : period_end ou now' }, { status: 400 });
      }
      return reponse(await arreterAbonnement(deps, id, mode, user.id, prevenir));
    }
    if (action === 'annuler') return reponse(await annulerArret(deps, id, user.id, prevenir));
    return NextResponse.json({ error: 'action : arreter ou annuler' }, { status: 400 });
  } catch (err: unknown) {
    logStripeError(ROUTE, 'ecriture', err);
    return NextResponse.json({ error: 'L’opération a échoué. Recharge la fiche pour voir où en est l’abonnement.' }, { status: 500 });
  }
}
