// Filtre unique des liens de retour : seuls les chemins de ce site sont suivis.
import { safeReturnPath } from '@/lib/auth/safeNext';
import { loginThenReturnTo } from '@/lib/auth/loginNext';

const SITE = 'https://athlexapp.eu';
const f = (raw: string | null) => safeReturnPath(raw, SITE);

/** Ce que ferait le navigateur de la valeur rendue : toujours sur le site. */
function resteSurLeSite(rendu: string | null): boolean {
  return rendu === null || new URL(rendu, SITE).origin === SITE;
}

const ACCEPTES: [string, string][] = [
  ['/rejoindre/abc123', '/rejoindre/abc123'],
  ['/compte', '/compte'],
  ['/compte/creer-ma-box', '/compte/creer-ma-box'],
  ['/pricing?box_id=b1', '/pricing?box_id=b1'],
  ['/pricing/manage?box_id=b1', '/pricing/manage?box_id=b1'],
  ['/update-password', '/update-password'],
  ['/compte#abonnement', '/compte#abonnement'],
  // Le redirectTo absolu des modèles d'e-mail : réduit à son chemin.
  [`${SITE}/update-password?lang=en`, '/update-password?lang=en'],
];

const CTRL = ['\t', '\n', '\r', '\u0000', '\u007f'];
const AVEC_CONTROLE = CTRL.flatMap((c) => [`/${c}/evil.example`, `${c}//evil.example`, `/com${c}pte`]);

/** Valeurs dont la résolution des segments « . » et « .. » fait naître « // ». */
const SEGMENTS_POINT = [
  '/.//evil.example',
  '/..//evil.example',
  '/x/..//evil.example',
  '/%2e//evil.example',
  `${SITE}//evil.example`,
  '/compte/..//evil.example',
];

const REFUSES: [string, string][] = [
  ['« // » vers un autre hôte', '//evil.example/x'],
  ['« // » même vers ce site', '//athlexapp.eu/compte'],
  ['barre inversée en tête', '/\\evil.example/x'],
  ['barre inversée ailleurs', '/compte\\x'],
  ['schéma https: sans //', 'https:evil.example'],
  ['URL d’une autre origine', 'https://evil.example/x'],
  ['hôte qui commence comme le nôtre', 'https://athlexapp.eu.evil.example/x'],
  ['autre port', 'https://athlexapp.eu:8443/compte'],
  ['http au lieu de https', 'http://athlexapp.eu/compte'],
  ['javascript:', 'javascript:alert(1)'],
  ['data:', 'data:text/html,x'],
  ['schéma de l’app', 'athlex://update-password'],
  ['chemin relatif', 'rejoindre/abc'],
  ['retour vers la connexion', '/login'],
  ['retour vers une page de connexion', '/login/athlete?next=/compte'],
  ['retour vers la connexion, casse changée', '/LOGIN'],
  ['retour vers la connexion, encodé', '/%6Cogin'],
  ['retour vers la connexion, absolu', `${SITE}/login/box`],
  ['retour vers /auth/*', '/auth/confirm?type=recovery'],
  ...SEGMENTS_POINT.map((v): [string, string] => [`segments « . » qui font naître « // » : ${v}`, v]),
];

describe('safeReturnPath : retours acceptés', () => {
  it.each(ACCEPTES)('%p → %p', (raw, attendu) => {
    expect(f(raw)).toBe(attendu);
  });

  it('suit l’origine passée (preview, développement local)', () => {
    expect(safeReturnPath('http://localhost:3000/compte', 'http://localhost:3000')).toBe('/compte');
  });

  it('un « .. » qui revient sur le site peut être accepté, jamais hors du site', () => {
    expect(resteSurLeSite(f('/compte/../compte'))).toBe(true);
  });
});

describe('safeReturnPath : retours refusés', () => {
  it.each([null, ''])('valeur vide %p', (raw) => {
    expect(f(raw)).toBeNull();
  });

  it.each(CTRL.map((c) => [JSON.stringify(c), c]))(
    'caractère de contrôle %s, y compris quand il ne changerait pas d’hôte',
    (_nom, c) => {
      expect(f(`/${c}/evil.example`)).toBeNull();
      expect(f(`${c}//evil.example`)).toBeNull();
      expect(f(`/com${c}pte`)).toBeNull();
    },
  );

  it.each(REFUSES)('%s', (_nom, raw) => {
    expect(f(raw)).toBeNull();
  });

  // Encodés une fois : `searchParams.get` rend la valeur brute (cas ci-dessus).
  // Encodés deux fois : la valeur reçue garde un `%09` littéral, qui reste un
  // chemin de ce site.
  it.each(CTRL.map((c) => [JSON.stringify(c), encodeURIComponent(c)]))(
    'contrôle %s encodé deux fois : reste sur le site',
    (_nom, enc) => {
      for (const raw of [`/${enc}/evil.example`, `${enc}//evil.example`, `/${enc}//evil.example`]) {
        expect(resteSurLeSite(f(raw))).toBe(true);
      }
    },
  );

  // Reçue encore encodée (une fois de plus que ce que décode `searchParams`).
  it.each(SEGMENTS_POINT)('segments « . » encodés une fois : %p reste sur le site', (raw) => {
    expect(resteSurLeSite(f(encodeURIComponent(raw)))).toBe(true);
  });
});

describe('safeReturnPath : tout résultat non nul reste sur le site', () => {
  const TOUTES = [
    ...ACCEPTES.map(([raw]) => raw),
    ...REFUSES.map(([, raw]) => raw),
    ...AVEC_CONTROLE,
    ...SEGMENTS_POINT.map((v) => encodeURIComponent(v)),
    ...CTRL.map((c) => `/${encodeURIComponent(c)}/evil.example`),
    '/compte/../compte',
  ];

  it.each(TOUTES.map((v) => [JSON.stringify(v), v]))('%s', (_nom, raw) => {
    const rendu = f(raw);
    if (rendu !== null) {
      expect(new URL(rendu, SITE).origin).toBe(SITE);
      expect(rendu.startsWith('/')).toBe(true);
      expect(rendu.startsWith('//')).toBe(false);
    }
  });
});

/** Valeurs dont le chemin résolu n'est plus une URL valide une fois relu. */
const RELECTURE_INVALIDE = ['/..//', '/.//[', '/x/..//:99999'];

describe('safeReturnPath : relecture impossible', () => {
  it.each(RELECTURE_INVALIDE)('%p → null, sans lever d’erreur', (raw) => {
    expect(() => f(raw)).not.toThrow();
    expect(f(raw)).toBeNull();
  });
});

describe('loginThenReturnTo', () => {
  it('connexion athlète qui ramène sur l’invitation', () => {
    expect(loginThenReturnTo('/rejoindre/abc123')).toBe('/login/athlete?next=%2Frejoindre%2Fabc123');
  });

  it.each(['//evil.example', '/\t/evil.example', 'https://evil.example', '/login', '/.//evil.example'])(
    '%p ne devient jamais un retour',
    (raw) => {
      expect(loginThenReturnTo(raw)).toBe('/login/athlete');
    },
  );
});
