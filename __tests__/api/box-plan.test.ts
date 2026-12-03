// GET /api/box-plan — plan de la box pour sa page de paiement (#482, lot 5 PR 2).

jest.mock('@/lib/requireBoxOwner', () => ({ requireBoxOwner: jest.fn() }));

import { GET } from '../../app/api/box-plan/route';
import { requireBoxOwner } from '@/lib/requireBoxOwner';

function service(row: any, error: any = null) {
  const c: any = {};
  for (const m of ['select', 'eq']) c[m] = jest.fn(() => c);
  c.maybeSingle = jest.fn().mockResolvedValue({ data: row, error });
  return { from: jest.fn(() => c), chain: c };
}
const req = (boxId: string | null): any => ({ nextUrl: { searchParams: { get: (k: string) => (k === 'box_id' ? boxId : null) } } });
const autoriser = (svc: any) => (requireBoxOwner as jest.Mock).mockResolvedValue({ ok: true, userId: 'owner-1', service: svc });

let journal: jest.SpyInstance;
beforeEach(() => { jest.clearAllMocks(); journal = jest.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => journal.mockRestore());

describe('GET /api/box-plan', () => {
  it.each(['coach', 'coach_plus', 'box'])('rend le plan %s lu en base, pour la box demandée', async (plan) => {
    const svc = service({ plan });
    autoriser(svc);
    const res: any = await GET(req('box-1'));
    expect(res._data).toEqual({ plan });
    expect(requireBoxOwner).toHaveBeenCalledWith('box-1');
    expect(svc.from).toHaveBeenCalledWith('box_subscriptions');
    expect(svc.chain.eq).toHaveBeenCalledWith('box_id', 'box-1');
  });

  it('box sans ligne, ou plan inconnu : box', async () => {
    autoriser(service(null));
    expect(((await GET(req('box-1'))) as any)._data).toEqual({ plan: 'box' });
    autoriser(service({ plan: 'complete' }));
    expect(((await GET(req('box-1'))) as any)._data).toEqual({ plan: 'box' });
  });

  it.each([401, 403])('refus de la garde (%i) : rien n’est lu', async (status) => {
    const svc = service({ plan: 'coach' });
    (requireBoxOwner as jest.Mock).mockResolvedValue({ ok: false, response: { _status: status } });
    const res: any = await GET(req('box-1'));
    expect(res._status).toBe(status);
    expect(svc.from).not.toHaveBeenCalled();
  });

  it('erreur de lecture : 500 au message neutre, détail au journal seulement', async () => {
    autoriser(service(null, { message: 'relation "x" does not exist' }));
    const res: any = await GET(req('box-1'));
    expect(res._status).toBe(500);
    expect(res._data.error).toBe('Lecture du plan impossible');
  });
});
