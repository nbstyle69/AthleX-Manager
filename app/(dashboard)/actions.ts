'use server';

import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { ACTIVE_BOX_COOKIE, ACTIVE_BOX_COOKIE_OPTIONS, createClient, getAdminBoxes } from '@/lib/supabase/server';

/**
 * Sets the active box for the multi-box back-office. Rejects any box the
 * current user does not administrate (guards against a forged cookie / IDOR).
 */
export async function setActiveBox(boxId: string): Promise<void> {
  const supabase = await createClient();
  const boxes = await getAdminBoxes(supabase);
  if (!boxes.some((b) => b.id === boxId)) return;

  const cookieStore = await cookies();
  cookieStore.set(ACTIVE_BOX_COOKIE, boxId, ACTIVE_BOX_COOKIE_OPTIONS);
  revalidatePath('/', 'layout');
}
