import { StrictMode, useEffect, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { GlassButtonGroup, GlassButtonGroupItem } from '@/components/liquid-glass/glass-button-group';
import { GlassSelect } from '@/components/liquid-glass/glass-select';
import { GlassTabs } from '@/components/liquid-glass/glass-tabs';
import { GlassToaster, toast } from '@/components/liquid-glass/glass-toast';
import type { DataMode, RunInfo } from '../shared/contract';
import './controls.css';

export type RecordChoice = '1920x1080' | '1080x1920';

export interface ControlsProps {
  mode: DataMode;
  runs: RunInfo[];
  pinnedRunId: string | null;
  onModeChange(mode: DataMode): void;
  onRunChange(runId: string | null): void;
  onRecord(size: RecordChoice | null): void;
  /** Record mode hides every control and toast. */
  hidden?: boolean;
}

export interface UpdateNotice {
  version: string;
  notes: string | null;
  install: () => Promise<void>;
}

const AUTO = '__auto__';

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

function LandscapeIcon() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="6.5" width="18" height="11" rx="2.5" />
    </svg>
  );
}

function PortraitIcon() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="6.5" y="3" width="11" height="18" rx="2.5" />
    </svg>
  );
}

let pending: UpdateNotice | null = null;
let toasterReady = false;
let shownVersion: string | null = null;

function showUpdate(update: UpdateNotice): void {
  if (shownVersion === update.version) return;
  shownVersion = update.version;
  toast('Update available', {
    description: update.notes ? clip(update.notes.replace(/\s+/g, ' ').trim(), 90) : `Version ${update.version} is ready to install.`,
    duration: Infinity,
    action: { label: 'Restart', onAction: () => update.install() },
  });
}

const COMPACT = '(max-width: 1199px), (max-height: 799px)';
const watchCompact = (change: () => void): (() => void) => {
  const query = window.matchMedia(COMPACT);
  query.addEventListener('change', change);
  return () => query.removeEventListener('change', change);
};

function Controls(props: ControlsProps) {
  const { mode, runs, pinnedRunId, onModeChange, onRunChange, onRecord, hidden } = props;
  const compact = useSyncExternalStore(watchCompact, () => window.matchMedia(COMPACT).matches, () => false);

  useEffect(() => {
    toasterReady = !hidden;
    if (hidden) {
      toast.dismiss();
      shownVersion = null;
      return;
    }
    if (pending) showUpdate(pending);
  }, [hidden]);

  if (hidden) return null;

  const modes: { value: DataMode; label: string }[] = [
    { value: 'live', label: 'Live' },
    { value: 'demo', label: 'Demo' },
  ];
  if (import.meta.env.DEV || mode === 'stress') modes.push({ value: 'stress', label: 'Stress' });

  const labelClass = `block truncate whitespace-nowrap ${compact ? 'max-w-[7.5rem]' : 'max-w-[14rem]'}`;
  const runOptions = [
    { value: AUTO, label: <span className={labelClass}>Auto: newest active run</span> },
    ...runs.map((r) => ({ value: r.id, label: <span className={labelClass}>{clip(r.objective || r.id, 60)}</span> })),
  ];

  return (
    <div className={`flex items-center ${compact ? 'gap-3' : 'gap-4'}`}>
      <GlassTabs<DataMode> aria-label="Data mode" size="lg" value={mode} onValueChange={onModeChange} options={modes} highlightClassName="bg-[#2a2b2d]" className="border border-white/10 bg-[#17181a]/85 text-[#e6e4df] shadow-none" />
      <GlassSelect
        label={<span className="sr-only">Run</span>}
        className={`${compact ? 'w-40' : 'w-72'} [&>:first-child]:sr-only [&_[data-slot=select-value]]:min-w-0 [&_[data-slot=select-value]]:truncate`}
        value={pinnedRunId ?? AUTO}
        onValueChange={(v) => onRunChange(v === null || v === AUTO ? null : v)}
        options={runOptions}
      />
      <GlassButtonGroup aria-label="Record mode" size="lg" className="border border-white/10 bg-[#17181a]/85 text-[#e6e4df] shadow-none">
        <GlassButtonGroupItem aria-label="Record at 1920 by 1080" onClick={() => onRecord('1920x1080')}>
          <LandscapeIcon />
          {!compact && <span className="tabular-nums">1920×1080</span>}
        </GlassButtonGroupItem>
        <GlassButtonGroupItem aria-label="Record at 1080 by 1920" onClick={() => onRecord('1080x1920')}>
          <PortraitIcon />
          {!compact && <span className="tabular-nums">1080×1920</span>}
        </GlassButtonGroupItem>
      </GlassButtonGroup>
      <GlassToaster gather={false} side="top" align="center" offset={72} aria-label="Notifications" />
    </div>
  );
}

export function mountControls(container: HTMLElement, initial: ControlsProps): { update(props: Partial<ControlsProps>): void; unmount(): void } {
  let current = initial;
  const root: Root = createRoot(container);
  const render = (): void => {
    root.render(
      <StrictMode>
        <Controls {...current} />
      </StrictMode>,
    );
  };
  render();
  return {
    update(next) {
      current = { ...current, ...next };
      render();
    },
    unmount() {
      toast.dismiss();
      root.unmount();
      toasterReady = false;
    },
  };
}

/** Shows the "Update available" toast with a Restart action. Wire it to the updater. */
export function notifyUpdate(update: UpdateNotice): void {
  pending = update;
  if (toasterReady) showUpdate(update);
}
