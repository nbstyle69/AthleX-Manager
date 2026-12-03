/**
 * Place dans une box avant un paiement ou une adhésion (#482, lot 5 PR 4).
 *
 * `public.get_box_plan_serveur` (service_role) dit si un athlète de plus
 * entre dans le plan de la box. Une personne déjà active dans la box n'y prend
 * pas de place de plus. Message à l'athlète : jamais un mot du plan de la box.
 */
type Service = {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>;
  from: (table: string) => any;
};

export const BOX_PLEINE = 'Cette box n’accepte plus de nouveaux membres pour le moment.';

/**
 * true : la box n'a plus de place pour cette personne. Jette si la lecture
 * échoue : l'appelant refuse alors, il ne crée rien sans ce contrôle.
 */
export async function boxPleine(service: Service, boxId: string, userId: string | null): Promise<boolean> {
  const { data, error } = await service.rpc('get_box_plan_serveur', { p_box_id: boxId });
  if (error) throw new Error(`get_box_plan_serveur: ${error.code ?? 'erreur'}`);
  if (!(data as { refus_athlete?: unknown } | null)?.refus_athlete) return false;
  if (!userId) return true;
  const { data: row, error: rowErr } = await service.from('box_members')
    .select('status').eq('box_id', boxId).eq('member_id', userId).maybeSingle();
  if (rowErr) throw new Error(`box_members.select_place: ${rowErr.code ?? 'erreur'}`);
  return (row as { status?: string } | null)?.status !== 'active';
}
