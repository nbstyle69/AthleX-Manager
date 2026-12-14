// Place dans la box avant un paiement ou une adhésion (#482, lot 5 PR 4).

import { BOX_PLEINE, boxPleine } from '@/lib/boxPlace';

function service(refus: unknown, row: { status?: string } | null = null, errors: { rpc?: unknown; row?: unknown } = {}) {
  const chain: any = {};
  ['select', 'eq'].forEach((m) => (chain[m] = jest.fn(() => chain)));
  chain.maybeSingle = jest.fn().mockResolvedValue({ data: row, error: errors.row ?? null });
  return {
    rpc: jest.fn().mockResolvedValue({ data: errors.rpc ? null : { plan: 'coach', refus_athlete: refus }, error: errors.rpc ?? null }),
    from: jest.fn(() => chain),
    chain,
  };
}
const REFUS = { code: 'PLAN_LIMITE', contexte: 'athlete', plan: 'coach', limite: 30, usage: 30 };

describe('boxPleine', () => {
  it('message à l’athlète : pas un mot du plan', () => {
    expect(BOX_PLEINE).toBe('Cette box n’accepte plus de nouveaux membres pour le moment.');
    expect(BOX_PLEINE.toLowerCase()).not.toContain('plan');
  });
  it('lit get_box_plan_serveur pour la box', async () => {
    const s = service(null);
    expect(await boxPleine(s, 'box-1', 'user-1')).toBe(false);
    expect(s.rpc).toHaveBeenCalledWith('get_box_plan_serveur', { p_box_id: 'box-1' });
    expect(s.from).not.toHaveBeenCalled();
  });
  it('box pleine, acheteur sans compte : pleine', async () => {
    expect(await boxPleine(service(REFUS), 'box-1', null)).toBe(true);
  });
  it('box pleine, acheteur sans adhésion ou adhésion inactive : pleine', async () => {
    expect(await boxPleine(service(REFUS, null), 'box-1', 'user-1')).toBe(true);
    expect(await boxPleine(service(REFUS, { status: 'banned' }), 'box-1', 'user-1')).toBe(true);
    expect(await boxPleine(service(REFUS, { status: 'pending' }), 'box-1', 'user-1')).toBe(true);
  });
  it('box pleine, acheteur déjà actif dans la box : il n’y prend pas de place de plus', async () => {
    const s = service(REFUS, { status: 'active' });
    expect(await boxPleine(s, 'box-1', 'user-1')).toBe(false);
    expect(s.chain.eq).toHaveBeenCalledWith('box_id', 'box-1');
    expect(s.chain.eq).toHaveBeenCalledWith('member_id', 'user-1');
  });
  it('lecture en échec : jette (l’appelant refuse)', async () => {
    await expect(boxPleine(service(null, null, { rpc: { code: 'XX000' } }), 'box-1', null)).rejects.toThrow('get_box_plan_serveur');
    await expect(boxPleine(service(REFUS, null, { row: { code: 'XX000' } }), 'box-1', 'user-1')).rejects.toThrow('box_members');
  });
});
