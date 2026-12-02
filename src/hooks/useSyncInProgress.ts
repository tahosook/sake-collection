import { useState, useEffect } from 'react';
import { isSyncInProgress, subscribeSyncState } from '../services/syncService';

/**
 * クラウド同期（手動・自動）が現在実行中であるかを購読する共通フック
 */
export function useSyncInProgress(): boolean {
  const [inFlight, setInFlight] = useState<boolean>(() => isSyncInProgress());

  useEffect(() => {
    setInFlight(isSyncInProgress());
    return subscribeSyncState((state) => {
      setInFlight(state.inFlight);
    });
  }, []);

  return inFlight;
}
