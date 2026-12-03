import { useEffect, useRef } from 'react';
import { AutoSyncTrigger } from '../domain/autoSyncPolicy';
import { triggerAutoSync } from '../services/autoSyncService';

export interface UseAutoSyncOptions {
  /** 初回 DB 読み込み完了後に true とする (!isLoading) */
  enabled: boolean;
  /** 自動同期成功時にコレクション再読込を行うコールバック */
  onSyncComplete: () => Promise<void> | void;
}

/**
 * 起動時・フォアグラウンド復帰時・バックグラウンド移行時の低頻度自動同期を接続するフック
 *
 * 設計: docs/archive/auto-sync-design.md §2, §3.3
 * - 起動時: 初回 DB 読み込み完了後に 1 回だけ 'startup' を発火（1時間以上経過時のみ同期）
 * - visibilitychange: 'visible' -> 'foreground' / 'hidden' -> 'background' を発火
 * - 失敗時も例外を投げず UI をブロックしない
 */
export function useAutoSync({ enabled, onSyncComplete }: UseAutoSyncOptions): void {
  const onSyncCompleteRef = useRef(onSyncComplete);
  onSyncCompleteRef.current = onSyncComplete;

  const hasTriggeredStartupRef = useRef<boolean>(false);
  const isMountedRef = useRef<boolean>(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!enabled) {
      return;
    }

    const runAutoSync = async (trigger: AutoSyncTrigger): Promise<void> => {
      try {
        const runResult = await triggerAutoSync(trigger);
        if (runResult.status === 'synced' && isMountedRef.current) {
          await onSyncCompleteRef.current();
        }
      } catch {
        // コールバック失敗を含め UI へ未処理拒否を波及させない
      }
    };

    if (!hasTriggeredStartupRef.current) {
      hasTriggeredStartupRef.current = true;
      void runAutoSync('startup');
    }

    if (typeof document === 'undefined') {
      return;
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void runAutoSync('foreground');
      } else if (document.visibilityState === 'hidden') {
        void runAutoSync('background');
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [enabled]);
}
