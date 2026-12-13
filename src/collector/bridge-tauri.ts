import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';

import type { Bridge, DevinDialogueRow, DevinSessionRow, DevinUsageRow, DevinUsageTotal, LifecycleRequest, LifecycleResult, MachineSettings, MachineStatus, NowPlayingSnapshot, NowPlayingTransportCommand, SourceRequest, SourceResult, VizState } from '../shared/contract';
import { createVizStateSnapshotMeta } from './vizstate-snapshot';

let cachedAppVersion: Promise<string> | null = null;

function appVersion(): Promise<string> {
  cachedAppVersion ??= getVersion().catch(() => 'unknown');
  return cachedAppVersion;
}

export function createTauriBridge(): Bridge {
  return {
    readSource(req: SourceRequest): Promise<SourceResult> {
      return invoke<SourceResult>('read_source', { req });
    },
    agentLifecycle(req: LifecycleRequest): Promise<LifecycleResult> {
      return invoke<LifecycleResult>('agent_lifecycle', { req });
    },
    devinMaxRowId(): Promise<number> {
      return invoke<number>('devin_max_row_id');
    },
    devinSessions(sinceSec: number): Promise<DevinSessionRow[]> {
      return invoke<DevinSessionRow[]>('devin_sessions', { sinceSec });
    },
    devinUsageTotals(sessionId: string, upToRowId: number): Promise<DevinUsageTotal[]> {
      return invoke<DevinUsageTotal[]>('devin_usage_totals', { sessionId, upToRowId });
    },
    devinUsageSince(afterRowId: number, limit: number): Promise<DevinUsageRow[]> {
      return invoke<DevinUsageRow[]>('devin_usage_since', { afterRowId, limit });
    },
    devinDialogueSince(afterRowId: number, limit: number): Promise<DevinDialogueRow[]> {
      return invoke<DevinDialogueRow[]>('devin_dialogue_since', { afterRowId, limit });
    },
    devinDefaultModel(): Promise<string | null> {
      return invoke<string | null>('devin_default_model');
    },
    machineStatus(force = false): Promise<MachineStatus> {
      return invoke<MachineStatus>('machine_status', { force });
    },
    machineSettings(): Promise<MachineSettings> {
      return invoke<MachineSettings>('machine_settings');
    },
    saveMachineSettings(settings: MachineSettings): Promise<MachineStatus> {
      return invoke<MachineStatus>('save_machine_settings', { settings });
    },
    async writeVizStateSnapshot(state: VizState): Promise<void> {
      await invoke<void>('write_vizstate_snapshot', {
        stateJson: JSON.stringify(state),
        meta: createVizStateSnapshotMeta(state, await appVersion()),
      });
    },
    async nowPlaying(): Promise<NowPlayingSnapshot | null> {
      try {
        return await invoke<NowPlayingSnapshot | null>('now_playing_snapshot');
      } catch {
        return null;
      }
    },
    async controlNowPlaying(command: NowPlayingTransportCommand): Promise<boolean> {
      try {
        return await invoke<boolean>('now_playing_control', { command });
      } catch {
        return false;
      }
    },
    async voiceSpeak(text: string, volume: number): Promise<boolean> {
      try {
        const res = await invoke<LifecycleResult>('voice_speak', { text, volume });
        return res.ok;
      } catch {
        return false;
      }
    },
    async systemIdle(): Promise<number | null> {
      try {
        return await invoke<number | null>('system_idle');
      } catch {
        return null;
      }
    },
  };
}
