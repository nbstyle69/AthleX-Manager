import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient, getServerUser } from '@/lib/supabase/server';
import { boxPlanInfo, type BoxSubscriptionTier } from '@/lib/boxPlanTier';
import { TRIAL_DAYS, parseRequestedPlan } from '@/lib/plans';
import { OFFER_MESSAGES } from '@/lib/boxOffer';
import { envoyerInvitation, invitationEnAttente, proprietaireParEmail } from '@/lib/ownerInvitation';

async function checkAdmin() {
  const user = await getServerUser();
  if (!user) return null;
  const service = createServiceClient();
  const { data: profile } = await service.from('profiles').select('role').eq('id', user.id).single();
  if (!profile || !['super_admin', 'admin'].includes(profile.role)) return null;
  return { ...user, role: profile.role as string };
}

export async function GET(req: NextRequest) {
  const user = await checkAdmin();
  if (!user) return NextResponse.json({ error: 'Non autorisé' }, { status: 403 });

  const supabase = createServiceClient();
  // `?archived=1` bascule la liste sur les archivées. Le service role contourne
  // la policy `boxes_hide_archived`, donc le filtre est explicite ici — c'est
  // aussi ce qui permet de rouvrir une box archivée.
  const wantArchived = new URL(req.url).searchParams.get('archived') === '1';

  const base = () => supabase
    .from('boxes')
    .select('*, owner:profiles!boxes_owner_id_fkey(username)')
    .order('created_at', { ascending: false });

  // Tant que la migration `20261224` n'est pas appliquée, la colonne n'existe
  // pas : la liste normale reste juste (aucune box n'est archivée), et l'onglet
  // Archivées est simplement vide.
  let { data: boxes, error } = await (wantArchived
    ? base().not('archived_at', 'is', null)
    : base().is('archived_at', null));
  if (error && (error.code === '42703' || error.code === 'PGRST204')) {
    if (wantArchived) { boxes = []; error = null; }
    else ({ data: boxes, error } = await base());
  }
  const { data: subs } = await supabase.from('box_subscriptions').select('*');
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const allSubs = (subs ?? []) as BoxSubscriptionTier[];
  const boxesWithTier = (boxes ?? []).map(b => ({
    ...b,
    ...boxPlanInfo(allSubs.filter(s => s.box_id === b.id)),
  }));

  // Gérants invités qui ne sont jamais venus : un appel par propriétaire.
  // ponytail: N appels à l'API auth ; une liste paginée si les box se comptent en centaines.
  const ownerIds = Array.from(new Set(boxesWithTier.map((b: any) => b.owner_id).filter(Boolean))) as string[];
  const enAttente = new Set<string>();
  await Promise.all(ownerIds.map(async (id) => {
    const { data } = await supabase.auth.admin.getUserById(id);
    if (invitationEnAttente(data?.user)) enAttente.add(id);
  }));
  return NextResponse.json(boxesWithTier.map((b: any) => ({ ...b, invitation_en_attente: enAttente.has(b.owner_id) })));
}

/**
 * Création d'une box depuis /admin.
 *
 * Propriétaire : `owner_id` (compte trouvé par son pseudo), ou `owner_email` :
 * le compte de cet e-mail s'il existe, sinon un compte invité, qui reçoit un
 * e-mail pour choisir son mot de passe (`lib/ownerInvitation.ts`).
 * `plan` : coach, coach_plus ou box (box par défaut).
 * `regime` : `essai` (14 jours, par défaut) ou `offerte` (super_admin seul,
 * comme « Offrir cette box », et seulement pour la première box du gérant).
 */
export async function POST(req: NextRequest) {
  const user = await checkAdmin();
  if (!user) return NextResponse.json({ error: 'Non autorisé' }, { status: 403 });

  const supabase = createServiceClient();
  const body = await req.json();

  const { name, description, city, invite_code, owner_email } = body;
  let owner_id: string | undefined = body.owner_id;

  if (!name || !(owner_id || owner_email) || !invite_code) {
    return NextResponse.json({ error: 'name, owner_id (ou owner_email) and invite_code are required' }, { status: 400 });
  }
  const plan = parseRequestedPlan(body.plan);
  if (!plan) return NextResponse.json({ error: 'Plan inconnu.' }, { status: 400 });
  const regime = body.regime ?? 'essai';
  if (regime !== 'essai' && regime !== 'offerte') {
    return NextResponse.json({ error: 'Régime : essai ou offerte.' }, { status: 400 });
  }
  if (regime === 'offerte' && user.role !== 'super_admin') {
    return NextResponse.json({ error: 'Offrir une box est réservé aux super administrateurs.' }, { status: 403 });
  }

  // Compte invité créé par cette requête : supprimé si la box échoue.
  let invite: { hashedToken: string } | null = null;
  if (!owner_id) {
    const p = await proprietaireParEmail(supabase as any, String(owner_email));
    if (!p.ok) return NextResponse.json({ error: p.error }, { status: p.status });
    owner_id = p.ownerId;
    invite = p.invite;
  }
  const ownerId: string = owner_id;
  const annulerInvite = async () => { if (invite) await supabase.auth.admin.deleteUser(ownerId); };

  // Une box offerte est la première de son gérant (les suivantes dépendent de l'option Multi).
  if (regime === 'offerte' && !invite) {
    const { data: owned } = await supabase.from('boxes').select('id').eq('owner_id', ownerId).limit(1);
    if (owned?.length) {
      return NextResponse.json({ error: OFFER_MESSAGES.BOX_SUPPLEMENTAIRE, code: 'BOX_SUPPLEMENTAIRE' }, { status: 409 });
    }
  }

  const { data, error } = await supabase.from('boxes').insert({
    name,
    description: description || null,
    city: city || null,
    owner_id: ownerId,
    invite_code,
    is_active: true,
  }).select().single();

  if (error) {
    await annulerInvite();
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  // Le propriétaire devient membre, puis la box reçoit sa ligne d'abonnement :
  // l'essai de /api/create-box (#513), ou la ligne d'une box offerte
  // (`lib/boxOffer.ts`). Sans elle, la box n'a ni essai ni plan.
  const { error: memberError } = await supabase.from('box_members').insert({
    box_id: data.id,
    member_id: ownerId,
    status: 'active',
  });

  let failure: { etape: string; code: string | null } | null = memberError
    ? { etape: 'box_members.insert', code: (memberError as { code?: string }).code ?? null }
    : null;

  if (!failure) {
    const ligne = regime === 'offerte'
      ? { plan_tier: 'complete', status: 'active', billing_source: 'manual', trial_ends_at: null }
      : { plan_tier: 'trial', status: 'trialing', trial_ends_at: new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000).toISOString() };
    const { error: subError } = await supabase.from('box_subscriptions').insert({
      box_id: data.id,
      ...ligne,
      is_early_adopter: false,
      plan,
    });
    if (subError) failure = { etape: 'box_subscriptions.insert', code: (subError as { code?: string }).code ?? null };
  }

  // Échec : ce que cette requête vient d'écrire est retiré, par l'identifiant
  // de la box uniquement — ses membres d'abord, puis la box, puis le compte
  // invité s'il vient d'être créé.
  if (failure) {
    console.error('admin-boxes error', JSON.stringify({ ...failure, box_id: data.id }));
    const { error: membersDelError } = await supabase.from('box_members').delete().eq('box_id', data.id);
    const { error: boxDelError } = membersDelError
      ? { error: membersDelError }
      : await supabase.from('boxes').delete().eq('id', data.id);
    if (boxDelError) {
      console.error('admin-boxes error', JSON.stringify({
        etape: membersDelError ? 'box_members.delete_compensation' : 'boxes.delete_compensation',
        code: (boxDelError as { code?: string }).code ?? null,
        box_orpheline: data.id,
      }));
      return NextResponse.json({
        error: `La création de la box a échoué et n’a pas pu être annulée. Référence : ${data.id}`,
        box_orpheline: data.id,
      }, { status: 500 });
    }
    await annulerInvite();
    return NextResponse.json(
      { error: "La création de la box a échoué. Rien n'a été créé : réessaie." },
      { status: 500 },
    );
  }

  // La box existe : un e-mail qui ne part pas se renvoie depuis la fiche.
  const invitation = invite
    ? { envoyee: await envoyerInvitation(String(owner_email).trim().toLowerCase(), name, invite.hashedToken) }
    : null;
  return NextResponse.json({ ...data, invitation });
}
