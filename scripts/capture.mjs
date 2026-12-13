// Real-time headless capture: navigate, wait, optionally evaluate an expression
// mid-run (e.g. select an agent), screenshot, read __ovFps.stats().
// Usage: node scripts/capture.mjs <url> <out.png> [waitMs] [midExpr]
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const [url, out, waitMsArg, midExpr] = process.argv.slice(2);
const waitMs = Number(waitMsArg ?? 12000);
const capW = Number(process.env.CAP_W ?? 1920);
const capH = Number(process.env.CAP_H ?? 1080);
const port = 9222 + Math.floor(Math.random() * 500);

const chrome = spawn(CHROME, [
  '--headless=new',
  '--disable-gpu',
  '--hide-scrollbars',
  `--window-size=${capW},${capH}`,
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${process.env.TEMP}/ov-cap-${port}`,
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
  await send('Emulation.setDeviceMetricsOverride', { width: capW, height: capH, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  if (midExpr) {
    await sleep(Math.floor(waitMs * 0.6));
    const r = await send('Runtime.evaluate', { expression: midExpr, returnByValue: true });
    console.log('mid:', JSON.stringify(r.result?.value ?? r));
    await sleep(Math.ceil(waitMs * 0.4));
  } else {
    await sleep(waitMs);
  }

  if (process.env.CAP_TAIL) {
    const t = await send('Runtime.evaluate', { expression: process.env.CAP_TAIL, returnByValue: true });
    console.log('tail:', JSON.stringify(t.result?.value ?? t));
  }

  let clip = process.env.CAP_CLIP ? { scale: 1, ...JSON.parse(process.env.CAP_CLIP) } : null;
  if (process.env.CAP_CLIP_EXPR) {
    const c = await send('Runtime.evaluate', { expression: process.env.CAP_CLIP_EXPR, returnByValue: true });
    if (c.result?.value) clip = { scale: 1, ...c.result.value };
    console.log('clip:', JSON.stringify(clip));
  }
  const shot = await send('Page.captureScreenshot', clip ? { format: 'png', clip } : { format: 'png' });
  writeFileSync(out, Buffer.from(shot.data, 'base64'));

  const fps = await send('Runtime.evaluate', { expression: 'JSON.stringify(window.__ovFps ? window.__ovFps.stats() : null)', returnByValue: true });
  console.log('fps:', fps.result?.value ?? 'n/a');
  console.log('wrote', out);
} finally {
  ws?.close();
  chrome.kill();
}
