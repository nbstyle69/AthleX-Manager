import fs from 'fs';
import path from 'path';
import { loginFailure } from '@/lib/auth/loginError';
import { translations } from '@/lib/translations';

/**
 * Page de connexion unique (#483) : un seul message d'échec, quel que soit le
 * retour de GoTrue (aucune fuite de l'existence d'un compte), des textes FR et
 * EN, et plus aucun lien vers les anciennes pages de connexion.
 */
const read = (...p: string[]) => fs.readFileSync(path.join(process.cwd(), ...p), 'utf8');

describe('échec de connexion', () => {
  it.each([400, 401, 403, 422, 429])('refus GoTrue %i : message unique', (status) => {
    expect(loginFailure({ status })).toBe('invalid');
  });

  it('panne réseau : message réseau', () => {
    expect(loginFailure({ status: 0 })).toBe('network');
    expect(loginFailure({})).toBe('network');
    expect(loginFailure(null)).toBe('network');
  });

  it('GoTrue en erreur serveur : message serveur', () => {
    expect(loginFailure({ status: 500 })).toBe('server');
    expect(loginFailure({ status: 503 })).toBe('server');
  });

  it('textes FR et EN', () => {
    expect(translations.fr.funnel.login.invalidCredentials).toBe('E-mail ou mot de passe incorrect.');
    expect(translations.en.funnel.login.invalidCredentials).toBe('Incorrect email or password.');
    expect(translations.fr.funnel.login).toMatchObject({
      backHome: 'Retour à l’accueil',
      subtitle: 'Connecte-toi à ton espace AthleX',
      title: 'Connexion',
      submit: 'Se connecter',
      forgot: 'Mot de passe oublié ?',
      signupPrompt: 'Pas encore de compte ?',
      signupCta: 'Crée ton compte',
    });
    expect(translations.fr.funnel.common.emailPlaceholder).toBe('ton@email.com');
  });

  it('le formulaire n’affiche jamais le message brut', () => {
    const src = read('app', '(auth)', 'login', 'LoginForm.tsx');
    expect(src).not.toMatch(/\.message\b/);
    expect(src).toContain('loginFailure(authError)');
    expect(src).not.toContain('ownerEmailPlaceholder');
  });
});

describe('une seule page de connexion', () => {
  it('les anciennes pages n’existent plus', () => {
    for (const p of ['athlete', 'box']) {
      expect(fs.existsSync(path.join(process.cwd(), 'app', '(auth)', 'login', p))).toBe(false);
    }
  });

  it('la page de choix mène à l’inscription athlète et au tunnel box', () => {
    const src = read('app', '(auth)', 'signup', 'choix', 'SignupChoice.tsx');
    expect(src).toContain("href: '/signup'");
    expect(src).toContain("href: '/pricing/onboarding'");
    expect(read('app', '(auth)', 'login', 'LoginForm.tsx')).toContain("SIGNUP_CHOICE_HREF = '/signup/choix'");
  });

  it('aucun lien interne vers /login/athlete ou /login/box', () => {
    const walk = (dir: string, acc: string[] = []): string[] => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, acc);
        else if (/\.tsx?$/.test(e.name)) acc.push(full);
      }
      return acc;
    };
    const offenders = ['app', 'lib', 'components']
      .flatMap((r) => walk(path.join(process.cwd(), r)))
      .filter((f) => /\/login\/(athlete|box)/.test(fs.readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
