import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { cookies } from 'next/headers';
import { cache } from 'react';
import { boxAccessState } from '@/lib/boxAccess';
import { boxHint } from '@/lib/auth/destination';

const SUPABASE_URL     = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
/**
 * Pas de repli sur la clé anon (lot J2). Un client « service » qui porte la
 * clé anon échoue plus loin, et il échoue en mentant : la RLS et les triggers
 * réservés au backend (`request_is_backend()`, `boxes_auto_programming_guard`)
 * refusent l'écriture avec un « accès refusé » qui accuse l'utilisateur, alors
 * que la panne est une variable d'environnement manquante. On échoue ici,
 * bruyamment, avec le nom de la variable.
 */
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

export async function getAccessToken(): Promise<string | null> {
  const cookieStore = await cookies();
  return cookieStore.get('sb-access-token')?.value ?? null;
}

/** L'utilisateur d'un jeton de session, vérifié par GoTrue ; null si absent, invalide ou expiré. */
export async function userFromAccessToken(accessToken: string | null) {
  if (!accessToken) return null;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { Authorization: `Bearer ${accessToken}`, apikey: SUPABASE_ANON_KEY },
    cache: 'no-store',
  });
  if (!res.ok) return null;
  const user = await res.json();
  return user?.id ? user : null;
}

export const getServerUser = cache(async () => userFromAccessToken(await getAccessToken()));

export async function createClient() {
  const accessToken = await getAccessToken();
  return createSupabaseClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: accessToken ? { headers: { Authorization: `Bearer ${accessToken}` } } : {},
  });
}

export function createServiceClient() {
  if (!SUPABASE_SERVICE_KEY) {
    throw new Error(
      'SUPABASE_SERVICE_ROLE_KEY manquante : les écritures serveur sont impossibles. '
      + "Ajoute-la aux variables d'environnement (Vercel et .env.local).",
    );
  }
  return createSupabaseClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

export async function getServerProfile(supabase: Awaited<ReturnType<typeof createClient>>, userId?: string) {
  const uid = userId ?? (await getServerUser())?.id;
  if (!uid) return null;
  const { data } = await supabase
    .from('profiles').select('id, username, role, level, elo').eq('id', uid).single();
  return data as {
    id: string; username: string; role: string; level: string; elo: number;
  } | null;
}

/** Titre de l'appelant sur une box, décidé par la base (lot 5-B). */
export type BoxRole = 'owner' | 'coach';

type BoxRow = {
  id: string; name: string; slug: string; owner_id: string;
  city: string | null; logo_url: string | null;
  is_active: boolean; created_at: string;
  allowed_tournament_formats: string[] | null;
  /** 'owner' = gérant ou co-gérant · 'coach' = coach actif de la box. */
  my_role: BoxRole;
};

export const ACTIVE_BOX_COOKIE = 'active_box_id';

/**
 * Toutes les box administrées par l'utilisateur, avec son titre sur chacune.
 *
 * Lot 5-B : une seule source. La règle « qui administre quoi, et à quel titre »
 * vivait à trois endroits (ici, dans le résolveur client, et dans un appel
 * séparé à `is_box_owner_admin`) ; elle vit maintenant dans la RPC
 * `get_my_admin_boxes()`. Le titre est décidé par la base, pas recomposé ici :
 * c'est lui qui ouvre ou ferme les routes argent côté serveur.
 *
 * Aucun paramètre d'identité : l'autorité est `auth.uid()` dans la base. Un
 * `userId` passé par l'appelant n'aurait servi qu'à laisser croire que le
 * résolveur décide, alors qu'il ne fait que transmettre le JWT.
 *
 * Les administrateurs globaux ne sont volontairement pas énumérés ici : la RPC
 * répond « quelles box j'administre en tant que staff ». Ils n'y étaient pas
 * non plus avant (l'ancienne lecture filtrait sur `owner_id`), donc aucune
 * régression — mais c'est un choix, pas un oubli.
 */
export async function getAdminBoxes(
  supabase: Awaited<ReturnType<typeof createClient>>,
): Promise<BoxRow[]> {
  const { data, error } = await supabase.rpc('get_my_admin_boxes');
  if (error) {
    // Une panne de la RPC ne doit pas se lire comme « aucune box administrée » :
    // ce repli-là afficherait « Box non configurée » à un gérant dont la box
    // existe. On échoue bruyamment plutôt que de mentir avec aplomb.
    throw new Error(`get_my_admin_boxes a échoué : ${error.message}`);
  }
  return (data ?? []) as BoxRow[];
}

export type MyDestination = { destination: string; box_id: string | null; box_role: BoxRole | null };

/** Options du cookie de box active, partagées par le sélecteur et la route de destination. */
export const ACTIVE_BOX_COOKIE_OPTIONS = {
  // Pas httpOnly : le résolveur client (getMyBox) le lit. La valeur n'est qu'un
  // identifiant de box, revalidé côté serveur à chaque lecture.
  httpOnly: false,
  sameSite: 'lax' as const,
  path: '/',
  maxAge: 60 * 60 * 24 * 365,
};

/**
 * Destination de l'appelant et box retenue, décidées par la base
 * (`get_my_destination`), avec le cookie de box active comme simple indice :
 * la fonction ne le suit que s'il désigne une box du titre retenu.
 */
export const getMyDestination = cache(async (): Promise<MyDestination> => {
  const supabase = await createClient();
  const hint = boxHint((await cookies()).get(ACTIVE_BOX_COOKIE)?.value);
  const { data, error } = await supabase.rpc('get_my_destination', { p_box_hint: hint });
  if (error) throw new Error(`get_my_destination a échoué : ${error.message}`);
  const row = (Array.isArray(data) ? data[0] : data) as MyDestination | undefined;
  return row ?? { destination: 'compte', box_id: null, box_role: null };
});

/**
 * The currently-active box for the dashboard: celle que rend
 * `get_my_destination` (un gérant de A et coach de B est sur A, même si le
 * cookie désigne B). Sans box rendue (compte admin qui gère aussi une box), le
 * cookie revalidé contre les box administrées, sinon la plus ancienne.
 * Returns null when the user administrates no box.
 */
export async function getActiveBox(
  supabase: Awaited<ReturnType<typeof createClient>>,
): Promise<BoxRow | null> {
  const boxes = await getAdminBoxes(supabase);
  if (boxes.length === 0) return null;

  const { box_id } = await getMyDestination();
  const chosen = box_id ? boxes.find((b) => b.id === box_id) : undefined;
  if (chosen) return chosen;

  const cookieStore = await cookies();
  const wanted = cookieStore.get(ACTIVE_BOX_COOKIE)?.value;
  const active = wanted ? boxes.find((b) => b.id === wanted) : undefined;
  return active ?? boxes[0];
}

export interface BoxBillingState {
  /** Multi-box owner subscription is active/trialing/past_due. */
  multiActive: boolean;
  /** This box is unlocked by the owner's active Multi plan. */
  coveredByMulti: boolean;
  /** This is an additional box and Multi is not active → must upgrade to unlock. */
  requiresMulti: boolean;
  /** Owner-level (Multi) subscription is past_due: payment-failure banner. */
  ownerPastDue: boolean;
  /** Number of boxes owned directly by the box owner. */
  boxCount: number;
  /** This box is the owner's primary (oldest) box. */
  isPrimary: boolean;
}

/**
 * Billing entitlement for a given box under the owner-level Solo/Multi model.
 *
 * - The primary (oldest) box keeps its legacy per-box `box_subscriptions` gate.
 * - Every additional box is LOCKED until the owner has an active Multi plan
 *   (`owner_subscriptions`) whose `box_quota` covers it (base + 29 €/box).
 *
 * Uses the service client so it resolves correctly for co-owners too (billing
 * follows the box's actual `owner_id`, not the current viewer).
 */
export async function getBoxBillingState(
  box: { id: string; owner_id: string },
): Promise<BoxBillingState> {
  const svc = createServiceClient();

  const { data: owned } = await svc
    .from('boxes').select('id, created_at')
    .eq('owner_id', box.owner_id)
    .order('created_at', { ascending: true });
  const ids = (owned ?? []).map((b) => (b as { id: string }).id);
  const boxCount = ids.length;
  const index = ids.indexOf(box.id);
  const isPrimary = index === 0;

  const { data: sub } = await svc
    .from('owner_subscriptions')
    .select('status, box_quota, billing_source, stripe_customer_id, stripe_subscription_id, current_period_end')
    .eq('owner_id', box.owner_id)
    .maybeSingle();

  const s = sub as {
    status: string;
    box_quota: number;
    billing_source: string | null;
    stripe_customer_id: string | null;
    stripe_subscription_id: string | null;
    current_period_end: string | null;
  } | null;
  // Mêmes règles que la ligne de box : active / past_due / essai en cours
  // ouvrent, canceled / expired ferment ; une ligne offerte n'expire jamais.
  const ownerAccess = boxAccessState(s ? { ...s, trial_ends_at: s.current_period_end } : null);
  const multiActive = !!s && !ownerAccess.locked;
  const ownerPastDue = ownerAccess.banner === 'past_due';
  // Ranked position of this box among the owner's boxes (1-based).
  const rank = index >= 0 ? index + 1 : boxCount;
  const coveredByMulti = multiActive && (s?.box_quota ?? 0) >= rank;
  const requiresMulti = !coveredByMulti && !isPrimary;

  return { multiActive, coveredByMulti, requiresMulti, boxCount, isPrimary, ownerPastDue };
}
