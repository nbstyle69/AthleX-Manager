import { NextRequest, NextResponse } from 'next/server';
import Stripe from 'stripe';
import { createServiceClient, getServerUser } from '@/lib/supabase/server';
import { isBoxOwnerAdmin } from '@/lib/isBoxOwnerAdmin';
import { planRefusEnClair } from '@/lib/planRefus';

function getStripe() {
  return new Stripe(process.env.STRIPE_SECRET_KEY!, {
    apiVersion: '2023-10-16' as any,
  });
}

interface PromoRow {
  id: string;
  box_id: string;
  is_active: boolean;
  stripe_coupon_id: string | null;
  stripe_promotion_code_id: string | null;
}

async function loadAuthorized(id: string) {
  const user = await getServerUser();
  if (!user?.id) return { error: NextResponse.json({ error: 'Non authentifié.' }, { status: 401 }) } as const;

  const supabase = createServiceClient();
  const { data } = await supabase
    .from('membership_promo_codes')
    .select('id, box_id, is_active, stripe_coupon_id, stripe_promotion_code_id')
    .eq('id', id)
    .maybeSingle();
  const promo = data as PromoRow | null;
  if (!promo) return { error: NextResponse.json({ error: 'Code introuvable.' }, { status: 404 }) } as const;

  if (!(await isBoxOwnerAdmin(supabase, user.id, promo.box_id))) {
    return { error: NextResponse.json({ error: 'Non autorisé pour cette box.' }, { status: 403 }) } as const;
  }

  const { data: box } = await supabase
    .from('boxes')
    .select('stripe_account_id')
    .eq('id', promo.box_id)
    .single();
  const stripeAccount = (box as { stripe_account_id: string | null } | null)?.stripe_account_id ?? null;

  return { error: null as null, supabase, promo, stripeAccount };
}

/**
 * Active / désactive un code promo (#541). Principe : tout écart entre Stripe
 * et la base reste du côté sûr, c'est-à-dire un code inutilisable au paiement.
 * - Réactivation : la base d'abord. Un refus du plan de la box (PLAN_LIMITE,
 *   déclencheur à la modification) arrête tout, sans appel Stripe. Stripe
 *   ensuite ; s'il échoue, la base reprend son état d'avant.
 * - Désactivation : Stripe d'abord. S'il échoue, rien n'est écrit en base. Si
 *   la base échoue ensuite, le code est déjà inutilisable et la réponse le dit.
 * Jamais « ok » sur un état divergent.
 * Pas de clé d'idempotence : poser `active` est idempotent par nature, et une
 * clé tirée de l'état (aucun compteur de version en base) rejouerait une
 * réponse périmée sur un aller-retour en moins de 24 h.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const stripe = getStripe();
  try {
    const { id } = await params;
    const ctx = await loadAuthorized(id);
    if (ctx.error) return ctx.error;
    const { supabase, promo, stripeAccount } = ctx;

    const { is_active } = await req.json();
    const active = Boolean(is_active);

    const promotionCodeId = stripeAccount ? promo.stripe_promotion_code_id : null;
    const poserChezStripe = () =>
      stripe.promotionCodes.update(promotionCodeId!, { active }, { stripeAccount: stripeAccount! });
    const poserEnBase = (valeur: boolean) =>
      supabase.from('membership_promo_codes').update({ is_active: valeur }).eq('id', promo.id);

    if (!active && promotionCodeId) {
      try {
        await poserChezStripe();
      } catch (err: any) {
        console.error('promo-codes PATCH : échec Stripe à la désactivation', {
          promo_id: promo.id, stripe_code: err?.code ?? null, stripe_type: err?.type ?? null,
        });
        return NextResponse.json(
          { error: 'Stripe n’a pas pu désactiver le code. Rien n’a changé, réessaie dans un instant.' },
          { status: 502 },
        );
      }
    }

    const { error: updErr } = await poserEnBase(active);
    if (updErr) {
      const plan = planRefusEnClair(updErr);
      if (plan && active) return NextResponse.json({ error: plan, code: 'PLAN_LIMITE' }, { status: 409 });
      const stripeInactif = !active && promotionCodeId != null;
      console.error('promo-codes PATCH : écriture refusée', {
        promo_id: promo.id, code: updErr.code, stripe_inactif: stripeInactif,
      });
      return NextResponse.json(
        {
          error: stripeInactif
            ? 'Le code est désactivé chez Stripe, l’écran n’a pas pu être mis à jour : recharge.'
            : 'Le code n’a pas pu être modifié. Rien n’a changé.',
        },
        { status: 500 },
      );
    }

    if (active && promotionCodeId) {
      try {
        await poserChezStripe();
      } catch (err: any) {
        const { error: backErr } = await poserEnBase(promo.is_active);
        console.error('promo-codes PATCH : échec Stripe à la réactivation', {
          promo_id: promo.id, stripe_code: err?.code ?? null, stripe_type: err?.type ?? null, base_restauree: !backErr,
        });
        return NextResponse.json(
          {
            error: backErr
              ? 'Stripe n’a pas pu activer le code, et son état n’a pas pu être rétabli : réessaie, puis contacte le support si l’erreur revient.'
              : 'Stripe n’a pas pu activer le code. Rien n’a changé, réessaie dans un instant.',
          },
          { status: 502 },
        );
      }
    }

    return NextResponse.json({ ok: true, is_active: active });
  } catch (err: any) {
    console.error('promo-codes PATCH error:', err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

/** Supprime un code promo : coupon Stripe supprimé (invalide le code) + ligne DB. */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const stripe = getStripe();
  try {
    const { id } = await params;
    const ctx = await loadAuthorized(id);
    if (ctx.error) return ctx.error;
    const { supabase, promo, stripeAccount } = ctx;

    if (promo.stripe_coupon_id && stripeAccount) {
      // Supprimer le coupon invalide définitivement le promotion code associé.
      // Un échec n'est plus avalé (S4, B6) : le code resterait utilisable chez
      // Stripe alors qu'il aurait disparu de l'écran. Un coupon déjà absent
      // (`resource_missing`, suppression rejouée) vaut succès : c'est
      // l'idempotence d'un DELETE, où Stripe n'accepte pas de clé.
      // Paramètres puis options : le SDK est positionnel. `{ stripeAccount }` en
      // 2e argument viserait la plateforme, dont le 404 passerait pour un succès.
      try {
        await stripe.coupons.del(promo.stripe_coupon_id, {}, { stripeAccount });
      } catch (err: any) {
        if (err?.code !== 'resource_missing') {
          return NextResponse.json(
            { error: `Stripe n’a pas pu désactiver le code : ${String(err?.message ?? 'erreur inconnue').replace(/\.$/, '')}. Rien n’a été supprimé.` },
            { status: 502 },
          );
        }
      }
    }

    const { error: deleteError } = await supabase.from('membership_promo_codes').delete().eq('id', promo.id);
    if (deleteError) {
      return NextResponse.json({ error: deleteError.message }, { status: 500 });
    }

    return NextResponse.json({ ok: true });
  } catch (err: any) {
    console.error('promo-codes DELETE error:', err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
