'use client';

import { createContext, useContext, type ReactNode } from 'react';

// OFFRES_PUBLIQUES (#482) lue par le layout serveur et transmise ici : dans le
// navigateur, VERCEL_ENV n'existe pas. Défaut : faux, le comportement de production.
const OffresContext = createContext(false);

export function OffresProvider({ offres, children }: { offres: boolean; children: ReactNode }) {
  return <OffresContext.Provider value={offres}>{children}</OffresContext.Provider>;
}

export const useOffres = () => useContext(OffresContext);
