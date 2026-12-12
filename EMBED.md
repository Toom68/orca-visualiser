# Embedding the Orca Visualiser

This document is written for an AI coding agent asked to put the Orca Visualiser
demo on a web page. It describes exactly what the bundle does, the two ways to
consume it, every configuration surface, and the host-page obligations.

## What you get

`npm run build:embed` produces `dist-embed/` — four runtime files that must stay
in the same directory when deployed:

| file | size (gzip) | role |
|---|---|---|
| `orca-visualiser-embed.js` | ~994 KB (652 KB) | IIFE bundle; contains the whole app. No React, no Tauri code. |
| `orca-visualiser-embed.css` | ~224 KB (148 KB) | All app styles incl. inlined woff2 fonts as data URIs. |
| `orca-visualiser-embed-fonts.css` | ~188 KB (140 KB) | Only the 9 `@font-face` blocks; auto-attached by the widget. |
| `index.html` | <1 KB | Ready-made document-mode page (the iframe path). |

Copy all four together. The JS locates the CSS files relative to its own URL
(`document.currentScript.src`), so renaming or relocating one file without the
others breaks the widget.

## What it renders

The edition is locked to **demo mode**: a fixture bridge replays a scripted
~90-second run on a loop — agents joining, messages pulsing between wheel nodes,
a log feed, a RAM chart, a music strip. It is fully animated with no backend.
There is no live mode, no Tauri path, and **no write path** (lifecycle buttons
are removed; nothing the user clicks can affect anything outside the widget).

## Path A — iframe (document mode)

Serve `dist-embed/index.html` (or your own page containing `<div id="app">`,
the CSS link, and the script tag — copy that file's body verbatim) and point an
iframe at it:

```html
<iframe src="/embed/index.html" width="1280" height="800" frameborder="0"></iframe>
```

In document mode the instrument fills the whole iframe viewport and follows
`window.innerWidth/innerHeight`, so resizing the iframe re-lays it out.

Document-mode configuration goes in the iframe URL query string:

| param | values | effect |
|---|---|---|
| `color` | `trial` | Packet streams on the wheel draw in `#7ba3c8` (blueprint-ink blue) instead of paper white. This is the feature-flagged color trial. |
| `demo-music` | `cycling` (default), `paused`, `no-art`, `long-title`, `none` | Music-strip fixture scene. `none` removes the strip. |
| `fps` | `1` | Shows the fps readout. |

Example: `/embed/index.html?color=trial&demo-music=none`.

## Path B — script embed (widget mode)

Put a mount element on the host page, then load the script as a classic
(non-module) script:

```html
<div id="orca-vis" style="width: 880px; height: 560px"></div>
<script src="/embed/orca-visualiser-embed.js"></script>
```

The bootstrap mounts **every** element matching `#orca-vis` or `[data-orca-vis]`
— multiple widgets per page work. If the script runs with no mount and no
`#app`, it inserts a mount right after its own `<script>` tag.

Each mount gets an **open shadow root**; the app inside is style-isolated in
both directions — host CSS cannot reach in, widget CSS cannot leak out (verified
against a hostile host page: global `div { border: 4px dashed magenta }`, serif
`html` font-size, `!important` button styles — the widget renders unchanged).

Per-mount configuration via data attributes (override the global
`window.OrcaVisualiserConfig`, which itself is optional):

```html
<div data-orca-vis data-color="trial" data-music="none" data-fps="1"></div>
<script>
  window.OrcaVisualiserConfig = { color: 'trial', music: 'cycling', fps: false };
</script>
```

`data-fps` is boolean-ish: presence enables unless the value is `0` or `false`.

## Sizing and layout

- **Host controls the box.** The widget is `display:block; width:100%;
  aspect-ratio:8/5; min-height:320px` by default; any host rule on the mount
  element (width, height, aspect-ratio, grid/flex placement) wins because host
  styles beat `:host` rules.
- All layout is computed from the mount's `clientWidth/clientHeight` via a
  `ResizeObserver` — never from the window — so resizing the mount re-lays it
  out live, and `rem` is scoped to `--ov-rem` on the mount (host `html` font
  size is irrelevant).
- **Micro layout:** below 620px wide or 430px tall the widget drops the side
  rails, feed, chart, and shell, keeping the wheel and a slim topbar. At
  business-card size the constellation is the instrument.

## Global API

After boot, `window.OrcaVisualiserEmbed` exists if at least one mount was
attempted:

```ts
{
  version: '0.9.0',
  mounts: number,          // live count of successfully mounted apps
  fps(): stats | null,     // first mount's frame stats (avgMs, p99Ms, worstMs…)
  destroy(): void,         // tears down every mount and the document font link
}
```

## Host-page requirements — the full list

1. Serve all four `dist-embed` files from the same directory.
2. The script is a **classic IIFE** — do not add `type="module"` or `defer` in a
   way that drops `document.currentScript` resolution (a `defer` attribute is
   fine; `async` usually is too since it falls back to scanning
   `script[src]` for the filename).
3. CSP, if present, must allow: the script origin, `style-src` for the two CSS
   files (and `data:` for fonts), `img-src data:` for inlined cover art,
   `font-src data:`.
4. One-time page side effects the widget performs (all benign):
   - Appends **one** `<link rel="stylesheet" data-orca-vis="fonts">` to
     `document.head` pointing at the fonts CSS. Required: canvas text uses the
     document `FontFaceSet`, which shadow-scoped `@font-face` cannot reach. The
     file declares only `@font-face` — it styles nothing and cannot leak.
   - Reads/writes the `ov:layout` `localStorage` key (shared with the main app)
     for split-rail positions; wrapped in try/catch, safe under storage denial.
   - Uses `matchMedia('(prefers-reduced-motion: reduce)')` — honors reduced
     motion automatically (pulses become static fading paths).

## Verification captures

Headless Chrome runs (see `scripts/capture-embed.mjs`) at `docs/screenshots/`:

- `embed-1920x1080.png` — document mode, full instrument.
- `embed-widget-1920x1080.png` — two widgets on a hostile host page.
- `embed-micro-500x400.png` — micro layout at 500×400.
- `embed-trial-1920x1080.png`, `embed-trial-wheel-b.png` — color trial; the
  wheel detail shows accent-blue packets.

All runs: ~60 fps, zero console errors, zero page errors, zero failed requests.
