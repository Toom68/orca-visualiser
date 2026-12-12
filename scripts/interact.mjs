// CDP interaction test: real mouse input against the live canvas.
// Asserts drag rotates the wheel, click selects a node, click on empty
// space deselects, wheel events step the zoom detents, and double-click
// on a node fires the Orca focus path (__ovFocusLog).
// Usage: node scripts/interact.mjs [url]
// Env: CAP_W/CAP_H (default 1920x1080).
import { spawn } from 'node:child_process';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const url = process.argv[2] ?? 'http://localhost:1420/?mode=stress';
const capW = Number(process.env.CAP_W ?? 1920);
const capH = Number(process.env.CAP_H ?? 1080);
const port = 9222 + Math.floor(Math.random() * 500);

const chrome = spawn(CHROME, [
  '--headless=new',
  '--disable-gpu',
  '--hide-scrollbars',
  `--window-size=${capW},${capH}`,
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${process.env.TEMP}/ov-int-${port}`,
  'about:blank',
]);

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
  if (!target) throw new Error('no debug target');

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

  // --- 1. click selects a node ------------------------------------------
  let cur = await snapshot();
  const first = cur[0];
  const fp = toClient(first);
  await clickAt(fp.x, fp.y);
  await sleep(400);
  const selected = await evalJs('window.__ovSelected()');
  check('click selects node', selected === first.id, `selected=${selected} expected=${first.id}`);

  // --- 2. drag rotates the wheel ----------------------------------------
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const R = Math.min(rect.w, rect.h) * 0.3;
  const rotBefore = await evalJs('window.__ovWheel.camera.rot');
  await mouse('mousePressed', cx + R, cy);
  for (let i = 1; i <= 10; i++) {
    const a = (i / 10) * 0.9;
    await mouse('mouseMoved', cx + R * Math.cos(a), cy + R * Math.sin(a));
    await sleep(16);
  }
  await mouse('mouseReleased', cx + R * Math.cos(0.9), cy + R * Math.sin(0.9));
  await sleep(300);
  const rotAfter = await evalJs('window.__ovWheel.camera.rot');
  check('drag rotates wheel', Math.abs(rotAfter - rotBefore) > 0.05, `rot ${rotBefore} -> ${rotAfter}`);

  // --- 3. wheel zoom steps the detents ----------------------------------
  const zoomBefore = await evalJs('window.__ovWheel.camera.zoomIndex');
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY: -120 });
  await sleep(400);
  const zoomIn = await evalJs('window.__ovWheel.camera.zoomIndex');
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY: 120 });
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY: 120 });
  await sleep(400);
  const zoomOut = await evalJs('window.__ovWheel.camera.zoomIndex');
  check('wheel zoom detents', zoomIn === zoomBefore + 1 && zoomOut === zoomBefore - 1, `zoom ${zoomBefore} -> ${zoomIn} -> ${zoomOut}`);

  // --- 4. double-click fires the focus path ------------------------------
  cur = await snapshot();
  const dbl = cur[0];
  const dp = toClient(dbl);
  await clickAt(dp.x, dp.y, 1);
  await clickAt(dp.x, dp.y, 2);
  await sleep(400);
  const focusLog = await evalJs('JSON.stringify(window.__ovFocusLog ?? [])');
  check('dblclick focuses node', JSON.parse(focusLog).some((f) => f.id === dbl.id), `focusLog=${focusLog}`);

  // --- 5. click empty space deselects ------------------------------------
  const empty = await evalJs(
    `(() => {
      const nodes = window.__ovNodePos();
      const rect = { w: ${rect.w}, h: ${rect.h} };
      let best = null, bestD = -1;
      for (let y = 30; y < rect.h - 30; y += 40)
        for (let x = 30; x < rect.w - 30; x += 40) {
          const d = Math.min(...nodes.map((n) => Math.hypot(n.x - x, n.y - y) - n.r));
          if (d > bestD) { bestD = d; best = { x, y }; }
        }
      return best;
    })()`,
  );
  await clickAt(rect.x + empty.x, rect.y + empty.y);
  await sleep(400);
  const afterEmpty = await evalJs('window.__ovSelected()');
  check('click empty deselects', afterEmpty === null, `selected=${afterEmpty}`);

  // --- 6. bottom splitter resizes the bottom row ------------------------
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

  // --- 7. reset-view button restores rotation + zoom ---------------------
  const resetRect = await evalJs(
    `(() => { const r = document.querySelector('.view-reset').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
  );
  await clickAt(resetRect.x, resetRect.y);
  await sleep(500);
  const afterReset = await evalJs('JSON.stringify({ rot: window.__ovWheel.camera.rot, z: window.__ovWheel.camera.zoomIndex })');
  const rst = JSON.parse(afterReset);
  check('reset view restores camera', rst.rot === 0 && rst.z === 3, `camera=${afterReset}`);

  // --- 8. music strip collapses + the grip drags it -----------------------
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

  const fps = await evalJs('JSON.stringify(window.__ovFps ? window.__ovFps.stats() : null)');
  console.log('fps:', fps ?? 'n/a');
} finally {
  ws?.close();
  chrome.kill();
}

const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `\n${failed.length} check(s) failed` : '\nall checks passed');
process.exit(failed.length ? 1 : 0);
