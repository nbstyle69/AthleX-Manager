// /compte : lien « Mon Manager » (#483) pour tout compte que la base envoie
// au Manager, coach compris. Il passe par la route de destination. Le code
// mort de l'ancienne connexion a disparu.

// Sous Jest, `react` est un shim : ce fichier rend la page, il lui faut le vrai React.
jest.mock('react', () => jest.requireActual(require('path').join(process.cwd(), 'node_modules', 'react', 'index.js')));

import React from 'react';
import fs from 'fs';
import path from 'path';
import { renderToStaticMarkup } from 'react-dom/server';

(globalThis as unknown as { React: typeof React }).React = React;

let mockDestination = 'compte';
let mockBoxes: { id: string; name: string; my_role: string }[] = [];

jest.mock('@/lib/supabase/client', () => ({ createClient: () => ({}) }));
jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }),
  redirect: (u: string) => { throw new Error(`redirect ${u}`); },
}));
jest.mock('@/lib/membership/overview', () => ({ readOverview: jest.fn(async () => null) }));
jest.mock('@/lib/membership/server', () => ({ getConnectStripe: () => ({}), loadPendingCancellation: async () => null }));
jest.mock('@/lib/supabase/server', () => {
  const chain = () => {
    const c: any = {};
    ['select', 'eq', 'order'].forEach((m) => (c[m] = () => c));
    c.maybeSingle = async () => ({ data: null });
    c.then = (r: Function) => Promise.resolve({ data: [] }).then(r as any);
    return c;
  };
  return {
    getServerUser: async () => ({ id: 'user-42', email: 'membre@b.com' }),
    createClient: async () => ({ rpc: async () => ({ data: [], error: null }), from: chain }),
    createServiceClient: () => ({}),
    getAdminBoxes: async () => mockBoxes,
    getMyDestination: async () => ({ destination: mockDestination, box_id: mockBoxes[0]?.id ?? null, box_role: null }),
  };
});

import AccountPage from '@/app/compte/page';

async function page(destination: string, boxes: typeof mockBoxes) {
  mockDestination = destination;
  mockBoxes = boxes;
  return renderToStaticMarkup(await AccountPage());
}

const LIEN = /<a href="\/auth\/destination"[^>]*data-testid="mon-manager"/;

describe('/compte : lien « Mon Manager »', () => {
  it('gérant : lien vers la route de destination', async () => {
    const html = await page('manager_owner', [{ id: 'a', name: 'Box A', my_role: 'owner' }]);
    expect(html).toMatch(LIEN);
    expect(html).toContain('Mon Manager');
    expect(html).toContain('Tu gères la box Box A.');
    expect(html).not.toContain('Gérer ma box');
    expect(html).not.toContain('creer-ma-box-lien');
  });

  it('coach : le lien aussi, et « Créer ma box » reste proposé', async () => {
    const html = await page('manager_coach', [{ id: 'a', name: 'Box A', my_role: 'coach' }]);
    expect(html).toMatch(LIEN);
    expect(html).toContain('Tu es coach de la box Box A.');
    expect(html).toContain('creer-ma-box-lien');
  });

  it('athlète : pas de lien, « Créer ma box » seulement', async () => {
    const html = await page('compte', []);
    expect(html).not.toContain('mon-manager');
    expect(html).toContain('creer-ma-box-lien');
  });

  it('admin qui gère une box : pas de lien vers le Manager (il va à /admin)', async () => {
    const html = await page('admin', [{ id: 'a', name: 'Box A', my_role: 'owner' }]);
    expect(html).not.toContain('mon-manager');
    expect(html).not.toContain('section-ma-box');
  });
});

describe('ménage', () => {
  it('le code mort de l’ancienne connexion a disparu, sans appel restant', () => {
    const root = process.cwd();
    expect(fs.existsSync(path.join(root, 'app', '(auth)', 'login', 'actions.ts'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'app', 'api', 'auth', 'login'))).toBe(false);
    const walk = (dir: string, acc: string[] = []): string[] => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, acc);
        else if (/\.tsx?$/.test(e.name)) acc.push(full);
      }
      return acc;
    };
    const offenders = ['app', 'lib', 'components']
      .flatMap((r) => walk(path.join(root, r)))
      .filter((f) => /loginAction|api\/auth\/login\b|login\/actions/.test(fs.readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('le lien « Mon espace athlète » du Manager ne change pas', () => {
    const sidebar = fs.readFileSync(path.join(process.cwd(), 'components', 'layout', 'Sidebar.tsx'), 'utf8');
    expect(sidebar).toContain('href={ATHLETE_HOME}');
    expect(sidebar).toContain('Mon espace athlète');
  });
});
