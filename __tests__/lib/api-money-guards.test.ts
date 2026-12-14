import fs from 'fs';
import path from 'path';

/**
 * Contrôle mécanique du lot 5-C : toute route d'API est classée, et sa classe
 * impose la garde que son code doit porter.
 *
 * L'inventaire est dérivé du disque, pas écrit à la main : une route qui naît
 * sans classification fait échouer la suite. C'est le défaut de 5-B dans une
 * autre robe — `/programs` manquait à une liste tenue à la main.
 *
 * `create-programming-checkout` acceptait `role in ('owner','coach')` : le coach
 * engageait la box dans un abonnement payant. `box/dunning` et `box/invite-code`
 * s'appuyaient sur `getActiveBox`, que le lot 5-B vient d'ouvrir au coach — la
 * box active ne suffit plus à autoriser, il faut le titre.
 */
const API_DIR = path.join(process.cwd(), 'app', 'api');

type Classe =
  /** Argent ou frontière de box : gérant ou co-gérant, jamais le coach. */
  | 'owner_admin'
  /** Contrat Stripe : gérant principal seul. */
  | 'primary_owner'
  /** Facturation du compte gérant lui-même, scopée par `owner_id`. */
  | 'owner_self'
  /** Console plateforme : rôle `admin` / `super_admin`. */
  | 'platform_admin'
  /** Webhook Stripe : autorisé par la signature. */
  | 'webhook'
  /** Session / inscription : pas de box à autoriser. */
  | 'auth'
  /** Autorisé par la possession du jeton d'invitation, pas par une session. */
  | 'token'
  /** L'appelant agit pour lui-même, ou tunnel public d'achat. */
  | 'self_service'
  /** Écriture anonyme : aucune session à lire, donc un plafond de débit par IP. */
  | 'public_debit'
  /** Programmation : gérant, co-gérant ou coach de la box (`get_my_admin_boxes`). Jamais d'argent. */
  | 'box_staff';

const CLASSIFICATION: Record<string, Classe> = {
  'admin/auto-programming': 'platform_admin',
  'admin/boxes': 'platform_admin',
  'admin/boxes/[id]': 'platform_admin',
  // Archivage et suppression : `super_admin` seul, pas `admin`. La classe
  // `platform_admin` couvre les deux, la distinction se teste dans
  // `__tests__/api/admin-box-archive.test.ts`.
  'admin/boxes/[id]/archive': 'platform_admin',
  // Archivage PR 2 (paiement) : arrête les abonnements Stripe d'une box, puis
  // programme son archivage. `super_admin` seul, testé dans
  // `__tests__/api/box-archive-schedule.test.ts`.
  'admin/boxes/[id]/archive-schedule': 'platform_admin',
  'admin/boxes/[id]/auto-programming': 'platform_admin',
  'admin/boxes/[id]/deletion': 'platform_admin',
  // #482 lot 5 PR 6 : remise et plan d'une box offerte. `super_admin` seul,
  // testé dans `__tests__/api/admin-box-discount.test.ts`.
  'admin/boxes/[id]/discount': 'platform_admin',
  // #482 : offrir une box. `super_admin` seul, testé dans
  // `__tests__/api/admin-box-offer.test.ts`.
  'admin/boxes/[id]/offer': 'platform_admin',
  // Renvoyer l'invitation du gérant d'une box créée depuis /admin. Admin et
  // super_admin, testé dans `__tests__/api/admin-box-invitation.test.ts`.
  'admin/boxes/[id]/invitation': 'platform_admin',
  'admin/boxes/[id]/plan': 'platform_admin',
  // #501 : arrêter l'abonnement AthleX d'une box. `super_admin` seul, testé
  // dans `__tests__/api/admin-box-stop.test.ts`.
  'admin/boxes/[id]/stop': 'platform_admin',
  'admin/daily-tournaments': 'platform_admin',
  'admin/geocode-boxes': 'platform_admin',
  'admin/inter-competitions': 'platform_admin',
  'admin/movement-catalog': 'platform_admin',
  'admin/volume-caps': 'platform_admin',
  'auth/browser-session': 'auth',
  'auth/clear-session': 'auth',
  // Bouton de la page d'invitation d'un gérant (#518) : autorisé par le jeton du
  // lien (empreinte dans app_metadata), mène à /auth/confirm qui ouvre la session.
  // Testé dans `__tests__/api/admin-box-invitation.test.ts`.
  'auth/invitation-gerant': 'auth',
  'auth/set-session': 'auth',
  'auth/signup': 'auth',
  'box-export': 'owner_admin',
  'box-revenue': 'owner_admin',
  // Poser ou régénérer la semaine automatique n'est pas une opération
  // d'argent : le coach de la box y a sa place, comme sur l'import PDF.
  'box/[id]/auto-programming': 'box_staff',
  'box/[id]/auto-programming/run': 'box_staff',
  'box/dunning': 'owner_admin',
  // Comptoir P1, PR 5 : réglage du renouvellement au comptoir (colonne réservée au serveur).
  'box/counter-renewal': 'owner_admin',
  'box/invite-code': 'owner_admin',
  'cancel-membership': 'self_service',
  'cancel-programming-subscription': 'owner_admin',
  'cancellation-doc': 'owner_admin',
  'cancellation-request': 'self_service',
  'cancellation-request/review': 'owner_admin',
  'change-membership-plan': 'self_service',
  // Changement de formule (« Mon abonnement ») : le membre pour lui-même,
  // cookie du site ou Bearer de l'app (`getRequestUser`).
  'change-membership-plan/cancel': 'self_service',
  'membership/overview': 'self_service',
  'membership/payment-portal': 'self_service',
  // Arrêt de ses propres abonnements en ligne avant de quitter sa box ou de
  // supprimer son compte (athlex-app#673) : le membre pour lui-même, cookie ou Bearer.
  'me/stop-my-subscriptions': 'self_service',
  // Décision du gérant sur une demande au comptoir : gérant ou co-gérant.
  'members/plan-change-requests/decide': 'owner_admin',
  // #482 : plan de la box pour sa page de paiement, lu par le gérant seul.
  'box-plan': 'primary_owner',
  'box-plan/cancel': 'primary_owner',
  'connect/onboard': 'primary_owner',
  'connect/status': 'primary_owner',
  'create-box': 'auth',
  'create-checkout': 'primary_owner',
  'create-membership-checkout': 'self_service',
  // Lot 3 : aperçu des montants, mêmes contrôles que le checkout (lib partagée).
  'membership-checkout-preview': 'self_service',
  'create-owner-checkout': 'owner_self',
  'create-program-checkout': 'self_service',
  'create-programming-checkout': 'owner_admin',
  dunning: 'owner_admin',
  'invitations/accept': 'token',
  'invitations/send': 'owner_admin',
  // Arret d'un abonnement de salle (S2) : argent -> gerant ou co-gerant seul.
  'members/stop-subscription': 'owner_admin',
  // Comptoir P1, PR 5 : fins d'accès, file des messages et réglage de la box (lecture, clé serveur).
  'members/counter-access': 'owner_admin',
  // S4 : bannissement et suppressions qui arretent des abonnements Stripe.
  'marketplace/offers/delete': 'owner_admin',
  'members/ban': 'owner_admin',
  // Formule d'un membre (`plan_id`, facturation) : gérant ou co-gérant, clé serveur.
  'members/assign-plan': 'owner_admin',
  'membership-plans/delete': 'owner_admin',
  'programs/delete': 'owner_admin',
  'pause-membership': 'owner_admin',
  'promo-codes': 'owner_admin',
  'promo-codes/[id]': 'owner_admin',
  'stripe-connect-webhook': 'webhook',
  'stripe-portal': 'primary_owner',
  'stripe-webhook': 'webhook',
  'subscriber-invoices': 'owner_admin',
  'trial/book': 'public_debit',
  'trial/slots': 'public_debit',
  'upload-box-logo': 'owner_admin',
  'verify-subscription': 'primary_owner',
  'wods/import-pdf': 'box_staff',
};

/**
 * Jeton que le code de la route doit contenir pour sa classe. Une liste vaut
 * « l'un de ces jetons » : `box_staff` a deux résolveurs de titre selon que la
 * route cible la box active (`getAdminBoxes`) ou une box nommée dans l'URL
 * (`isBoxStaff`).
 */
const GARDE: Record<Classe, string | string[] | null> = {
  owner_admin: 'isBoxOwnerAdmin(',
  primary_owner: 'requireBoxOwner(',
  owner_self: "eq('owner_id', user.id)",
  platform_admin: 'super_admin',
  webhook: 'constructEvent',
  auth: null,
  token: 'peek_box_invitation',
  self_service: null,
  public_debit: 'takeToken(',
  box_staff: ['getAdminBoxes(', 'isBoxStaff('],
};

/**
 * Classes dont la route doit elle-même lire la session. `primary_owner` en est
 * exclue : `requireBoxOwner` authentifie et refuse, la route ne fait que suivre.
 */
const SESSION_REQUISE: Classe[] = [
  'owner_admin',
  'owner_self',
  'platform_admin',
  'self_service',
  'box_staff',
];

/** Une route self-service ne s'autorise que sur l'appelant. */
const SELF_SCOPE = ['user.id', 'userId', 'buyerIdentity', 'invitation'];

function routes(dir: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const nom = prefix ? `${prefix}/${entry.name}` : entry.name;
    const complet = path.join(dir, entry.name);
    if (fs.existsSync(path.join(complet, 'route.ts'))) out.push(nom);
    out.push(...routes(complet, nom));
  }
  return out.sort();
}

/** Contrôles déplacés dans une lib partagée : lus avec la route qui les appelle. */
const PARTAGE: Record<string, string[]> = {
  'create-membership-checkout': ['lib/membershipCheckout.ts'],
  'membership-checkout-preview': ['lib/membershipCheckout.ts'],
};

function source(route: string): string {
  return [path.join(API_DIR, ...route.split('/'), 'route.ts'), ...(PARTAGE[route] ?? []).map((f) => path.join(process.cwd(), f))]
    .map((f) => fs.readFileSync(f, 'utf8'))
    .join('\n');
}

/**
 * Archivage PR 2 : routes d'entrée (adhésion, achat, invitation, essai,
 * abonnement de la box). Chacune refuse une box archivée ou en archivage
 * programmé — la clé serveur contourne la règle de la base (PR 1). Les routes
 * d'essai, anonymes et sans clé serveur, rendent le refus de la RPC.
 */
const ENTREES: Record<string, string> = {
  'create-membership-checkout': "refuseClosedBox(supabase, p.box_id, 'achat')",
  'membership-checkout-preview': "refuseClosedBox(supabase, p.box_id, 'achat')",
  'change-membership-plan': "refuseClosedBox(supabase, p.box_id, 'achat')",
  'create-program-checkout': "refuseClosedBox(supabase, p.box_id, 'achat')",
  'create-programming-checkout': "refuseClosedBox(supabase, p.publisher_box_id, 'achat')",
  'invitations/send': "refuseClosedBox(service, invitation.box_id, 'adhesion')",
  'invitations/accept': "boxEntryRefusal(service, invBoxId, 'adhesion')",
  'box/invite-code': "refuseClosedBox(service, box.id, 'adhesion')",
  'trial/book': 'rpcEntryRefusal(result)',
  'trial/slots': 'rpcEntryRefusal(data)',
  'box-plan': "refuseClosedBox(guard.service, boxId, 'abonnement_box')",
  'create-checkout': "refuseClosedBox(supabase, box_id, 'abonnement_box')",
  'stripe-portal': "refuseClosedBox(supabase, box_id, 'abonnement_box')",
  'pause-membership': "refuseClosedBox(supabase, member.box_id, 'achat')",
};

describe('archivage : chaque route d’entrée porte la garde de box fermée', () => {
  it.each(Object.entries(ENTREES))('/api/%s', (route, garde) => {
    expect(source(route)).toContain(garde);
  });
});

describe('gardes des routes d’API (inventaire dérivé du disque)', () => {
  const inventaire = routes(API_DIR);
  let examinees = 0;

  it('trouve les routes sur le disque', () => {
    expect(inventaire.length).toBeGreaterThan(30);
  });

  it.each(inventaire)('la route /api/%s est classée', (route) => {
    expect(CLASSIFICATION[route]).toBeDefined();
  });

  it('aucune classification ne désigne une route disparue', () => {
    for (const route of Object.keys(CLASSIFICATION)) {
      expect(inventaire).toContain(route);
    }
  });

  it.each(inventaire)('la route /api/%s porte la garde de sa classe', (route) => {
    examinees += 1;
    const classe = CLASSIFICATION[route];
    const code = source(route);
    const jeton = GARDE[classe];

    if (Array.isArray(jeton)) expect(jeton.some((j) => code.includes(j))).toBe(true);
    else if (jeton) expect(code).toContain(jeton);
    if (SESSION_REQUISE.includes(classe)) {
      expect(code).toMatch(/getServerUser|getRequestUser|auth\.getUser/);
    }
    if (classe === 'self_service') {
      expect(SELF_SCOPE.some((s) => code.includes(s))).toBe(true);
    }
  });

  it('aucune route d’argent n’autorise un coach', () => {
    for (const [route, classe] of Object.entries(CLASSIFICATION)) {
      if (classe === 'auth' || classe === 'webhook') continue;
      expect(source(route)).not.toMatch(/\[['"]owner['"], ?['"]coach['"]\]/);
    }
  });

  it('aucune route publique anonyme ne détient la clé de service', () => {
    const publiques = Object.entries(CLASSIFICATION)
      .filter(([, classe]) => classe === 'public_debit')
      .map(([route]) => route);
    expect(publiques.length).toBeGreaterThan(0);
    for (const route of publiques) {
      expect(source(route)).not.toMatch(/SERVICE_ROLE/);
    }
  });

  it('a bien examiné toutes les routes trouvées', () => {
    expect(examinees).toBe(inventaire.length);
  });
});
