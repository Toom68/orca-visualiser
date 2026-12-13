# Orca Visualiser — Design System

## Concept: the wire-service instrument

A live operations readout typeset by someone who loves print. Think the wall of a
newsroom or a trading floor built by a typographer: quiet graphite, paper-white ink,
hairline rules, tabular data. **Color exists only as signal. Motion carries the life,
never decoration.** The first version of this app looked like a movie control room —
neon cyan on navy, glow, particles. Real instruments are flat, dense and quiet. That
is what we are building.

The user has seen and approved this direction explicitly (2026-12-11).

## The five laws

1. **No glow.** No `shadowBlur`, no radial-gradient halo sprites, no bloom, no
   particles-for-atmosphere (the plankton field dies), no text-shadow halos, no
   decorative radial washes in the background. Depth comes from line weight, opacity
   layering and flat tonal steps.
2. **Monochrome chrome; hue only as signal.** The interface frame — panels, labels,
   controls, the wheel's structure — is grayscale. Hues appear exclusively where they
   carry meaning: terminal/attention states, diff +/-, the stall alarm.
3. **The stall is the loudest thing on screen.** Exactly one fully saturated color
   exists in the system: the stall alarm orange. Nothing else may compete with it.
4. **Flat chrome.** Panels are solid, squared (2px radius at most), separated by
   1px hairlines. No rounded translucent cards, no box shadows, no glass effects
   outside the liquid-glass controls island (which is a deliberate product feature).
5. **Typography does the talking.** Sentence case everywhere. No tracked-out
   uppercase micro-labels. Mono only for measurement: timestamps, numerals, hashes.
   Middle-dot meta strings are banned — use spacing, alignment and hairlines.

## Tokens

```css
--bg:          #0e0f10;   /* graphite, no blue anywhere */
--bg-2:        #141517;   /* panel base, solid */
--panel:       #141517;
--line:        rgba(255,255,255,0.07);
--line-strong: rgba(255,255,255,0.14);
--text:        #e6e4df;   /* warm paper white */
--dim:         #a3a29c;
--faint:       #808078;   /* meta text — weakest warm gray that stays ≥4.5:1 on panel */
```

Semantic (all deliberately muted except the alarm):

```
working   #e6e4df   paper white — activity reads as brightness + motion, not hue
idle      #6e6e6a   dim gray
waiting   #c9a227   muted amber
done      #58a67e   muted green
failed    #cf5b57   muted red
stall     #ff5c1f   HOT orange — the only saturated color in the app
added     #58a67e   diff green
removed   #cf5b57   diff red
parked    #5b5b56   ghost gray — deliberately dead, dimmer than idle; a parked agent
                    earns no new hue, it earns absence
```

Feed tags: neutral gray by default; only DONE green, FAIL red, STALL hot orange
inherit hue. Mode badge: live = muted green dot, demo/stress = muted amber dot
("this data is not real" is a warning), text sentence case.

## Typography

- **Bricolage Grotesque Variable** is the voice. Big numerals wght 650–720, headings
  550–600, body/labels 450–500. Sentence case. No letterspacing tricks; if tracking
  is used at all it stays within -0.02…0em.
- **Martian Mono Variable** only for measurement: timestamps, numeric readouts,
  commit counts, ids/hashes, the RAM chart axis. Never for panel titles, never for
  decoration.
- Stat labels sentence case ("Agents running" not "AGENTS RUNNING"). Numbers big and
  confident — they are data, not decoration.
- Feed tags may stay uppercase (they are log levels, i.e. data) but rendered as
  hairline-outline chips, not colored fills.

## The wheel (canvas)

- Background: flat `--bg`. No radial wash behind the hub. No plankton/particles.
- Orbit rings: 1px hairlines `rgba(255,255,255,0.05)`–`0.1`. Tick marks dimmer still.
- Hub: the hub is the orchestrator node itself, not a decorative recess or brand
  mark. It uses the same dot-density-as-data construction as ring nodes, scaled up
  for its exchange-point role. The orchestrator monogram owns the node; run/task
  context is smaller and subordinated. If no orchestrator agent is identifiable,
  the hub degrades to a sparse unknown-state node with honest absence copy — never
  an invented glyph or placeholder agent. No halo, no rotating dashed glow rings.
- Agent nodes: flat discs, `--bg-2` fill, 1px rims. Working = bright rim
  (`rgba(230,228,223,0.9)`); idle/done dim. Terminal/attention states get one small
  colored mark at the node edge — nothing more.
- Labels: grotesque, on small solid `--bg` backing plates (2px radius, ~85% opacity,
  3–4px padding) instead of text-shadow halos.
- Message lines: 1px paper-white at opacity scaled by recency. The traveling pulse is
  a small crisp square or dot — never a glow sprite. Motion direction carries meaning.
- Stall: hot orange rim + triangle + label plate tinted hot orange. Singularly loud.
- Branch arcs: thin (1.5px) neutral arcs; +/- diff ticks muted green/red; the most
  recently committed arc slightly brighter. No gradient sweeps.

## Panels and layout

- Solid `--bg-2` panels, 1px `--line` border, ≤2px radius, no shadows, no translucency.
- The header is one strip separated by a hairline — no floating pill-boxes.
- Middle-dot separators (`A · B · C`) are banned: use spacing, columns or hairlines.
- Panel titles sentence case in grotesque 550+. `$ tail -f orca.log` may stay as-is —
  it is literal content (a command), not a costume.
- Browser surfaces carry the system: style the text selection (neutral, not cyan),
  focus rings (neutral or stall-adjacent warmth), scrollbars.

## Controls island

The liquid-glass island stays — it is the user's chosen feature and the one tactile
element in a flat world. Retheme it monochrome: frosted graphite glass, paper-white
glyphs/text, no colored tint. State semantics inside controls (the mode tabs) follow
the same rules as the rest.

## The control surface: lifecycle, deliberately gated

The instrument is no longer purely observational: the user can park a live agent,
keep it on the ring as a ghost, dismiss the ghost from view, and resume it. This is
a law, not a feature list:

- **The write path is a closed set.** Park, resume, dismiss-view, one honest
  status notice to the owning run, and talk-back mail to a validated
  orchestration address — nothing else exists. Every op runs through the
  Rust bridge as a fixed argv from an allowlist, re-validated there; message
  text is bounded, control-character-free and passed as exact argv entries,
  never shell-interpolated. `readonly-guard.test.ts` still fails
  the build if a mutation verb appears outside `bridge/lifecycle.rs`. The app can
  never type into an agent, send a task, or move its own data off the machine.
- **Park asks first.** A deliberate confirm step — real buttons, Escape cancels,
  focus lands on cancel — states what parking does and warns when the agent looks
  mid-work.
- **A parked agent is a ghost, not a deletion.** It stays on the ring: near-empty
  dot density, the x state mark in ghost gray, zero RAM in the per-agent list, no
  stall alarm (a parked agent is not stalling — it is asleep by the user's hand).
  It never counts as running, but it is counted: the ring caption reads
  "n parked". Dismissed ghosts hide by view filter only and always have a way
  back (the show/hide toggle in the shell panel).
- **Resume is a real primitive**, never a cosmetic one: a new terminal in the
  agent's own worktree running `devin --resume <session>`. Offered only when the
  session data exists; failures surface as honest text in the panel.
- **Talk-back speaks through the honest channel.** Selecting an agent with a
  live orchestration address shows a slim input line at the bottom of the
  shell panel: a dot-matrix `>` prompt, a mono input, one nudge button.
  Enter sends the line as orchestration mail (the gentle `question` type —
  it queues behind a busy turn, never interrupts); Esc blurs, empty sends
  nothing. A node with no channel keeps the line visible but disabled with
  the reason spelled out — the instrument never fake-sends. The embed build
  never renders it; fixture modes show it disabled.

## RAM chart

- Candles muted green/red (they are diff semantics). Wick 1px.
- Grid lines hairline, axis labels mono dim.
- Event markers keep semantic colors; stall marker hot orange.

## Texture: ordered dithering — the construction material (escalated 2026-12-11 evening)

The instrument's texture is **ordered (Bayer) dithering** — the tonal language of
wire-service print, LED matrix meters and 1-bit instrumentation. **The user has
escalated this: dither is no longer an accent but the primary construction material
of the wheel — target roughly 80% of the visual field reading as dot-matrix print.**
"Very terminal." The wheel is a dot-matrix instrument display; the clean-type panels
are the readout bezel around it.

What this means — the wheel's graphics are drawn FROM dots, not drawn smooth and
textured after:

- **Orbit rings**: dotted arcs — evenly spaced discrete dots, never continuous strokes.
- **Agent nodes**: halftone discs constructed of dots. **Density is data**: working
  nodes render dense and bright, idle nodes sparse and dim, done/dormant sparser
  still. The dither pattern encodes liveness — instrumentation, not decoration.
- **Brand marks outside the wheel** (for example onboarding artwork): halftone
  plates, never smooth-shaded. The wheel hub itself is reserved for the
  orchestrator node, not the Orca mark.
- **Message lines**: dotted streams; the traveling pulse is a small cluster of dots.
  Streams involving the run orchestrator visibly meet the edge of the hub node —
  not an abstract center point or decorative ring.
- **Branch arcs**: dotted arcs; +/- diff ticks stay muted green/red dots.
- **Hub recess and tonal steps**: Bayer transition bands as before.

The anchors that DO NOT change (these keep it an instrument instead of a screensaver):

- **All type stays clean** — canvas labels, HUD numerals, panel text. Legibility is
  the bezel. The two sanctioned dot-matrix-type exceptions (mode badge, media
  readout) remain the only dithered type.
- **The stall alarm stays pure flat hot orange** — no dither, no texture. The one
  loud thing must not dissolve into print.
- **Panels keep their flat solid chrome** — the dither lives in the instrument
  faces (wheel, RAM meter, badges, artwork), the bezel stays machined.
- The dither never animates; data moves through it. Integer device pixels, cached
  Bayer tiles, zero moiré at 1x and 2x, frame budget held — dot construction must
  cost no more than the smooth primitives it replaces (sprite cache, batching).

Where it lives:

- **The RAM meter is the signature use.** Candles or columns render as stippled
  dot-matrix — value reads as dot density/pattern, like an LED level meter on an
  instrument rack. Semantic green/red stays, muted as ever.
- **Large tonal steps** (the hub recess, deep panel backing) may use a fine Bayer
  transition band instead of a flat step or a gradient. Subtle: visible at squint
  distance as print texture, invisible as noise.
- **Empty and onboarding states** use dithered halftone artwork — never stock
  illustration, never smooth-shaded art.
- **Two typographic exceptions** may be rendered in dot-matrix caps, because their
  counterparts on physical instruments are dot-matrix displays: the mode badge, and
  the now-playing media readout (track/artist — a physical player's display is a
  dot-matrix LCD). Monochrome paper-white; muted amber where the mode badge warns.
  These exceptions apply to those two elements alone — all other text stays clean.
- **Album artwork** is the one external image that enters the system, and the one
  content exception to the monochrome rule: it enters through the print pipeline
  as a **CMYK process plate** — four rotated halftone screens (C 15°, M 75°,
  Y 0°, K 45°) overprinting a paper ground, never a smooth-shaded bitmap. The
  rosette is the point: the art reads as a printed plate glued to the instrument,
  not as a glowing thumbnail. The exception is for process-color *content
  imagery* alone — it does not extend to any signal color elsewhere: states,
  edges and type keep the chrome's semantics.

Bans:

- **Never on the stall alarm.** The hot orange stays pure, flat and untextured.
  Signal clarity outranks texture.
- **No dot-matrix typography anywhere else** — not numerals, not headings. Mono does
  measurement, grotesque does voice, texture stays graphic.
- **The dither never animates.** It is paper, not a screen effect. Data moves; the
  print does not.
- **No moiré.** Render at integer device pixels, pre-render small tiles (4×4 or 8×8
  Bayer) into the existing sprite cache, verify at 1× and 2× devicePixelRatio and at
  all three capture sizes. If a size moirés, the tile or the alignment is wrong —
  fix it, don't ship it.
- Frame budget unchanged: dithering must cost nothing measurable — it is cached
  tiles, not per-pixel work.

## Verification bar

- `impeccable detect` zero findings at 1920×1080, 1440×900 and portrait.
- Screenshots must read flat and quiet: squint test — the only saturated thing
  visible anywhere should be a stall alarm (when present).
- 60fps budget preserved: glow removal should *reduce* frame cost.
- Reduced motion unchanged: no rotation, no pulses.
```
