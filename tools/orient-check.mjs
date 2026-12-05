// Orientation check for the built game (v4).
// Portrait phone viewport: the page must turn to landscape, the swipes must still steer the runner
// (a swipe along the long side of the turned page moves sideways, a swipe across it jumps).
// Usage: node tools/orient-check.mjs
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const getJson = (url) => JSON.parse(execFileSync('curl', ['-s', '--noproxy', '*', url]).toString());
const PORT = 9511;
const profile = mkdtempSync(join(tmpdir(), 'sg-orient-'));
const chrome = spawn('/usr/bin/chromium', [
  '--headless=new', '--no-sandbox', '--disable-gpu-sandbox', '--use-gl=angle', '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--window-size=390,844', 'about:blank'
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OUT = '/workspace/agent/build/subway-game/tools';

let target = null;
for (let i = 0; i < 60 && !target; i++) {
  await sleep(250);
  try { target = (await getJson(`http://127.0.0.1:${PORT}/json/list`)).find((t) => t.type === 'page'); } catch (e) { /* retry */ }
}
if (!target) { console.log(JSON.stringify({ fatal: 'no browser target' })); chrome.kill(); process.exit(1); }

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0; const pending = new Map(); const consoleErrs = []; const exceptions = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') exceptions.push(String(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrs.push(m.params.args.map((a) => a.value || a.description).join(' '));
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') consoleErrs.push(m.params.entry.text);
};
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  return r.result?.result?.value ?? r.result?.exceptionDetails?.text ?? null;
};
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${OUT}/${name}.png`, Buffer.from(r.result.data, 'base64'));
  return name;
};
// a pointer drag on the page, from (x0,y0) to (x1,y1) in screen pixels
const drag = async (x0, y0, x1, y1) => {
  await ev(`window.dispatchEvent(new PointerEvent('pointerdown', {clientX: ${x0}, clientY: ${y0}, bubbles: true}))`);
  await ev(`window.dispatchEvent(new PointerEvent('pointerup', {clientX: ${x1}, clientY: ${y1}, bubbles: true}))`);
  await ev('__game.pump(0.4)');
};

await send('Runtime.enable'); await send('Page.enable'); await send('Log.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
await send('Page.navigate', { url: 'file:///workspace/agent/build/subway-game/index.html' });
await sleep(2500);
const report = {};
report.turned = await ev('JSON.stringify({rot: document.documentElement.classList.contains("rot"), viewport: [innerWidth, innerHeight], bodyStyle: document.body.style.cssText, canvasStyle: document.querySelector("canvas").style.cssText})');
report.canvasBox = await ev('JSON.stringify((function(){var r=document.querySelector("canvas").getBoundingClientRect();return {w:Math.round(r.width), h:Math.round(r.height)};})())');
report.storyShot = await shot('shot-orient-story');
await ev("document.getElementById('skip-btn').click()");
for (let i = 0; i < 30; i++) { await sleep(500); if ((await ev('__game.state')) === 'menu') break; }
await ev("document.getElementById('start-btn').click()");
await sleep(300);
report.state = await ev('__game.state');

// swipe along the long side of the turned page (physical screen down) = one lane to the right
const lane0 = await ev('__game.lane');
await drag(195, 300, 195, 380);
report.downSwipe = { from: lane0, to: await ev('__game.lane') };
// physical screen up = one lane to the left
const lane1 = await ev('__game.lane');
await drag(195, 380, 195, 300);
report.upSwipe = { from: lane1, to: await ev('__game.lane') };
// physical screen right = jump
await drag(120, 300, 200, 300);
await ev('__game.pump(0.15)');
report.rightSwipeJump = await ev('JSON.stringify({y: __game.y.toFixed(2), onGround: __game.onGround})');
report.runShot = await shot('shot-orient-run');

report.errors = await ev('JSON.stringify(__game.errors)');
report.exceptions = exceptions;
report.consoleErrors = consoleErrs;
console.log(JSON.stringify(report, null, 2));
ws.close();
chrome.kill();
