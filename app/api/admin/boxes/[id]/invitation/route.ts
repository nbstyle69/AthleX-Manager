import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient, getServerUser } from '@/lib/supabase/server';
import { envoyerInvitation, invitationEnAttente, nouveauLien } from '@/lib/ownerInvitation';

/**
 * Renvoyer l'invitation du gérant d'une box (admin, super_admin) : un nouveau
 * lien, seulement tant que le gérant n'est jamais venu. L'adresse est relue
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
  const email = data?.user?.email;
  if (!email || !invitationEnAttente(data.user)) {
    return NextResponse.json({ error: 'Le gérant a déjà activé son compte : il n’y a pas d’invitation à renvoyer.' }, { status: 409 });
  }

  const token = await nouveauLien(service as any, email);
  const envoyee = token ? await envoyerInvitation(email, box.name, token) : false;
  if (!envoyee) {
    return NextResponse.json({ error: 'L’e-mail d’invitation n’est pas parti. Réessaie plus tard.' }, { status: 502 });
  }
  return NextResponse.json({ envoyee: true });
}
