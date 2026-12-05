// Obstacle clearance check for the built game (v3).
// Spawns one obstacle at a time in the player's lane. A barrier must be cleared by a jump,
// a beam must be cleared by a slide. Control trials with no action must crash, which proves the check can fail.
// Usage: node tools/clear-check.mjs <index.html path>
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const HTML = resolve(process.argv[2] || '/workspace/agent/build/subway-game/index.html');
const getJson = (url) => JSON.parse(execFileSync('curl', ['-s', '--noproxy', '*', url]).toString());
const PORT = 9423;
const profile = mkdtempSync(join(tmpdir(), 'sg-clear-'));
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

// One trial, run inside the page. Returns the state after the obstacle has passed.
const TRIAL = `(async function(kind, action){
  var wait = function(ms){ return new Promise(function(r){ setTimeout(r, ms); }); };
  for (var d = 0; d < 200 && __game.state === 'dying'; d++) await wait(50);
  if (__game.state === 'over') {
    document.getElementById('again-btn').click();
    for (var k = 0; k < 100 && __game.state !== 'playing'; k++) await wait(50);
  }
  if (__game.state !== 'playing') return { skipped: __game.state };
  var lane = __game.lane;
  __game.spawnTest(kind, lane, -14);
  var t0 = Date.now(), acted = false;
  while (Date.now() - t0 < 8000 && __game.state === 'playing') {
    var n = __game.nearest;
    if (n && n.kind === kind && n.z > -3.0) {
      if (action === 'jump') __game.jump();
      if (action === 'slide') __game.slide();
      acted = true; break;
    }
    await wait(4);
  }
  await wait(1600);
  return { kind: kind, action: action, acted: acted, state: __game.state, crash: __game.lastCrash, lane: lane };
})`;

await send('Runtime.enable'); await send('Page.enable'); await send('Log.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 1, mobile: true });
await send('Page.navigate', { url: `file://${HTML}` });
await sleep(2000);
await ev("document.getElementById('skip-btn').click()");
for (let i = 0; i < 30; i++) { await sleep(500); if ((await ev('__game.state')) === 'menu') break; }
await ev("document.getElementById('start-btn').click()");
await sleep(300);

const plan = [
  ['barrier', 'jump'], ['beam', 'slide'], ['barrier', 'jump'], ['beam', 'slide'],
  ['barrier', 'none'], ['beam', 'none'],
];
const trials = [];
for (const [kind, action] of plan) {
  const res = await ev(`${TRIAL}(${JSON.stringify(kind)}, ${JSON.stringify(action)})`);
  trials.push(typeof res === 'string' ? res : JSON.stringify(res));
  // reset to a fresh run before the next trial
  for (let i = 0; i < 40; i++) { await sleep(150); if ((await ev('__game.state')) !== 'dying') break; }
}
const errors = await ev('JSON.stringify(__game.errors)');

console.log(JSON.stringify({
  trials: trials.map((t) => JSON.parse(t)),
  errors,
  exceptions,
  consoleErrors: consoleErrs,
}, null, 2));
ws.close();
chrome.kill();
