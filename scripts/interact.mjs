// CDP interaction test: real mouse input against the live canvas.
// Asserts drag pans the map, Shift-drag still rotates, wheel zoom is a real
// spatial zoom (inter-node screen distance grows, anchored at the cursor),
// click selects a node, click on empty space deselects, clicking an idle
// chip expands its pool, dragging along a ring's orbit spins that ring with
// release inertia, the project filter removes rings, reset view restores
// pan+zoom+rotation+spins, double-click fires the Orca focus path, the
// floating cluster's minimal toggle swaps the bottom row for a RAM strip,
// and the column splitters reweight bottom panels.
// Usage: node scripts/interact.mjs [url]
// Env: CAP_W/CAP_H (default 1920x1080).
import { spawn } from 'node:child_process';

const CHROME =
  process.env.OV_CHROME ??
  (process.platform === 'win32'
    ? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
    : process.platform === 'darwin'
      ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
      : '/usr/bin/google-chrome');
const url = process.argv[2] ?? 'http://localhost:1420/?mode=stress&dense=1';
const capW = Number(process.env.CAP_W ?? 1920);
const capH = Number(process.env.CAP_H ?? 1080);
const port = 9222 + Math.floor(Math.random() * 500);

const chrome = spawn(CHROME, [
  '--headless=new',
  '--disable-gpu',
  '--no-sandbox',
  '--disable-dev-shm-usage',
  '--hide-scrollbars',
  `--window-size=${capW},${capH}`,
  `--remote-debugging-port=${port}`,
  '--enable-logging=stderr', '--v=0',
  `--user-data-dir=${process.env.TEMP ?? '/tmp'}/ov-int-${port}`,
  'about:blank',
]);

let chromeErr = '';
chrome.stderr?.on('data', (d) => { chromeErr += d.toString(); if (chromeErr.length > 8000) chromeErr = chromeErr.slice(-8000); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let ws;
let id = 0;
const pending = new Map();
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const msgId = ++id;
    pending.set(msgId, { resolve, reject });
    ws.send(JSON.stringify({ id: msgId, method, params }));
  });

const evalJs = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`eval failed: ${JSON.stringify(r.exceptionDetails)}`);
  return r.result?.value;
};

const mouse = (type, x, y, extra = {}) =>
  send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, ...extra });

const clickAt = async (x, y, clickCount = 1) => {
  await mouse('mousePressed', x, y, { clickCount });
  await mouse('mouseReleased', x, y, { clickCount });
};

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

try {
  let target = null;
  for (let i = 0; i < 40 && !target; i++) {
    await sleep(250);
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      target = list.find((t) => t.type === 'page');
    } catch {}
  }
  if (!target) {
throw new Error(`no debug target — chrome may have failed to start (exit=${chrome.exitCode}). stderr tail: ${chromeErr.slice(-1500)}`);
  }

  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id).resolve(msg.result ?? msg.error);
      pending.delete(msg.id);
    }
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: capW, height: capH, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });

  // Wait for the app to boot with nodes on the wheel.
  let nodes = null;
  for (let i = 0; i < 80; i++) {
    await sleep(500);
    nodes = await evalJs(
      `(() => {
        if (!window.__ovNodePos) return null;
        const rect = document.querySelector('.wheel-canvas')?.getBoundingClientRect();
        const nodes = window.__ovNodePos();
        return rect && nodes?.length ? { rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height }, nodes } : null;
      })()`,
    ).catch(() => null);
    if (nodes) break;
  }
  if (!nodes) throw new Error('app never exposed nodes — dev seams missing?');
  // Ambient drift moves the sky after 60 idle seconds; the checks below aim
  // the pointer at fetched node positions, so the harness takes authority —
  // drift stays off for the whole run (dev-only seam, no-op elsewhere).
  await evalJs('window.__ovWheel && window.__ovWheel.setAmbientDrift(false)');
  let { rect } = nodes;
  // Positions move every frame (rotation, ease-in) — always re-fetch before
  // aiming a pointer at a node.
  const snapshot = async () => {
    const s = await evalJs(
      `(() => {
        const rect = document.querySelector('.wheel-canvas').getBoundingClientRect();
        return { rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height }, nodes: window.__ovNodePos() };
      })()`,
    );
    rect = s.rect;
    return s.nodes;
  };
  const toClient = (n) => ({ x: rect.x + n.x, y: rect.y + n.y });
  const findEmpty = async () => {
    const empty = await evalJs(
      `(() => {
        const nodes = window.__ovNodePos();
        const rings = window.__ovRings ? window.__ovRings() : [];
        const rect = { w: ${rect.w}, h: ${rect.h} };
        const blockers = [
          ...nodes.map((n) => ({ x: n.x, y: n.y, r: n.r })),
          ...rings.flatMap((g) => (g.chip ? [{ x: g.chip.x, y: g.chip.y, r: g.chip.r }] : [])),
        ];
        let best = null, bestD = -1;
        for (let y = 30; y < rect.h - 30; y += 30)
          for (let x = 30; x < rect.w - 30; x += 30) {
            // Ring orbit bands are spin handles now, not empty space — a point
            // within ~14px of an orbit line fails "empty".
            const onOrbit = rings.some((g) => Math.abs(Math.hypot(g.x - x, g.y - y) - g.r) < 14);
            if (onOrbit) continue;
            const d = Math.min(...blockers.map((n) => Math.hypot(n.x - x, n.y - y) - n.r));
            if (d > bestD) { bestD = d; best = { x, y }; }
          }
        return best;
      })()`,
    );
    return empty;
  };

  // --- 0. floating cluster + dot-matrix counters -------------------------
  const chrome = await evalJs(
    `(() => {
      const cluster = document.querySelector('.controls-cluster');
      const buttons = [...document.querySelectorAll('.cluster-btn')].map((b) => b.className);
      const numCanvas = document.querySelector('.stats .num canvas');
      return {
        cluster: !!cluster,
        topbar: !!document.querySelector('.topbar'),
        buttons,
        dotNums: [...document.querySelectorAll('.stats .num canvas')].length,
        numFallback: !numCanvas,
      };
    })()`,
  );
  check('floating cluster, no top bar', chrome.cluster && !chrome.topbar, `buttons=${chrome.buttons.length}`);
  check('cluster holds reset/minimal/fullscreen', chrome.buttons.some((b) => b.includes('view-reset')) && chrome.buttons.some((b) => b.includes('min-toggle')) && chrome.buttons.some((b) => b.includes('fs-toggle')), chrome.buttons.join(','));
  check('dot-matrix stat counters', chrome.dotNums >= 5, `canvases=${chrome.dotNums}`);

  // --- 1. click selects a node ------------------------------------------
  let cur = await snapshot();
  const defaultZoom = (JSON.parse(await evalJs('JSON.stringify(window.__ovCamera())'))).zoomIndex;
  // Aim at a satellite: fixture satellites never change state, while workers
  // churn — a mid-transition worker could sink into the pool between fetch
  // and click.
  const first = cur[cur.length - 1];
  const fp = toClient(first);
  await clickAt(fp.x, fp.y);
  await sleep(400);
  const selected = await evalJs('window.__ovSelected()');
  check('click selects node', selected === first.id, `selected=${selected} expected=${first.id}`);

  // --- 2. drag pans the map ----------------------------------------------
  const empty0 = await findEmpty();
  const cam0 = await evalJs('JSON.stringify(window.__ovCamera())');
  const c0 = JSON.parse(cam0);
  const dx = 110;
  const dy = 60;
  await mouse('mousePressed', rect.x + empty0.x, rect.y + empty0.y);
  for (let i = 1; i <= 8; i++) {
    await mouse('mouseMoved', rect.x + empty0.x + (dx * i) / 8, rect.y + empty0.y + (dy * i) / 8);
    await sleep(16);
  }
  await mouse('mouseReleased', rect.x + empty0.x + dx, rect.y + empty0.y + dy);
  await sleep(300);
  const cam1 = JSON.parse(await evalJs('JSON.stringify(window.__ovCamera())'));
  check(
    'drag pans map',
    Math.abs(cam1.ox - c0.ox - dx) < 30 && Math.abs(cam1.oy - c0.oy - dy) < 30,
    `offset ${c0.ox.toFixed(0)},${c0.oy.toFixed(0)} -> ${cam1.ox.toFixed(0)},${cam1.oy.toFixed(0)}`,
  );

  // --- 2b. Shift-drag still rotates --------------------------------------
  const empty1 = await findEmpty();
  const ex = rect.x + empty1.x;
  const ey = rect.y + empty1.y;
  const rotBefore = (JSON.parse(await evalJs('JSON.stringify(window.__ovCamera())'))).rot;
  await mouse('mousePressed', ex, ey, { modifiers: 8 });
  for (let i = 1; i <= 12; i++) {
    const a = (i / 12) * 1.2;
    await mouse('mouseMoved', ex + 120 * Math.cos(a) - 120, ey + 120 * Math.sin(a), { modifiers: 8 });
    await sleep(16);
  }
  await mouse('mouseReleased', ex + 120 * Math.cos(1.2) - 120, ey + 120 * Math.sin(1.2));
  await sleep(300);
  const rotAfter = (JSON.parse(await evalJs('JSON.stringify(window.__ovCamera())'))).rot;
  check('shift-drag rotates wheel', Math.abs(rotAfter - rotBefore) > 0.05, `rot ${rotBefore.toFixed(3)} -> ${rotAfter.toFixed(3)}`);
  // Restore rotation so the rest of the checks aim at unmoved geometry.
  await evalJs('document.querySelector(".view-reset").click()');
  await sleep(500);

  // --- 2c. dragging along a ring's orbit spins that ring ------------------
  // Find a gap on the innermost sizeable ring's orbit: a point within the
  // annulus band but clear of every node.
  const spinTarget = await evalJs(
    `(() => {
      const rings = window.__ovRings();
      const nodes = window.__ovNodePos();
      const rect = document.querySelector('.wheel-canvas').getBoundingClientRect();
      const r = rings.filter((g) => g.r > 40).sort((a, b) => a.r - b.r)[0];
      if (!r) return null;
      for (let a = 0; a < Math.PI * 2; a += Math.PI / 36) {
        const x = r.x + r.r * Math.cos(a);
        const y = r.y + r.r * Math.sin(a);
        if (x < 20 || y < 20 || x > rect.width - 20 || y > rect.height - 20) continue;
        if (nodes.every((n) => Math.hypot(n.x - x, n.y - y) > n.r + 10)) {
          return { key: r.key, cx: r.x, cy: r.y, r: r.r, a, x, y, spin0: r.spin };
        }
      }
      return null;
    })()`,
  );
  if (!spinTarget) {
    check('ring orbit drag spins ring', false, 'no clear orbit point found');
    check('released ring keeps spinning', false, 'skipped');
  } else {
    const camPre = JSON.parse(await evalJs('JSON.stringify(window.__ovCamera())'));
    const at = (a) => ({ x: rect.x + spinTarget.cx + spinTarget.r * Math.cos(a), y: rect.y + spinTarget.cy + spinTarget.r * Math.sin(a) });
    const sweep = 0.55;
    const p0 = at(spinTarget.a);
    await mouse('mousePressed', p0.x, p0.y);
    for (let i = 1; i <= 10; i++) {
      const p = at(spinTarget.a + (sweep * i) / 10);
      await mouse('mouseMoved', p.x, p.y);
      await sleep(16);
    }
    const pEnd = at(spinTarget.a + sweep);
    await mouse('mouseReleased', pEnd.x, pEnd.y);
    await sleep(250);
    const ringsAfter = JSON.parse(await evalJs('JSON.stringify(window.__ovRings())'));
    const spun = ringsAfter.find((g) => g.key === spinTarget.key);
    const camPost = JSON.parse(await evalJs('JSON.stringify(window.__ovCamera())'));
    check(
      'ring orbit drag spins ring',
      spun !== undefined && spun.spin - spinTarget.spin0 > 0.25 && camPost.ox === camPre.ox && camPost.oy === camPre.oy,
      `spin ${spinTarget.spin0.toFixed(2)} -> ${spun?.spin.toFixed(2)}`,
    );
    // Inertia: the spin must keep growing after release, then decay.
    const s1 = spun?.spin ?? 0;
    await sleep(120);
    const s2 = JSON.parse(await evalJs('JSON.stringify(window.__ovRings())')).find((g) => g.key === spinTarget.key)?.spin ?? 0;
    check('released ring keeps spinning', s2 > s1 + 0.01, `spin ${s1.toFixed(2)} -> ${s2.toFixed(2)}`);
    await evalJs('document.querySelector(".view-reset").click()');
    await sleep(400);
    const spunBack = JSON.parse(await evalJs('JSON.stringify(window.__ovRings())')).find((g) => g.key === spinTarget.key);
    check('reset view unspins rings', spunBack !== undefined && Math.abs(spunBack.spin) < 0.001, `spin=${spunBack?.spin.toFixed(3)}`);
  }

  // --- 3. wheel zoom is spatial: ring distance grows --------------------
  const dist0 = await evalJs(
    `(() => {
      const r = window.__ovRings();
      if (r.length < 2) return null;
      return Math.hypot(r[0].x - r[1].x, r[0].y - r[1].y);
    })()`,
  );
  const zoomBefore = (JSON.parse(await evalJs('JSON.stringify(window.__ovCamera())'))).zoomIndex;
  const zoomPoint = { x: rect.x + rect.w * 0.62, y: rect.y + rect.h * 0.45 };
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: zoomPoint.x, y: zoomPoint.y, deltaX: 0, deltaY: -120 });
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: zoomPoint.x, y: zoomPoint.y, deltaX: 0, deltaY: -120 });
  await sleep(800);
  const dist1 = await evalJs(
    `(() => {
      const r = window.__ovRings();
      if (r.length < 2) return null;
      return Math.hypot(r[0].x - r[1].x, r[0].y - r[1].y);
    })()`,
  );
  const zoomIn = (JSON.parse(await evalJs('JSON.stringify(window.__ovCamera())'))).zoomIndex;
  check(
    'wheel zoom is spatial (distance grows)',
    zoomIn === zoomBefore + 2 && dist0 !== null && dist1 !== null && dist1 > dist0 * 1.4,
    `d ${dist0?.toFixed(0)} -> ${dist1?.toFixed(0)}, zoom ${zoomBefore} -> ${zoomIn}`,
  );
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: zoomPoint.x, y: zoomPoint.y, deltaX: 0, deltaY: 120 });
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: zoomPoint.x, y: zoomPoint.y, deltaX: 0, deltaY: 120 });
  await sleep(800);
  const zoomOut = (JSON.parse(await evalJs('JSON.stringify(window.__ovCamera())'))).zoomIndex;
  check('zoom detents return', zoomOut === zoomBefore, `zoom ${zoomBefore} -> ${zoomIn} -> ${zoomOut}`);

  // --- 3b. deep zoom expands idle pools; far zoom shows rings only -------
  const chipsAtMid = JSON.parse(await evalJs('JSON.stringify(window.__ovRings())')).filter((g) => g.chip);
  for (let i = 0; i < 4; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: rect.x + rect.w / 2, y: rect.y + rect.h / 2, deltaX: 0, deltaY: -120 });
  }
  await sleep(900);
  const ringsDeep = JSON.parse(await evalJs('JSON.stringify(window.__ovRings())'));
  // Rings expanded by a chip click keep their "−N" badge — only unexpanded
  // pools must fully open at deep zoom.
  const pooledAtDeep = ringsDeep.filter((g) => g.chip && !g.expanded);
  check('deep zoom expands idle pools', chipsAtMid.length === 0 ? true : pooledAtDeep.length === 0, `chips mid=${chipsAtMid.length} deep=${pooledAtDeep.length}`);
  const nodesDeep = (await snapshot()).length;
  for (let i = 0; i < 8; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: rect.x + rect.w / 2, y: rect.y + rect.h / 2, deltaX: 0, deltaY: 120 });
  }
  await sleep(900);
  const nodesFar = (await snapshot()).length;
  check('far zoom shows rings only', nodesFar < nodesDeep, `nodes deep=${nodesDeep} far=${nodesFar}`);
  await evalJs('document.querySelector(".view-reset").click()');
  await sleep(500);

  // --- 4. idle chip click expands its pool -------------------------------
  const ringsMid = JSON.parse(await evalJs('JSON.stringify(window.__ovRings())'));
  const chipped = ringsMid.find((g) => g.chip && g.chip.x > 0 && g.chip.x < rect.w && g.chip.y > 0 && g.chip.y < rect.h);
  if (!chipped) {
    check('idle chip click expands pool', false, 'no ring with a visible idle chip');
  } else {
    await clickAt(rect.x + chipped.chip.x, rect.y + chipped.chip.y);
    await sleep(800);
    const after = JSON.parse(await evalJs('JSON.stringify(window.__ovRings())'));
    const ring = after.find((g) => g.key === chipped.key);
    // Expanded pools keep the chip as a "−N" badge just off the orbit, so
    // `chip` stays non-null — `expanded` is the state that flips.
    check('idle chip click expands pool', ring !== undefined && ring.expanded === true && ring.chip !== null, `chip=${JSON.stringify(ring?.chip ?? null)} expanded=${ring?.expanded}`);
    await clickAt(rect.x + chipped.chip.x, rect.y + chipped.chip.y);
    await sleep(500);
  }

  // --- 5. double-click fires the focus path ------------------------------
  cur = await snapshot();
  const dbl = cur[cur.length - 1];
  const dp = toClient(dbl);
  await clickAt(dp.x, dp.y, 1);
  await clickAt(dp.x, dp.y, 2);
  await sleep(400);
  const focusLog = await evalJs('JSON.stringify(window.__ovFocusLog ?? [])');
  check('dblclick focuses node', JSON.parse(focusLog).some((f) => f.id === dbl.id), `focusLog=${focusLog}`);

  // --- 6. click empty space deselects ------------------------------------
  const empty = await findEmpty();
  await clickAt(rect.x + empty.x, rect.y + empty.y);
  await sleep(400);
  const afterEmpty = await evalJs('window.__ovSelected()');
  check('click empty deselects', afterEmpty === null, `selected=${afterEmpty}`);

  // --- 7. project filter removes the ring + counts honestly --------------
  const ringsAll = JSON.parse(await evalJs('JSON.stringify(window.__ovRings())'));
  const victim = ringsAll.find((g) => g.key !== 'unattributed') ?? ringsAll[0];
  if (!victim) {
    check('project filter removes ring', false, 'no rings to filter');
    check('project filter restores ring', false, 'skipped');
  } else {
    const hiddenCount = await evalJs(`window.__ovFilter(${JSON.stringify([victim.key])})`);
    await sleep(1200);
    const ringsFiltered = JSON.parse(await evalJs('JSON.stringify(window.__ovRings())'));
    check(
      'project filter removes ring',
      hiddenCount >= 1 && !ringsFiltered.some((g) => g.key === victim.key),
      `hid ${hiddenCount} member(s) of ${victim.key}`,
    );
    await evalJs('window.__ovFilter([])');
    await sleep(1200);
    const ringsBack = JSON.parse(await evalJs('JSON.stringify(window.__ovRings())'));
    check('project filter restores ring', ringsBack.some((g) => g.key === victim.key), `rings=${ringsBack.length}`);
  }

  // --- 8. unattributed ring exists + honestly labelled --------------------
  const ringsNow = JSON.parse(await evalJs('JSON.stringify(window.__ovRings())'));
  const un = ringsNow.find((g) => g.key === 'unattributed');
  check('unattributed ring present', un !== undefined && un.label === 'unattributed' && un.liveCount >= 1, un ? `n=${un.liveCount}` : 'missing');

  // --- 9. bottom splitter resizes the bottom row -------------------------
  const bottomBefore = await evalJs('document.querySelector(".chart").getBoundingClientRect().height');
  const sp = await evalJs(
    `(() => { const r = document.querySelector('.split-bottom').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
  );
  await mouse('mousePressed', sp.x, sp.y);
  for (let i = 1; i <= 8; i++) {
    await mouse('mouseMoved', sp.x, sp.y - i * 15);
    await sleep(16);
  }
  await mouse('mouseReleased', sp.x, sp.y - 120);
  await sleep(300);
  const bottomAfter = await evalJs('document.querySelector(".chart").getBoundingClientRect().height');
  check('splitter resizes bottom row', bottomAfter > bottomBefore + 60, `h ${Math.round(bottomBefore)} -> ${Math.round(bottomAfter)}`);

  // --- 10. reset-view button restores pan + zoom + rotation ----------------
  const resetRect = await evalJs(
    `(() => { const r = document.querySelector('.view-reset').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
  );
  await clickAt(resetRect.x, resetRect.y);
  await sleep(500);
  const rst = JSON.parse(await evalJs('JSON.stringify(window.__ovCamera())'));
  check('reset view restores camera', rst.rot === 0 && rst.zoomIndex === defaultZoom && rst.ox === 0 && rst.oy === 0, `camera=${JSON.stringify(rst)} defaultZoom=${defaultZoom}`);

  // --- 10b. column splitter reweights bottom panels ------------------------
  const widths0 = await evalJs(
    `JSON.stringify({ c: document.querySelector('.chart').getBoundingClientRect().width, f: document.querySelector('.feed').getBoundingClientRect().width })`,
  );
  const colSp = await evalJs(
    `(() => { const r = document.querySelector('.split-panel[data-panel="chart"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
  );
  await mouse('mousePressed', colSp.x, colSp.y);
  for (let i = 1; i <= 8; i++) {
    await mouse('mouseMoved', colSp.x + i * 18, colSp.y);
    await sleep(16);
  }
  await mouse('mouseReleased', colSp.x + 144, colSp.y);
  await sleep(300);
  const widths1 = await evalJs(
    `JSON.stringify({ c: document.querySelector('.chart').getBoundingClientRect().width, f: document.querySelector('.feed').getBoundingClientRect().width })`,
  );
  const w0 = JSON.parse(widths0);
  const w1 = JSON.parse(widths1);
  check('column splitter reweights panels', w1.c > w0.c + 60 && w1.f < w0.f - 60, `chart ${Math.round(w0.c)} -> ${Math.round(w1.c)}, feed ${Math.round(w0.f)} -> ${Math.round(w1.f)}`);

  // --- 10c. minimal toggle swaps bottom row for the RAM strip --------------
  const minBtn = await evalJs(
    `(() => { const r = document.querySelector('.min-toggle').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
  );
  await clickAt(minBtn.x, minBtn.y);
  await sleep(400);
  const minOn = await evalJs(
    `JSON.stringify({ minimal: document.querySelector('.stage').dataset.minimal, strip: document.querySelector('.ram-strip').offsetParent !== null, rows: document.querySelectorAll('.ram-strip .rs').length, panels: document.querySelector('.chart').offsetParent !== null })`,
  );
  await clickAt(minBtn.x, minBtn.y);
  await sleep(400);
  const minOff = await evalJs(`JSON.stringify({ minimal: document.querySelector('.stage').dataset.minimal, panels: document.querySelector('.chart').offsetParent !== null })`);
  const mo = JSON.parse(minOn);
  const mf = JSON.parse(minOff);
  check('minimal toggle shows RAM strip', mo.minimal === '1' && mo.strip && mo.rows >= 1 && !mo.panels, `rows=${mo.rows}`);
  check('minimal toggle restores panels', mf.minimal === '0' && mf.panels, `minimal=${mf.minimal}`);

  // --- 11. music strip collapses + the grip drags it ----------------------
  const stripInfo = await evalJs(
    `(() => {
      const s = document.querySelector('.music-strip');
      if (!s || s.hidden) return { present: false };
      const r = s.getBoundingClientRect();
      return { present: true, x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`,
  );
  if (!stripInfo.present) {
    check('music strip collapse', true, 'skipped — no now-playing snapshot');
    check('music strip grip drag', true, 'skipped — no now-playing snapshot');
  } else {
    const clickCollapse = async () => {
      // The strip is bottom-anchored and shrinks upward when collapsed —
      // re-measure the button every time.
      const cb = await evalJs(
        `(() => { const r = document.querySelector('.music-collapse').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
      );
      await clickAt(cb.x, cb.y);
    };
    await clickCollapse();
    await sleep(250);
    const collapsed = await evalJs('document.querySelector(".music-strip").dataset.collapsed');
    await clickCollapse();
    await sleep(250);
    const expanded = await evalJs('document.querySelector(".music-strip").dataset.collapsed');
    check('music strip collapse', collapsed === '1' && expanded === '0', `collapsed=${collapsed} expanded=${expanded}`);
    const grip = await evalJs(
      `(() => { const r = document.querySelector('.music-grip').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
    );
    const hostBefore = await evalJs('JSON.stringify(document.querySelector(".music-host").getBoundingClientRect())');
    await mouse('mousePressed', grip.x, grip.y);
    for (let i = 1; i <= 8; i++) {
      await mouse('mouseMoved', grip.x - i * 20, grip.y - i * 10);
      await sleep(16);
    }
    await mouse('mouseReleased', grip.x - 160, grip.y - 80);
    await sleep(250);
    const hostAfter = await evalJs('JSON.stringify(document.querySelector(".music-host").getBoundingClientRect())');
    const hb = JSON.parse(hostBefore);
    const ha = JSON.parse(hostAfter);
    check('music strip grip drag', Math.abs(ha.x - hb.x) > 60 || Math.abs(ha.y - hb.y) > 30, `host ${Math.round(hb.x)},${Math.round(hb.y)} -> ${Math.round(ha.x)},${Math.round(ha.y)}`);
  }

  // --- 12. attention director: counter + N key fly-to --------------------
  // Stress mode always keeps at least one stall alive, so attention >= 1.
  const attnList = JSON.parse(await evalJs('JSON.stringify(window.__ovAttention ? window.__ovAttention() : [])'));
  check('attention itinerary non-empty', attnList.length >= 1, `attention=${attnList.length} kinds=${attnList.map((a) => a.kind).join(',')}`);
  const stat = await evalJs(
    `(() => { const el = document.querySelector('[data-stat="attention"]'); return el ? { hidden: el.hidden, num: el.querySelector('.num').textContent, top: el.dataset.top } : null; })()`,
  );
  check(
    'needs you counter visible',
    stat !== null && stat.hidden === false && Number(stat.num) === attnList.length,
    `stat=${JSON.stringify(stat)}`,
  );
  const topId = attnList[0]?.id;
  await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n' }))`);
  await sleep(1400);
  const selAfterN = await evalJs('window.__ovSelected()');
  check('n key selects loudest attention node', selAfterN === topId, `selected=${selAfterN} expected=${topId}`);
  // The camera glides the node to canvas centre.
  const centred = await evalJs(
    `(() => {
      const rect = document.querySelector('.wheel-canvas').getBoundingClientRect();
      const n = window.__ovNodePos().find((x) => x.id === ${JSON.stringify(topId)});
      return n ? Math.hypot(n.x - rect.width / 2, n.y - rect.height / 2) : null;
    })()`,
  );
  check('n key flies node to centre', centred !== null && centred < 110, `dist=${centred === null ? 'node not hit-testable' : centred.toFixed(0)}px`);
  // Selecting acknowledged the node — a stalled node stays (truth), other
  // kinds leave the itinerary.
  const attnAfter = JSON.parse(await evalJs('JSON.stringify(window.__ovAttention())'));
  const topStill = attnAfter.find((a) => a.id === topId);
  check(
    'select acknowledges attention',
    topId === undefined || (attnList[0].kind === 'stalled' ? topStill !== undefined : topStill === undefined),
    `kind=${attnList[0]?.kind} still=${JSON.stringify(topStill ?? null)}`,
  );
  // --- 13. voice toggle exists and flips state -------------------------
  const voiceBefore = await evalJs(
    `(() => { const b = document.querySelector('[data-voice-toggle]'); if (!b) return null; b.click(); return b.getAttribute('data-voice-on'); })()`,
  );
  await sleep(300);
  const voiceAfter = await evalJs(`document.querySelector('[data-voice-toggle]')?.getAttribute('data-voice-on') ?? null`);
  check('voice toggle flips state', voiceBefore === '1' && voiceAfter === '0', `on=${voiceBefore} -> ${voiceAfter}`);
  await evalJs(`document.querySelector('[data-voice-toggle]')?.click()`);

  // --- 14. return digest: quiet when nothing happened, doors when it did --
  // The seam drives the watcher's real onReturn path; the "empty window" case
  // asks for a window starting in the future, which can contain no entries.
  await evalJs('window.__ovAway.show(60_000, Date.now() + 60_000)');
  await sleep(300);
  const cardEmpty = await evalJs('window.__ovAway.status().card');
  check('digest stays quiet on an empty away window', cardEmpty === false, `card=${cardEmpty}`);

  const entries = await evalJs('window.__ovAway.status().entries');
  await evalJs('window.__ovAway.show(47 * 60_000, Date.now() - 47 * 60_000)');
  await sleep(400);
  const cardInfo = await evalJs(
    `(() => {
      const d = document.querySelector('.digest');
      if (!d) return null;
      return { header: d.querySelector('.digest-head') ? true : false, doors: [...d.querySelectorAll('.digest-name')].map((b) => b.dataset.agent) };
    })()`,
  );
  check('return digest shows on return with news', cardInfo !== null && cardInfo.header === true && entries > 0, `card=${cardInfo !== null} journal=${entries}`);

  if (cardInfo && cardInfo.doors.length) {
    const door = cardInfo.doors[0];
    const cam0d = JSON.parse(await evalJs('JSON.stringify(window.__ovCamera())'));
    const dr = await evalJs(
      `(() => { const r = document.querySelector('.digest-name').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
    );
    await clickAt(dr.x, dr.y);
    await sleep(900);
    const sel = await evalJs('window.__ovSelected()');
    const cam1d = JSON.parse(await evalJs('JSON.stringify(window.__ovCamera())'));
    const doorPos = await evalJs(
      `(() => { const n = window.__ovNodePos().find((n) => n.id === ${JSON.stringify(door)}); return n ? { x: n.x, y: n.y } : null; })()`,
    );
    // Flight lands the node near canvas centre; a gone node only selects.
    const centred = doorPos ? Math.hypot(doorPos.x - rect.w / 2, doorPos.y - rect.h * 0.52) < 90 : true;
    check(
      'digest door selects + flies the camera',
      sel === door && centred,
      `door=${door} selected=${sel} pos=${JSON.stringify(doorPos)} pan ${Math.round(cam0d.ox)},${Math.round(cam0d.oy)} -> ${Math.round(cam1d.ox)},${Math.round(cam1d.oy)}`,
    );
  } else {
    check('digest door selects + flies the camera', false, 'no named doors on the card');
  }

  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(200);
  const cardAfterEsc = await evalJs('document.querySelector(".digest") === null');
  check('Esc dismisses the digest', cardAfterEsc === true, `gone=${cardAfterEsc}`);
  // --- 15. talk-back input: present, honestly disabled in fixture mode ---
  cur = await snapshot();
  const talkNode = cur[cur.length - 1];
  const tbp = toClient(talkNode);
  await clickAt(tbp.x, tbp.y);
  await sleep(400);
  const talk = await evalJs(
    `(() => {
      const row = document.querySelector('.shell-talk');
      const input = document.querySelector('.shell-talk-input');
      const note = document.querySelector('.shell-talk-note');
      return row && input && note ? { hidden: row.hidden, disabled: input.disabled, note: note.textContent ?? '', prompt: !!row.querySelector('.shell-talk-prompt canvas, .shell-talk-prompt *') } : null;
    })()`,
  );
  check(
    'talk-back input present, honestly disabled',
    talk !== null && talk.hidden === false && talk.disabled === true && talk.note.length > 0,
    JSON.stringify(talk),
  );

  const fps = await evalJs('JSON.stringify(window.__ovFps ? window.__ovFps.stats() : null)');
  console.log('fps:', fps ?? 'n/a');
} finally {
  ws?.close();
  chrome.kill();
}

const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `\n${failed.length} check(s) failed` : '\nall checks passed');
process.exit(failed.length ? 1 : 0);
