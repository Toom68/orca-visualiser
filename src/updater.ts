import { relaunch } from '@tauri-apps/plugin-process';
import { check } from '@tauri-apps/plugin-updater';

export interface AvailableUpdate {
  version: string;
  notes: string | null;
  install: () => Promise<void>;
}

const INITIAL_DELAY_MS = 10_000;
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export function initUpdater(onAvailable: (update: AvailableUpdate) => void): () => void {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
    return () => undefined;
  }

  let disposed = false;
  let intervalId: number | undefined;

  const checkForUpdate = async (): Promise<void> => {
    if (disposed) {
      return;
    }

    try {
      const update = await check();
      if (!update || disposed) {
        return;
      }

      onAvailable({
        version: update.version,
        notes: update.body ?? null,
        install: async () => {
          await update.downloadAndInstall();
          await relaunch();
        },
      });
    } catch {}
  };

  const timeoutId = window.setTimeout(() => {
    void checkForUpdate();
    intervalId = window.setInterval(() => {
      void checkForUpdate();
    }, CHECK_INTERVAL_MS);
  }, INITIAL_DELAY_MS);

  return () => {
    disposed = true;
    window.clearTimeout(timeoutId);
    if (intervalId !== undefined) {
      window.clearInterval(intervalId);
    }
  };
}
