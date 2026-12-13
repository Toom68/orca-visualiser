import type { DataMode } from '../shared/contract';

export type RecordChoice = '1920x1080' | '1080x1920';

export interface ProjectOption {
  key: string;
  label: string;
}

export interface UpdateNotice {
  version: string;
  notes: string | null;
  install: () => Promise<void>;
}

export interface ControlsProps {
  mode: DataMode;
  projects: ProjectOption[];
  hiddenProjects: ReadonlySet<string>;
  hiddenCount: number;
  onModeChange(mode: DataMode): void;
  onProjectToggle(key: string, hide: boolean): void;
  onProjectsReset(): void;
  onRecord(size: RecordChoice | null): void;
  /** Voice props are declared for parity with controls/index.tsx; the embed
   * edition never mounts controls and voice is permanently off there. */
  voice?: { enabled: boolean; volume: number; available: boolean };
  onVoiceToggle?(): void;
  onVoiceVolume?(volume: number): void;
  hidden?: boolean;
}

/**
 * Embed-edition stub: the instrument ships without the controls island — the
 * mode tabs are meaningless in a demo-locked embed, record mode would rewrite
 * the host page's URL, and the glass engine's DOM snapshots/portals do not
 * belong inside a shadow tree. Aliased over controls/index.tsx by
 * vite.embed.config.ts so React and @ui-sdk never enter the embed bundle.
 */
export function mountControls(_container: HTMLElement, _initial: ControlsProps): { update(props: Partial<ControlsProps>): void; unmount(): void } {
  return { update() {}, unmount() {} };
}

export function notifyUpdate(): void {}
