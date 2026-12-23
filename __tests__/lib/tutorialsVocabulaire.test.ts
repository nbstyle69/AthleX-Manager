import { readdirSync, readFileSync } from 'fs';
import path from 'path';

/**
 * Vocabulaire visible de l'Aide : Functional / Hybrid / Musculation, jamais
 * les marques « CrossFit » ni « Hyrox » (#453). Tous les tutoriels, FR et EN.
 */
const ROOT = path.join(process.cwd(), 'content', 'tutorials');
const files = ['fr', 'en'].flatMap(l => readdirSync(path.join(ROOT, l)).filter(f => f.endsWith('.mdx')).map(f => path.join(l, f)));

describe('vocabulaire de l’Aide', () => {
  it('les tutoriels sont lus (FR et EN alignés)', () => {
    expect(files.length).toBeGreaterThan(80);
    const fr = files.filter(f => f.startsWith('fr')).map(f => path.basename(f)).sort();
    const en = files.filter(f => f.startsWith('en')).map(f => path.basename(f)).sort();
    expect(en).toEqual(fr);
  });

  it.each(files)('%s : ni « CrossFit » ni « Hyrox »', f => {
    const txt = readFileSync(path.join(ROOT, f), 'utf8');
    expect(txt.match(/cross\s*-?\s*fit|hyrox/gi)).toBeNull();
  });

  it('Musculation et Cardio en texte libre : lus par l’app comme leurs blocs (FR et EN)', () => {
    const fr = readFileSync(path.join(ROOT, 'fr', 'blocs-force-musculation-cardio.mdx'), 'utf8');
    const en = readFileSync(path.join(ROOT, 'en', 'blocs-force-musculation-cardio.mdx'), 'utf8');
    expect(fr).toContain("l'app les lit comme en **Mouvements** : séance de force guidée (grille de séries)");
    expect(en).toContain('the app reads them as with **Mouvements**: guided strength session (set grid)');
    for (const t of [fr, en]) expect(t).not.toMatch(/ne les lit pas|does not read them/);
  });

  it.each(['blocs-force-musculation-cardio.mdx', 'editeur-wod-formats-et-publication.mdx', 'mouvements-et-badges.mdx'])(
    '%s : règle des séries en tête, dite en FR et en EN', f => {
      const fr = readFileSync(path.join(ROOT, 'fr', f), 'utf8');
      const en = readFileSync(path.join(ROOT, 'en', f), 'utf8');
      const nFr = fr.match(/s(?:é|e)ries Musculation et Cardio sont lues seulement si elles sont écrites en tête, avant le reste du texte/gi)?.length ?? 0;
      const nEn = en.match(/Musculation and Cardio sets are read only when they are written at the top, before the rest of the text/gi)?.length ?? 0;
      expect(nFr).toBeGreaterThan(0);
      expect(nEn).toBe(nFr);
    });

  it('complexes (#454) : créer, référence du % (nbstyle69/athlex-app#752), 1RM inchangé, « Transformer » (FR et EN)', () => {
    const fr = readFileSync(path.join(ROOT, 'fr', 'blocs-force-musculation-cardio.mdx'), 'utf8');
    const en = readFileSync(path.join(ROOT, 'en', 'blocs-force-musculation-cardio.mdx'), 'utf8');
    for (const t of [fr, en]) {
      for (const k of ['**Ajouter un complexe**', '**Ajouter un mouvement au complexe**', '**%1RM de…**', '**Transformer en bloc Musculation**', '**Annuler**',
        '`Complexe — 1 Deadlift + 1 Hang Power Clean + 1 Power Clean — 5 × 1 @ 75 %1RM Power Clean — repos 2:00`']) {
        expect(t).toContain(k);
      }
    }
    expect(fr).toContain('Un complexe ne change pas le 1RM');
    expect(en).toContain('A complex does not change the 1RM');
    expect(fr).toContain("Pour un complexe en %1RM, laisse « Le moins lourd (par athlète) » : la charge se calcule sur le plus petit 1RM de l'athlète parmi les mouvements. Tu peux aussi choisir un mouvement précis, même hors du complexe.");
    expect(en).toContain("leave « Le moins lourd (par athlète) » (the lightest, per athlete): the load is worked out from the athlete's smallest 1RM among the movements.");
    expect(fr).toContain('En %1RM, pour un exercice seul, tu peux donner un pourcentage par série : 60 / 70 / 80 pour 3 séries.');
    expect(en).toContain('one percentage per set: 60 / 70 / 80 for 3 sets.');
    for (const t of [fr, en]) expect(t).not.toMatch(/dernier du complexe|last one of the complex/);
    for (const l of ['fr', 'en']) {
      expect(readFileSync(path.join(ROOT, l, 'editeur-wod-formats-et-publication.mdx'), 'utf8')).toContain('**Transformer en bloc Musculation**');
    }
  });

  it('Marketplace : plus de « pas encore disponible », Score et texte libre dits pour les offres (FR et EN, #453 PR 2c)', () => {
    for (const f of files) expect(readFileSync(path.join(ROOT, f), 'utf8')).not.toMatch(/pas encore disponibles? pour une offre|not available yet for a Marketplace/i);
    for (const f of ['editeur-wod-formats-et-publication.mdx', 'marketplace-publier-une-offre.mdx']) {
      expect(readFileSync(path.join(ROOT, 'fr', f), 'utf8')).toContain("Le **Score** et le **Texte libre** marchent aussi pour les WOD d'une offre Marketplace, et ils sont recopiés vers les box abonnées.");
      expect(readFileSync(path.join(ROOT, 'en', f), 'utf8')).toContain('The **Score** and the **Texte libre** (free text) also work for the WODs of a Marketplace offer, and they are copied to the subscribed boxes.');
    }
  });

  it('règles périmées : ni « Plan Complet », ni prorata immédiat au changement de formule, ni ancienne fenêtre du comptoir (FR et EN)', () => {
    for (const f of files) {
      expect(readFileSync(path.join(ROOT, f), 'utf8')).not.toMatch(/Plan Complet|prorata immédiat|Enregistrer le paiement/);
    }
  });

  it.each([
    ['fr', 'membres-et-formules.mdx', '**Illimité** veut dire « sans formule »'],
    ['en', 'membres-et-formules.mdx', '**Illimité** means « no plan »'],
    ['fr', 'formules-d-acces-a-la-salle.mdx', '**Un membre dont la formule est supprimée ne peut plus réserver.**'],
    ['en', 'formules-d-acces-a-la-salle.mdx', '**A member whose plan is deleted can no longer book.**'],
  ])('sans formule, pas de réservation : dit dans %s/%s', (l, f, phrase) => {
    expect(readFileSync(path.join(ROOT, l, f), 'utf8')).toContain(phrase);
  });

  it('invitation de box à box : aucun envoi promis tant qu’il n’existe pas (FR et EN)', () => {
    for (const l of ['fr', 'en']) for (const f of ['marketplace-publier-une-offre.mdx', 'marketplace-s-abonner-a-une-programmation.mdx']) {
      expect(readFileSync(path.join(ROOT, l, f), 'utf8')).not.toMatch(/prévenu dans le Manager|t'arrive par e-mail|Refuser\*\* prévient|notified in the Manager|comes by email|lets the publishing box know/);
    }
  });
});
