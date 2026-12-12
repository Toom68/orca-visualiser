// Headless capture for the embed build: navigate, collect console errors,
// pageerrors and failed requests, wait, optionally evaluate mid-run, then
// screenshot. Reports a diagnostics blob at the end.
// Usage: node scripts/capture-embed.mjs <url> <out.png> [waitMs] [midExpr]
// Env: CAP_W / CAP_H (default 1920x1080), CAP_CLIP (JSON clip rect).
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

const consoleErrors = [];
const failedRequests = [];
const pageErrors = [];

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
      return;
    }
    if (msg.method === 'Runtime.consoleAPICalled' && (msg.params.type === 'error' || msg.params.type === 'warning')) {
      consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      pageErrors.push(msg.params.exceptionDetails.text + ' ' + (msg.params.exceptionDetails.exception?.description ?? ''));
    }
    if (msg.method === 'Network.loadingFailed') {
      failedRequests.push(`${msg.params.errorText} ${msg.params.blockedReason ?? ''}`);
    }
    if (msg.method === 'Network.responseReceived' && msg.params.response.status >= 400) {
      failedRequests.push(`${msg.params.response.status} ${msg.params.response.url}`);
    }
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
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

  const clip = process.env.CAP_CLIP ? JSON.parse(process.env.CAP_CLIP) : null;
  const shot = await send('Page.captureScreenshot', clip ? { format: 'png', clip } : { format: 'png' });
  writeFileSync(out, Buffer.from(shot.data, 'base64'));

  const diag = await send('Runtime.evaluate', {
    expression: `JSON.stringify({
      embed: typeof window.OrcaVisualiserEmbed !== 'undefined' ? window.OrcaVisualiserEmbed.mounts : null,
      fps: window.OrcaVisualiserEmbed ? window.OrcaVisualiserEmbed.fps() : (window.__ovFps ? window.__ovFps.stats() : null),
      fonts: document.fonts ? [...document.fonts].map(f => f.family + ':' + f.status) : null,
    })`,
    returnByValue: true,
  });
  console.log('diag:', diag.result?.value ?? 'n/a');
  console.log('console errors:', JSON.stringify(consoleErrors));
  console.log('page errors:', JSON.stringify(pageErrors));
  console.log('failed requests:', JSON.stringify(failedRequests));
  console.log('wrote', out);
} finally {
  ws?.close();
  chrome.kill();
}
