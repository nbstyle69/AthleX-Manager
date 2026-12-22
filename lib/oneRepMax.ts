/**
 * Mouvements à 1RM qu'un % de complexe peut nommer (nbstyle69/athlex-app#752).
 * Miroir de `prStorage.ts` et `oneRepMaxBase.ts` (athlex-app) : mêmes libellés,
 * même tolérance d'écriture, à modifier des deux côtés (listes du contrat de format).
 */
import { movementMatchKey } from '@/lib/gymMovements';

/** Les 25 records d'haltérophilie de l'onglet PR de l'app, dans son ordre. */
export const WEIGHTLIFTING_PR_MOVEMENTS = [
  'Back Squat', 'Front Squat', 'Deadlift', 'Bench Press', 'Strict Press',
  'Push Press', 'Push Jerk', 'Split Jerk', 'Power Jerk', 'Squat Clean', 'Power Clean',
  'Muscle Clean', 'Hang Power Clean', 'Hang Squat Clean', 'Squat Snatch', 'Snatch Balance',
  'Muscle Snatch', 'Power Snatch', 'Hang Power Snatch', 'Hang Squat Snatch', 'Clean & Jerk',
  'Power Clean & Jerk', 'Overhead Squat', 'Thruster', 'Hip Thrust',
] as const;

/** Sans ligne dans l'onglet PR : leur 1RM vient d'un autre record, choisi par l'app. */
export const DERIVED_1RM_MOVEMENTS = [
  'Snatch', 'Tall Snatch', 'Snatch Pull', 'Snatch High Pull', 'Hang Snatch', 'High Hang Snatch', 'Low Hang Snatch',
  'Clean', 'Tall Clean', 'Clean Pull', 'Clean High Pull', 'Hang Clean', 'High Hang Clean', 'Low Hang Clean',
  'Jerk', 'Tall Jerk',
] as const;

const NAME_BY_KEY: ReadonlyMap<string, string> = new Map(
  [...WEIGHTLIFTING_PR_MOVEMENTS, ...DERIVED_1RM_MOVEMENTS].map(m => [movementMatchKey(m), m] as [string, string]),
);

/** Libellé d'un mouvement à 1RM, casse, tirets, espaces et pluriel ignorés ; sinon `null`. */
export function oneRepMaxMovement(name: string): string | null {
  return NAME_BY_KEY.get(movementMatchKey(name ?? '')) ?? null;
}
