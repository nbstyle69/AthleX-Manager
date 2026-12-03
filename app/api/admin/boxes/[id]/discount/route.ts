import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient, getServerUser } from '@/lib/supabase/server';
import { getPlatformStripe } from '@/lib/stripeSubscription';
import { logStripeError } from '@/lib/membership/server';
import { parseDiscountInput } from '@/lib/boxDiscount';
import { poserRemise, readBoxDiscount, reessayerRemise, retirerRemise, type DiscountResult } from '@/lib/boxDiscountServer';

const ROUTE = 'admin-box-discount';

/**
 * Remise sur l'abonnement AthleX d'une box (#482, lot 5 PR 6) — `super_admin`
 * seul : un simple admin, un gérant, un coach, un athlète et un visiteur sont
 * refusés. Le gérant ne voit ni ne règle rien de tout cela.
 *
 * GET  → plan, prix, remise active (lue en base PUIS chez Stripe), historique.
 * POST { action: 'poser', percent_off, duration, duration_months }
 *      { action: 'modifier', … } : retirer puis poser, deux lignes au journal ;
 *      { action: 'reessayer' }   : rejoue Stripe pour une remise réservée ;
 *      { action: 'retirer' }.
 *
 * Le cœur est dans `lib/boxDiscountServer.ts`.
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

function reponse(r: DiscountResult) {
  if (r.ok) return NextResponse.json(r.state);
  return NextResponse.json({ error: r.message, code: r.code, ...(r.field ? { field: r.field } : {}) }, { status: r.status });
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await checkSuperAdmin();
    if (!user) return INTERDIT();
    const { id } = await params;
    const state = await readBoxDiscount({ supabase: createServiceClient(), stripe: getPlatformStripe() }, id);
    if (!state) return NextResponse.json({ error: 'Box introuvable.' }, { status: 404 });
    return NextResponse.json(state);
  } catch (err: unknown) {
    logStripeError(ROUTE, 'lecture', err);
    return NextResponse.json({ error: 'Lecture de la remise impossible. Réessaie dans un instant.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await checkSuperAdmin();
    if (!user) return INTERDIT();
    const { id } = await params;
    const body = await req.json().catch(() => null) as Record<string, unknown> | null;
    const action = body?.action;
    const deps = { supabase: createServiceClient(), stripe: getPlatformStripe() };

    if (action === 'poser' || action === 'modifier') {
      const saisie = parseDiscountInput(body);
      if (!saisie.ok) return NextResponse.json({ error: saisie.message, code: 'REMISE_INVALIDE', field: saisie.field }, { status: 400 });
      return reponse(await poserRemise(deps, id, saisie.value, user.id, action === 'modifier'));
    }
    if (action === 'reessayer') return reponse(await reessayerRemise(deps, id));
    if (action === 'retirer') return reponse(await retirerRemise(deps, id, user.id));
    return NextResponse.json({ error: 'action : poser, modifier, reessayer ou retirer' }, { status: 400 });
  } catch (err: unknown) {
    logStripeError(ROUTE, 'ecriture', err);
    return NextResponse.json({ error: 'L’opération a échoué. Recharge la fiche pour voir où en est la remise.' }, { status: 500 });
  }
}
