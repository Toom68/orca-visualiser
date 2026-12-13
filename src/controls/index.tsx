import { StrictMode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Menu, MenuCheckboxItem, MenuContent, MenuItem, MenuItemIndicator, MenuTrigger } from '@ui-sdk/react/menu';
import { GlassButtonGroup, GlassButtonGroupItem } from '@/components/liquid-glass/glass-button-group';
import { GlassPopupAnchor, GlassPopupSurface, useGlassPopup } from '@/components/liquid-glass/glass-popup';
import { GlassTabs } from '@/components/liquid-glass/glass-tabs';
import { GlassToaster, toast } from '@/components/liquid-glass/glass-toast';
import type { DataMode } from '../shared/contract';
import './controls.css';

export type RecordChoice = '1920x1080' | '1080x1920';

export interface ProjectOption {
  key: string;
  label: string;
}

export interface ControlsProps {
  mode: DataMode;
  /** Project rings currently on the map, in display order. */
  projects: ProjectOption[];
  /** Project keys the user has hidden. */
  hiddenProjects: ReadonlySet<string>;
  /** Members removed by the filter right now — the honest count. */
  hiddenCount: number;
  onModeChange(mode: DataMode): void;
  /** Toggle one project: `hide` true drops its ring, false restores it. */
  onProjectToggle(key: string, hide: boolean): void;
  /** Restore every hidden project. */
  onProjectsReset(): void;
  onRecord(size: RecordChoice | null): void;
  /** Voice switch state for the speaker glyph; undefined = no voice (embed). */
  voice?: { enabled: boolean; volume: number; available: boolean };
  onVoiceToggle?(): void;
  onVoiceVolume?(volume: number): void;
  /** Record mode hides every control and toast. */
  hidden?: boolean;
}

export interface UpdateNotice {
  version: string;
  notes: string | null;
  install: () => Promise<void>;
}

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

/** The speaker glyph is built from dots — the instrument's construction material. */
function SpeakerGlyph({ off }: { off: boolean }) {
  const dots: [number, number][] = [];
  for (let y = 5; y <= 9; y++) dots.push([1, y], [2, y]);
  for (let x = 3; x <= 4; x++) for (let y = 4; y <= 10; y++) dots.push([x, y]);
  for (let x = 5; x <= 6; x++) for (let y = 3; y <= 11; y++) dots.push([x, y]);
  if (off) {
    // A dot-matrix X where the sound waves would be.
    dots.push([9, 4], [10, 5], [11, 6], [9, 6], [10, 7], [11, 8]);
  } else {
    for (const radius of [2.6, 4.2]) {
      for (const deg of [-50, -25, 0, 25, 50]) {
        const a = (deg * Math.PI) / 180;
        dots.push([Math.round(6 + Math.cos(a) * radius), Math.round(7 + Math.sin(a) * radius)]);
      }
    }
  }
  const seen = new Set<string>();
  return (
    <svg aria-hidden viewBox="0 0 13 14" className="size-4" fill="currentColor">
      {dots
        .filter(([x, y]) => {
          const key = `${x},${y}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .map(([x, y]) => (
          <circle key={`${x},${y}`} cx={x + 0.5} cy={y + 0.5} r={0.62} />
        ))}
    </svg>
  );
}

/**
 * The voice switch. Click toggles speech; right-click opens the smallest
 * possible volume popover. Dimmed when no speech backend exists.
 */
function VoiceControl(props: { voice: NonNullable<ControlsProps['voice']>; onToggle?: () => void; onVolume?: (volume: number) => void }) {
  const { voice, onToggle, onVolume } = props;
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent): void => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', key);
    };
  }, [open]);

  return (
    <span className="relative inline-flex" ref={wrapRef}>
      <GlassButtonGroup aria-label="Voice announcements" size="lg" className="border border-white/10 bg-[#17181a]/85 text-[#e6e4df] shadow-none">
        <GlassButtonGroupItem
          aria-label={voice.enabled ? 'Mute voice announcements' : 'Unmute voice announcements'}
          aria-pressed={voice.enabled}
          data-voice-toggle=""
          data-voice-on={voice.enabled ? '1' : '0'}
          onClick={() => onToggle?.()}
          onContextMenu={(event) => {
            event.preventDefault();
            setOpen((v) => !v);
          }}
          title={voice.available ? 'Voice announcements — right-click for volume' : 'Voice announcements (no speech backend on this machine)'}
          className={voice.enabled ? (voice.available ? '' : 'opacity-60') : 'opacity-45'}
        >
          <SpeakerGlyph off={!voice.enabled} />
        </GlassButtonGroupItem>
      </GlassButtonGroup>
      {open && (
        <div className="absolute top-full right-0 z-50 mt-2 flex h-9 w-32 items-center rounded-full border border-white/10 bg-[#17181a]/95 px-3">
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={voice.volume}
            aria-label="Voice volume"
            onChange={(event) => onVolume?.(Number(event.target.value))}
            className="voice-volume h-1 w-full cursor-pointer appearance-none rounded-full bg-white/20 accent-[#e6e4df]"
          />
        </div>
      )}
    </span>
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

/**
 * The project filter: a checkbox per ring — checked means on the map. The
 * trigger reads as a scope ("3 of 5 projects") and the footer reports what
 * the curation actually removes, so nothing disappears unaccounted.
 */
function ProjectFilter(props: { projects: ProjectOption[]; hidden: ReadonlySet<string>; hiddenCount: number; compact: boolean; onToggle: (key: string, hide: boolean) => void; onReset: () => void }) {
  const { projects, hidden, hiddenCount, compact, onToggle, onReset } = props;
  const popup = useGlassPopup();
  const shown = projects.length - Math.min(hidden.size, projects.length);
  const trigger = hidden.size === 0 ? 'All projects' : `${shown} of ${projects.length} projects`;
  return (
    <Menu>
      <MenuTrigger
        data-glass-host=""
        aria-label="Project filter"
        className={`flex h-12 cursor-pointer items-center gap-2 rounded-full border border-white/10 bg-[#17181a]/85 pr-4 pl-5 text-[15px] font-medium text-[#e6e4df] shadow-none outline-none select-none focus-visible:ring-2 focus-visible:ring-[#3291FF] ${compact ? 'max-w-40' : 'max-w-72'}`}
      >
        <GlassPopupAnchor popup={popup} />
        <span className="truncate whitespace-nowrap">{trigger}</span>
        {hiddenCount > 0 && <span className="shrink-0 text-[11px] opacity-55 tabular-nums">{hiddenCount} hidden</span>}
        <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="size-4 shrink-0 opacity-60">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </MenuTrigger>
      <MenuContent
        data-glass-popup=""
        data-glass-skip=""
        sideOffset={12}
        className="min-w-56 rounded-3xl p-1.5 text-[15px] text-[#e6e4df] outline-none"
      >
        <GlassPopupSurface popup={popup} />
        <div className="max-h-72 overflow-y-auto rounded-[18px]">
          {projects.length === 0 && <div className="px-3.5 py-2.5 text-[13px] opacity-55">No projects on the map yet</div>}
          {projects.map((p) => (
            <MenuCheckboxItem
              key={p.key}
              value={p.key}
              checked={!hidden.has(p.key)}
              onCheckedChange={(checked) => onToggle(p.key, !checked)}
              closeOnSelect={false}
              className="relative flex h-10 cursor-pointer items-center rounded-2xl px-3.5 font-medium outline-none select-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-40 data-[highlighted]:bg-white/10"
            >
              <span className="mr-2.5 inline-flex w-4 shrink-0 justify-center text-[#e6e4df]">
                <MenuItemIndicator className="inline-flex">✓</MenuItemIndicator>
              </span>
              <span className="truncate">{p.label}</span>
            </MenuCheckboxItem>
          ))}
          {hidden.size > 0 && (
            <MenuItem
              onSelect={onReset}
              className="relative mt-1 flex h-9 cursor-pointer items-center rounded-2xl px-3.5 text-[13px] font-medium opacity-75 outline-none select-none data-[highlighted]:bg-white/10 data-[highlighted]:opacity-100"
            >
              Show all · {hiddenCount} hidden
            </MenuItem>
          )}
        </div>
      </MenuContent>
    </Menu>
  );
}

function Controls(props: ControlsProps) {
  const { mode, projects, hiddenProjects, hiddenCount, onModeChange, onProjectToggle, onProjectsReset, onRecord, voice, onVoiceToggle, onVoiceVolume, hidden } = props;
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

  return (
    <div className={`flex items-center ${compact ? 'gap-3' : 'gap-4'}`}>
      <GlassTabs<DataMode> aria-label="Data mode" size="lg" value={mode} onValueChange={onModeChange} options={modes} highlightClassName="bg-[#2a2b2d]" className="border border-white/10 bg-[#17181a]/85 text-[#e6e4df] shadow-none" />
      <ProjectFilter projects={projects} hidden={hiddenProjects} hiddenCount={hiddenCount} compact={compact} onToggle={onProjectToggle} onReset={onProjectsReset} />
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
      {voice && <VoiceControl voice={voice} onToggle={onVoiceToggle} onVolume={onVoiceVolume} />}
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
