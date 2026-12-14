import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient, getServerUser } from '@/lib/supabase/server';
import { envoyerInvitation, invitationEnAttente, poserJeton } from '@/lib/ownerInvitation';

/**
 * Renvoyer l'invitation du gérant d'une box (admin, super_admin) : un jeton
 * neuf, valable 24 h, qui remplace le précédent (l'ancien lien ne marche
 * plus) ; seulement tant que le gérant n'est jamais venu. L'adresse est relue
 * chez auth, jamais prise dans la requête.
 */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getServerUser();
  const service = createServiceClient();
  const { data: profile } = user
    ? await service.from('profiles').select('role').eq('id', user.id).single()
    : { data: null };
  if (!user || !['super_admin', 'admin'].includes(profile?.role)) {
    return NextResponse.json({ error: 'Non autorisé' }, { status: 403 });
  }

  const { id } = await params;
  const { data: box } = await service.from('boxes').select('name, owner_id').eq('id', id).maybeSingle();
  if (!box) return NextResponse.json({ error: 'Box introuvable.' }, { status: 404 });

  const { data } = await service.auth.admin.getUserById(box.owner_id);
  const owner = data?.user;
  if (!owner?.email || !invitationEnAttente(owner)) {
    return NextResponse.json({ error: 'Le gérant a déjà activé son compte : il n’y a pas d’invitation à renvoyer.' }, { status: 409 });
  }

  const jeton = await poserJeton(service as any, { ...owner, id: box.owner_id });
  const envoyee = jeton ? await envoyerInvitation(owner.email, box.name, box.owner_id, jeton) : false;
  if (!envoyee) {
    return NextResponse.json({ error: 'L’e-mail d’invitation n’est pas parti. Réessaie plus tard.' }, { status: 502 });
  }
  return NextResponse.json({ envoyee: true });
}
