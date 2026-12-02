'use client';

import { useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { DESTINATION_ROUTE } from '@/lib/auth/destination';

/**
 * Destination du logo sur les pages publiques : la landing pour un visiteur,
 * la route de destination pour un compte connecté (c'est la base qui choisit
 * l'espace, get_my_destination). Tant que la session n'est pas lue, le lien
 * vaut celui d'un visiteur.
 */
export function useHomeHref(): string {
  const [href, setHref] = useState('/landing');

  useEffect(() => {
    let vivant = true;
    (async () => {
      const { data: { user } } = await createClient().auth.getUser();
      if (vivant && user) setHref(DESTINATION_ROUTE);
    })();
    return () => { vivant = false; };
  }, []);

  return href;
}
