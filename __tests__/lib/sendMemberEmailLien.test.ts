// sendMemberEmail : un passage du texte rendu en lien (#501, « la page de ta
// box » dans l'e-mail d'annulation). Sans lien : texte seul, comme avant.

jest.mock('@/lib/supabase/server', () => ({ createServiceClient: jest.fn(), getServerUser: jest.fn() }));

import { sendMemberEmail } from '@/lib/members/stopMembership';

let html: string;
beforeEach(() => {
  process.env.RESEND_API_KEY = 're_test';
  html = '';
  jest.spyOn(globalThis, 'fetch' as any).mockImplementation((async (_url: string, init: any) => {
    html = JSON.parse(init.body).html;
    return new Response('{}', { status: 200 });
  }) as any);
});
afterEach(() => jest.restoreAllMocks());

const base = { to: 'g@test.invalid', subject: 'S', boxName: 'B', replyTo: null, tag: 't' };

it('le passage devient un lien vers l’adresse donnée, une seule fois', async () => {
  await sendMemberEmail({ ...base, bodyText: 'Réabonne-toi depuis la page de ta box.\n\nOu la page de ta box.', lien: { texte: 'la page de ta box', url: 'https://athlexapp.eu/box/b&c' } });
  expect(html).toContain('<a href="https://athlexapp.eu/box/b&amp;c" style="color:#ffffff;text-decoration:underline">la page de ta box</a>');
  expect(html.match(/<a href=/g)).toHaveLength(1);
});

it('sans lien : aucun <a>', async () => {
  await sendMemberEmail({ ...base, bodyText: 'Réabonne-toi depuis la page de ta box.' });
  expect(html).not.toContain('<a ');
  expect(html).toContain('la page de ta box');
});
