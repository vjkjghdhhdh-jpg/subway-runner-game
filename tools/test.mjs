// Headless check of the built game (v2): story, start, rails and train, chase, crashes, game over, restart.
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const getJson = (url) => JSON.parse(execFileSync('curl', ['-s', '--noproxy', '*', url]).toString());
const PORT = 9347;
const profile = mkdtempSync(join(tmpdir(), 'sg-chrome-'));
const chrome = spawn('/usr/bin/chromium', [
  '--headless=new', '--no-sandbox', '--disable-gpu-sandbox', '--use-gl=angle', '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--window-size=844,390', 'about:blank'
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OUT = '/workspace/agent/build/subway-game/tools';

let target = null;
for (let i = 0; i < 60 && !target; i++) {
  await sleep(250);
  try {
    const list = await getJson(`http://127.0.0.1:${PORT}/json/list`);
    target = list.find((t) => t.type === 'page');
  } catch (e) { /* retry */ }
}
if (!target) { console.log(JSON.stringify({ fatal: 'no browser target' })); chrome.kill(); process.exit(1); }

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0; const pending = new Map(); const consoleErrs = []; const exceptions = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') exceptions.push(JSON.stringify(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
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

await send('Runtime.enable');
await send('Page.enable');
await send('Log.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 1, mobile: true });
await send('Page.navigate', { url: 'file:///workspace/agent/build/subway-game/index.html' });
await sleep(2500);

const report = {};
report.boot = await ev('JSON.stringify({three: typeof THREE, state: __game.state, story: __game.story, voices: __game.voices, rails: __game.rails, sleepers: __game.sleepers, errors: __game.errors})');
// v4: the removed line and its subtitle must be gone; a landscape viewport is not turned
report.lineGone = await ev('JSON.stringify({inPage: document.body.innerHTML.includes("مش بالعرض"), subtitleEl: !!document.getElementById("subtitle"), turned: document.documentElement.classList.contains("rot"), viewport: [window.innerWidth, window.innerHeight]})');

// story: starts on its own, start must be refused while it plays
report.storyShot = await shot('shot-story');
report.startDuringStory = await ev('(__game.start(), __game.state)');
report.storyLines = [];
for (let i = 0; i < 4; i++) {
  await sleep(2600);
  report.storyLines.push(await ev('JSON.stringify({state: __game.state, story: __game.story})'));
}
// the story runs through to the start menu on its own
for (let i = 0; i < 12; i++) {
  const s = await ev('__game.state');
  if (s === 'menu') break;
  await sleep(1000);
}
report.afterStory = await ev('JSON.stringify({state: __game.state, storyDone: __game.story.done, menuVisible: !document.getElementById("menu").classList.contains("hidden"), storyHidden: document.getElementById("story").classList.contains("hidden")})');
report.menuShot = await shot('shot-menu');

// start
await ev("document.getElementById('start-btn').click()");
await sleep(300);
report.afterStart = await ev('JSON.stringify({state: __game.state, audio: __game.audio, menuHidden: document.getElementById("menu").classList.contains("hidden")})');

// movement
report.lane0 = await ev('__game.lane');
await ev('__game.left()'); await ev('__game.pump(0.4)');
report.afterLeft = await ev('JSON.stringify({lane: __game.lane, x: __game.x.toFixed(2)})');
await ev('__game.right()'); await ev('__game.right()'); await ev('__game.pump(0.4)');
report.afterRightRight = await ev('JSON.stringify({lane: __game.lane, x: __game.x.toFixed(2)})');
await ev('__game.left()'); await ev('__game.pump(0.4)');
// jump
await ev('__game.jump()'); await ev('__game.pump(0.15)');
report.midJump = await ev('JSON.stringify({y: __game.y.toFixed(2), onGround: __game.onGround})');
await ev('__game.pump(1.0)');
report.afterJump = await ev('JSON.stringify({y: __game.y.toFixed(2), onGround: __game.onGround, dist: Math.round(__game.dist), speed: __game.speed.toFixed(1)})');
// slide
await ev('__game.slide()'); await ev('__game.pump(0.2)');
report.slide = await ev('JSON.stringify({sliding: __game.sliding.toFixed(2)})');
await ev('__game.pump(0.8)');

// real-time run: procedural spawns, police chase
await sleep(3000);
report.runningState = await ev('JSON.stringify({state: __game.state, dist: Math.round(__game.dist), objects: __game.objects, coins: __game.coins, cop: __game.cop})');
report.runShot = await shot('shot-run');

// train in view: spawn one in another lane ahead and check it is in the run
await ev('__game.spawnTest("train", (__game.lane + 1) % 3, -30)');
await ev('__game.pump(0.5)');
report.trainInRun = await ev('JSON.stringify({trains: __game.trains, state: __game.state})');
report.trainShot = await shot('shot-train');

// barrier crash in front of the player
await ev('__game.spawnTest("barrier", __game.lane, -0.1)');
await ev('__game.pump(0.1)');
report.afterCrash = await ev('JSON.stringify({state: __game.state, last: __game.lastCrash})');
await ev('__game.pump(0.5)');
await sleep(200);
report.dyingShot = await shot('shot-dying');
await ev('__game.pump(3.6)');
report.overState = await ev('JSON.stringify({state: __game.state, overVisible: !document.getElementById("over").classList.contains("hidden"), stats: document.getElementById("over-stats").textContent})');
report.overShot = await shot('shot-over');

// restart with Enter
await ev("window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter'}))");
await sleep(200);
report.afterRestart = await ev('JSON.stringify({state: __game.state, dist: Math.round(__game.dist), lane: __game.lane, overHidden: document.getElementById("over").classList.contains("hidden")})');

// train crash on the current lane
await ev('__game.spawnTest("train", __game.lane, -0.5)');
await ev('__game.pump(0.1)');
report.trainCrash = await ev('JSON.stringify({state: __game.state, last: __game.lastCrash})');
await ev('__game.pump(4.0)');
report.trainOver = await ev('JSON.stringify({state: __game.state})');

// restart by the button, then check the next run
await ev("document.getElementById('again-btn').click()");
await sleep(200);
report.afterAgain = await ev('JSON.stringify({state: __game.state, dist: Math.round(__game.dist)})');
await ev('__game.pump(1.0)');
report.secondRunDist = await ev('Math.round(__game.dist)');

report.errors = await ev('JSON.stringify(__game.errors)');
report.exceptions = exceptions;
report.consoleErrors = consoleErrs;

// skip path: a fresh load, skip during the first line, the story ends after that line
await send('Page.navigate', { url: 'file:///workspace/agent/build/subway-game/index.html' });
await sleep(2000);
await ev("document.getElementById('skip-btn').click()");
const skipStart = Date.now();
let skipped = null;
for (let i = 0; i < 30; i++) {
  await sleep(500);
  const s = await ev('__game.state');
  if (s === 'menu') { skipped = Date.now() - skipStart; break; }
}
report.skip = { endedAfterMs: skipped, state: await ev('__game.state'), line: await ev('__game.story.line') };
report.skipErrors = await ev('JSON.stringify(__game.errors)');
report.consoleErrorsFinal = consoleErrs;
report.exceptionsFinal = exceptions;
console.log(JSON.stringify(report, null, 2));
ws.close();
chrome.kill();
