// Headless pose and obstacle check for the built game (v3).
// Usage: node tools/pose-check.mjs <index.html path> <screenshot dir>
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const HTML = resolve(process.argv[2] || '/workspace/agent/build/subway-game/index.html');
const OUT = resolve(process.argv[3] || '/tmp/sg-pose');
mkdirSync(OUT, { recursive: true });
const getJson = (url) => JSON.parse(execFileSync('curl', ['-s', '--noproxy', '*', url]).toString());
const PORT = 9411;
const profile = mkdtempSync(join(tmpdir(), 'sg-pose-'));
const chrome = spawn('/usr/bin/chromium', [
  '--headless=new', '--no-sandbox', '--disable-gpu-sandbox', '--use-gl=angle', '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--window-size=844,390', 'about:blank'
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
const state = () => ev('JSON.stringify({state: __game.state, y: +__game.y.toFixed(2), sliding: +__game.sliding.toFixed(2), onGround: __game.onGround, scaleY: +__game.spriteScale.toFixed(2), lane: __game.lane, dist: Math.round(__game.dist)})');

await send('Runtime.enable'); await send('Page.enable'); await send('Log.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 1, mobile: true });
await send('Page.navigate', { url: `file://${HTML}` });
await sleep(2000);
await ev("document.getElementById('skip-btn').click()");
for (let i = 0; i < 30; i++) { await sleep(500); if ((await ev('__game.state')) === 'menu') break; }
await ev("document.getElementById('start-btn').click()");
await sleep(300);
const report = {};

// stand still: pose before anything
report.stand = await state();
report.standShot = await shot('stand');

// jump: sample the rise and the sprite over real time
await ev('__game.jump()');
const jumpSamples = [];
for (let i = 0; i < 12; i++) { await sleep(60); jumpSamples.push(await state()); }
report.jumpSamples = jumpSamples;
report.jumpPeakShot = await shot('jump-peak');

// wait for landing, then slide
for (let i = 0; i < 30; i++) { await sleep(100); if (JSON.parse(await state()).onGround) break; }
await ev('__game.slide()');
const slideSamples = [];
for (let i = 0; i < 6; i++) { await sleep(60); slideSamples.push(await state()); }
report.slideSamples = slideSamples;
report.slideShot = await shot('slide');

// slide and jump together: a jump during the slide must stand the character up
await sleep(900);
report.afterSlide = await state();
report.errors = await ev('JSON.stringify(__game.errors)');
report.exceptions = exceptions;
report.consoleErrors = consoleErrs;
console.log(JSON.stringify(report, null, 2));
ws.close();
chrome.kill();
