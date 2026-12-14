'use client';

import { useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { getMyBox } from '@/lib/getMyBox';
import ChangePlan from '@/components/settings/ChangePlan';

/**
 * Réglages › Changer de plan (#482, lot 5 PR 3). La page est sous le layout de
 * Réglages : un coach y est refusé avant d'arriver ici. Le serveur réserve
 * ensuite le changement au gérant de la box.
 */
export default function ChangePlanPage() {
  const [boxId, setBoxId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const active = await getMyBox(createClient());
      if (!cancelled && active) setBoxId(active.id);
    })();
    return () => { cancelled = true; };
  }, []);

  if (!boxId) {
    return (
      <div className="flex justify-center py-20" role="status" aria-live="polite">
        <div className="w-6 h-6 border-2 border-ax-input-border border-t-ax-text rounded-full animate-spin" />
      </div>
    );
  }
  return <ChangePlan boxId={boxId} />;
}
