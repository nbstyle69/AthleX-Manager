import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient, getServerUser } from '@/lib/supabase/server';
import { boxPlanInfo, type BoxSubscriptionTier } from '@/lib/boxPlanTier';
import { DEFAULT_PLAN, TRIAL_DAYS } from '@/lib/plans';

async function checkAdmin() {
  const user = await getServerUser();
  if (!user) return null;
  const service = createServiceClient();
  const { data: profile } = await service.from('profiles').select('role').eq('id', user.id).single();
  if (!profile || !['super_admin', 'admin'].includes(profile.role)) return null;
  return user;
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
  return NextResponse.json(boxesWithTier);
}

export async function POST(req: NextRequest) {
  const user = await checkAdmin();
  if (!user) return NextResponse.json({ error: 'Non autorisé' }, { status: 403 });

  const supabase = createServiceClient();
  const body = await req.json();

  const { name, description, city, owner_id, invite_code } = body;

  if (!name || !owner_id || !invite_code) {
    return NextResponse.json({ error: 'name, owner_id and invite_code are required' }, { status: 400 });
  }

  const { data, error } = await supabase.from('boxes').insert({
    name,
    description: description || null,
    city: city || null,
    owner_id,
    invite_code,
    is_active: true,
  }).select().single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // Le propriétaire devient membre, puis la box reçoit sa ligne d'essai, la
  // même que /api/create-box (#513). Sans elle, la box n'a ni essai ni plan,
  // et « Offrir cette box » ne la trouve pas.
  const { error: memberError } = await supabase.from('box_members').insert({
    box_id: data.id,
    member_id: owner_id,
    status: 'active',
  });

  let failure: { etape: string; code: string | null } | null = memberError
    ? { etape: 'box_members.insert', code: (memberError as { code?: string }).code ?? null }
    : null;

  if (!failure) {
    const trialEndsAt = new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000).toISOString();
    const { error: subError } = await supabase.from('box_subscriptions').insert({
      box_id: data.id,
      plan_tier: 'trial',
      status: 'trialing',
      trial_ends_at: trialEndsAt,
      is_early_adopter: false,
      plan: DEFAULT_PLAN,
    });
    if (subError) failure = { etape: 'box_subscriptions.insert', code: (subError as { code?: string }).code ?? null };
  }

  // Échec : ce que cette requête vient d'écrire est retiré, par l'identifiant
  // de la box uniquement — ses membres d'abord, puis la box.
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
    return NextResponse.json(
      { error: "La création de la box a échoué. Rien n'a été créé : réessaie." },
      { status: 500 },
    );
  }

  return NextResponse.json(data);
}
