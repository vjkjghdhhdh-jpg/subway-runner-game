(function () {
  'use strict';

  var LANES = [-2, 0, 2];
  var GRAV = 22, JUMP_V = 8.5, STAND_H = 1.7, SLIDE_H = 0.9, SLIDE_T = 0.85;
  var CROUCH_SCALE = 0.5;
  var Z_SPAWN = -110;
  var SLEEPER_STEP = 1.1, SLEEPER_COUNT = 36;
  var POLE_STEP = 12, POLE_COUNT = 12;
  // easier play: trains approach a little slower, the police runs farther back
  var TRAIN_SLOW = 0.85, COP_GAP = 2.8, COP_WOBBLE = 0.25;
  var HOUSE_WIN = 3.0;     // how close the door has to pass for the runner to get in
  var SAFE_TIME = 3.2;     // seconds of the safe scene before the result screen
  var STORY_LINES = [
    'روود كان بيبيع آيس كريم في حتة هادية، لحد ما الشرطة ظهرت وراه فجأة.',
    'الشرطي جري وراه على السكة الحديد، والقطر جاي من بعيد.',
    'اجري يا روود، وبص قدامك كويس... ويلا بينا!'
  ];

  var renderer = null, scene = null, camera = null;
  var player = { laneIdx: 1, x: 0, y: 0, vy: 0, onGround: true, sliding: 0, phase: 0, stepAcc: 0, group: null, sprite: null, shadow: null, spriteMat: null };
  var cop = { group: null, x: 0, phase: 0, legL: null, legR: null, armL: null, armR: null, lightA: null, lightB: null };
  // coins: the total is kept across runs and game overs (saved on the device); runCoins is this run only
  var S = { state: 'story', t: 0, dist: 0, coins: 0, runCoins: 0, speed: 10, nextSpawn: 28, nextPant: 4, nextPolice: 3, dieT: 0, best: 0, hudDist: '', hudCoins: '', copGap: COP_GAP, hitKind: '', catchDone: false,
    strikes: 0, stumbleT: 0, shoutAt: -1, lastShoutT: -100, nextHouse: 40, houseSide: -1 };
  var objs = [], coinsArr = [], stripes = [], sleepers = [], poles = [], rails = [], houses = [];
  var coinMat = null, rodOk = false;
  var ctx = null, master = null, sfxBus = null, voiceBus = null, noiseBuf = null;
  var buffers = {}, failedVoices = [], curVoice = null;
  var matCache = {};
  var pd = null;
  var lastFrame = 0;
  var errs = [];
  var story = { line: -1, skip: false, timers: [], done: false, started: false, waitTap: false, tries: 0 };

  function rnd(a, b) { return a + Math.random() * (b - a); }
  function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
  function mat(c) {
    if (!matCache[c]) matCache[c] = new THREE.MeshLambertMaterial({ color: c });
    return matCache[c];
  }
  function addBox(parent, w, h, d, c, x, y, z) {
    var m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(c));
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  }

  /* ---------- audio ---------- */

  function b64ToBuf(dataUri) {
    var bin = atob(dataUri.split(',')[1]);
    var u = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u.buffer;
  }

  function loadVoices() {
    Object.keys(VOICES).forEach(function (k) {
      try {
        var p = ctx.decodeAudioData(b64ToBuf(VOICES[k]), function (buf) { buffers[k] = buf; }, function () { failedVoices.push(k); });
        if (p && p.catch) p.catch(function () { failedVoices.push(k); });
      } catch (e) { failedVoices.push(k); }
    });
  }

  function initAudio() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { errs.push('no audio'); return; }
    ctx = new AC();
    master = ctx.createGain(); master.gain.value = 0.9; master.connect(ctx.destination);
    sfxBus = ctx.createGain(); sfxBus.gain.value = 0.6; sfxBus.connect(master);
    voiceBus = ctx.createGain(); voiceBus.gain.value = 1.0; voiceBus.connect(master);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    var d = noiseBuf.getChannelData(0);
    for (var i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    loadVoices();
  }

  var played = {};
  function playVoice(name, vol) {
    if (!ctx || !buffers[name]) return false;
    played[name] = (played[name] || 0) + 1;
    try {
      if (curVoice) { try { curVoice.stop(); } catch (e) {} }
      var src = ctx.createBufferSource();
      src.buffer = buffers[name];
      var g = ctx.createGain();
      g.gain.value = vol == null ? 1 : vol;
      src.connect(g); g.connect(voiceBus);
      src.start();
      curVoice = src;
      return true;
    } catch (e) { return false; }
  }

  function tone(f0, f1, dur, type, vol, delay) {
    if (!ctx) return;
    var t = ctx.currentTime + (delay || 0);
    var o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type || 'sine';
    o.frequency.setValueAtTime(f0, t);
    if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol || 0.2, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(sfxBus);
    o.start(t); o.stop(t + dur + 0.05);
  }

  function noise(dur, f, q, vol, f2, delay) {
    if (!ctx) return;
    var t = ctx.currentTime + (delay || 0);
    var src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    var bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(f, t);
    if (f2) bp.frequency.exponentialRampToValueAtTime(f2, t + dur);
    bp.Q.value = q || 1;
    var g = ctx.createGain();
    g.gain.setValueAtTime(vol || 0.3, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(bp); bp.connect(g); g.connect(sfxBus);
    src.start(t); src.stop(t + dur + 0.05);
  }

  function sfxFootstep() { noise(0.07, 350, 1.2, 0.14); tone(110, 60, 0.07, 'sine', 0.14); }
  function sfxJump() { noise(0.35, 400, 1, 0.22, 1800); tone(300, 620, 0.2, 'triangle', 0.1); }
  function sfxLand() { tone(130, 55, 0.12, 'sine', 0.25); noise(0.06, 220, 1, 0.18); }
  function sfxCoin() { tone(880, 880, 0.08, 'square', 0.09); tone(1320, 1320, 0.14, 'square', 0.09, 0.07); }
  function sfxSwoosh() { noise(0.18, 800, 1, 0.2, 2400); }
  function sfxSlide() { noise(0.45, 1400, 2, 0.2, 300); }
  function sfxHorn() { tone(311, 311, 1.1, 'sawtooth', 0.08); tone(370, 370, 1.1, 'sawtooth', 0.06); noise(0.9, 900, 3, 0.05); }
  function sfxCrash() { noise(0.6, 1200, 0.7, 0.5, 80); tone(200, 40, 0.6, 'sawtooth', 0.25); }
  function sfxSting() {
    tone(523, 523, 0.25, 'triangle', 0.18);
    tone(392, 392, 0.25, 'triangle', 0.18, 0.25);
    tone(330, 330, 0.25, 'triangle', 0.18, 0.5);
    tone(262, 130, 0.9, 'triangle', 0.2, 0.75);
  }
  function sfxSiren() { tone(700, 1000, 0.6, 'sine', 0.05); tone(1000, 650, 0.6, 'sine', 0.05, 0.6); }

  /* ---------- drawn characters: Rod and the police, drawn on canvas (no image files) ---------- */

  // Each pose is drawn once at start-up into a small canvas; the game then only swaps which
  // picture the billboard shows. The running frame follows the game speed, so it changes smoothly.
  var FW = 200, FH = 400, FOOT_Y = 392;
  var rodFrames = null, copFrames = null, figGeo = null;

  function seg(c, x, y, len, ang, w, col) {
    var x2 = x + Math.sin(ang) * len, y2 = y + Math.cos(ang) * len;
    c.strokeStyle = col; c.lineWidth = w; c.lineCap = 'round';
    c.beginPath(); c.moveTo(x, y); c.lineTo(x2, y2); c.stroke();
    return { x: x2, y: y2 };
  }
  function blob(c, x, y, rx, ry, col) {
    c.fillStyle = col; c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); c.fill();
  }
  function fillPath(c, pts, col) {
    c.fillStyle = col; c.beginPath(); c.moveTo(pts[0][0], pts[0][1]);
    for (var i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]);
    c.closePath(); c.fill();
  }

  var LOOK_ROD = { shirt: '#f4f4f2', sleeve: '#f4f4f2', sleeveW: 16, forearmW: 14, skin: '#f1dfb8', head: '#f3e8cc', headRx: 40, headRy: 50, pants: '#3a3f55', shoe: '#1a1a1a', cop: false };
  var LOOK_COP = { shirt: '#1d3557', sleeve: '#1d3557', sleeveW: 20, forearmW: 18, skin: '#c58a5c', head: '#c58a5c', headRx: 34, headRy: 42, pants: '#15264a', shoe: '#111111', cop: true };

  // P holds the joint angles in radians, measured from straight down (positive swings to the right
  // of the picture). Feet sit at the bottom of the canvas.
  function drawFig(c, P, K, face) {
    c.save();
    c.translate(FW / 2, FOOT_Y);
    c.rotate(P.tilt || 0);
    c.translate(0, P.bob || 0);
    // legs, far leg first
    [[12, P.rl, P.rs], [-12, P.ll, P.ls]].forEach(function (L) {
      var k = seg(c, L[0], -142, 62, L[1], 22, K.pants);
      var f = seg(c, k.x, k.y, 58, L[2], 19, K.pants);
      blob(c, f.x + 5, f.y + 3, 14, 7, K.shoe);
    });
    // torso
    c.beginPath(); c.moveTo(-40, -216); c.quadraticCurveTo(0, -230, 40, -216); c.lineTo(38, -146); c.lineTo(-38, -146); c.closePath();
    c.fillStyle = K.shirt; c.fill();
    if (K.cop) {
      fillPath(c, [[-40, -156], [40, -156], [40, -146], [-40, -146]], '#111111');
      fillPath(c, [[-6, -156], [6, -156], [6, -146], [-6, -146]], '#e9c46a');
      blob(c, -18, -198, 5, 5, '#e9c46a');
      fillPath(c, [[38, -152], [50, -152], [50, -134], [38, -134]], '#0b0b0b');
    } else {
      c.beginPath(); c.moveTo(-30, -196); c.lineTo(30, -196); c.lineTo(38, -84); c.quadraticCurveTo(0, -74, -38, -84); c.closePath();
      c.fillStyle = '#2e4a8a'; c.fill();
      blob(c, -14, -160, 5, 4, '#7a4e36'); blob(c, 16, -124, 4, 4, '#7a4e36'); blob(c, 10, -98, 5, 4, '#6a3f2c');
      fillPath(c, [[0, -214], [-14, -222], [-14, -206]], '#d92b2b');
      fillPath(c, [[0, -214], [14, -222], [14, -206]], '#d92b2b');
      blob(c, 0, -214, 4, 4, '#a01c1c');
    }
    // arms: right then left, each upper arm and forearm with a hand
    [[40, P.ru, P.rf], [-40, P.lu, P.lf]].forEach(function (A) {
      var e = seg(c, A[0], -212, 40, A[1], K.sleeveW, K.sleeve);
      var h = seg(c, e.x, e.y, 36, A[2], K.forearmW, K.sleeve);
      blob(c, h.x, h.y + 2, 8, 8, K.skin);
    });
    // head
    blob(c, 0, -274, K.headRx, K.headRy, K.head);
    if (K.cop) drawCopFace(c, face); else drawRodFace(c, face);
    c.restore();
  }

  function drawRodFace(c, f) {
    var er = f.wide ? 10 : 9, ery = f.wide ? 12 : 11;
    blob(c, -16, -286, er, ery, '#ffffff'); blob(c, 16, -286, er, ery, '#ffffff');
    blob(c, -15, -283, 4, 4, '#222222'); blob(c, 17, -283, 4, 4, '#222222');
    // worried brows: the inner ends are raised
    c.strokeStyle = '#3a2a1a'; c.lineWidth = 4; c.lineCap = 'round';
    c.beginPath(); c.moveTo(-27, -300); c.lineTo(-9, -309); c.moveTo(27, -300); c.lineTo(9, -309); c.stroke();
    blob(c, 0, -262, 10, 10, '#2f6fd6'); blob(c, -3, -266, 3, 3, '#8fb8ff');
    var mx = f.wide ? 20 : 16, my = f.wide ? 26 : 17;
    blob(c, 0, -240, mx, my, '#4a1010');
    blob(c, 0, -230, mx * 0.6, my * 0.4, '#e8606a');
    // chef hat
    fillPath(c, [[-30, -338], [30, -338], [30, -322], [-30, -322]], '#e8e8e8');
    blob(c, 0, -352, 28, 22, '#ffffff');
  }

  function drawCopFace(c, f) {
    blob(c, -13, -282, 6, 5, '#ffffff'); blob(c, 13, -282, 6, 5, '#ffffff');
    blob(c, -13, -282, 3, 3, '#111111'); blob(c, 13, -282, 3, 3, '#111111');
    // angry brows: the inner ends are pushed down
    c.strokeStyle = '#1a1a1a'; c.lineWidth = 5; c.lineCap = 'round';
    c.beginPath(); c.moveTo(-23, -292); c.lineTo(-6, -287); c.moveTo(23, -292); c.lineTo(6, -287); c.stroke();
    blob(c, 0, -268, 5, 4, '#a86a44');
    blob(c, 0, -256, 14, 5, '#2a1a10');
    if (f.mouth === 'open' || f.mouth === 'wide') {
      blob(c, 0, -242, f.mouth === 'wide' ? 13 : 11, f.mouth === 'wide' ? 17 : 13, '#3a0c0c');
    } else {
      c.strokeStyle = '#2a1a10'; c.lineWidth = 4;
      c.beginPath(); c.moveTo(-8, -244); c.lineTo(8, -244); c.stroke();
    }
    // cap with badge
    blob(c, 0, -310, 40, 24, '#1b2f52');
    fillPath(c, [[-40, -318], [40, -318], [40, -312], [-40, -312]], '#111111');
    fillPath(c, [[-46, -302], [46, -302], [46, -293], [-46, -293]], '#14233f');
    blob(c, 0, -322, 6, 6, '#e9c46a');
  }

  // running pose for a given point in the stride; the two legs and arms swing in opposite phase
  function runPose(p, cop) {
    var s = Math.sin(p), ll = 0.6 * s, rl = -0.6 * s;
    var P = { ll: ll, ls: ll - Math.max(0, -s), rl: rl, rs: rl - Math.max(0, s), bob: -4 * Math.abs(s) };
    if (cop) { P.lu = -0.7 * s; P.lf = P.lu + 1.3; P.ru = 0.7 * s; P.rf = P.ru + 1.3; }
    else { P.lu = -0.55 * s; P.lf = P.lu + 0.8; P.ru = 0.55 * s; P.rf = P.ru + 0.8; }
    return P;
  }

  function figTex(P, K, face) {
    var cv = document.createElement('canvas');
    cv.width = FW; cv.height = FH;
    drawFig(cv.getContext('2d'), P, K, face);
    return new THREE.CanvasTexture(cv);
  }

  function buildRodFrames() {
    var out = { run: [] }, k;
    for (k = 0; k < 6; k++) out.run.push(figTex(runPose(k * Math.PI / 3, false), LOOK_ROD, { wide: false }));
    out.jump = figTex({ ll: 0.9, ls: -0.4, rl: 0.5, rs: -0.2, lu: -2.4, lf: -2.8, ru: 2.4, rf: 2.8 }, LOOK_ROD, { wide: true });
    out.slide = figTex({ tilt: -0.35, ll: 1.1, ls: 1.25, rl: 0.9, rs: 1.0, lu: -1.2, lf: -1.6, ru: 2.3, rf: 2.6 }, LOOK_ROD, { wide: false });
    out.caught = figTex({ ll: 0.4, ls: 0.2, rl: -0.4, rs: -0.2, lu: -2.5, lf: -2.9, ru: 2.5, rf: 2.9 }, LOOK_ROD, { wide: true });
    return out;
  }

  function buildCopFrames() {
    var out = { run: [] }, k;
    for (k = 0; k < 6; k++) out.run.push(figTex(runPose(k * Math.PI / 3, true), LOOK_COP, { mouth: 'shut' }));
    var legs = { ll: 0.3, ls: 0.1, rl: -0.25, rs: -0.2 };
    out.reachR = figTex(Object.assign({ tilt: 0.1, bob: -2, lu: -0.5, lf: 0.9, ru: 1.5, rf: 1.5 }, legs), LOOK_COP, { mouth: 'open' });
    out.reachL = figTex(Object.assign({ tilt: -0.1, bob: -2, lu: -1.5, lf: -1.5, ru: 0.5, rf: -0.9 }, legs), LOOK_COP, { mouth: 'open' });
    out.shout = figTex({ ll: 0.35, ls: 0.15, rl: -0.35, rs: -0.15, lu: -2.6, lf: -2.9, ru: 2.6, rf: 2.9 }, LOOK_COP, { mouth: 'wide' });
    out.stop = figTex({ ll: 0.05, ls: 0.02, rl: -0.05, rs: -0.02, lu: -0.15, lf: 0.1, ru: 2.7, rf: 3.1 }, LOOK_COP, { mouth: 'shut' });
    return out;
  }

  /* ---------- scene ---------- */

  // The game fills the whole screen in its real shape. On a tall (portrait) screen the view
  // is widened vertically so the three lanes still fit side to side.
  function viewSize() {
    var w = window.innerWidth, h = window.innerHeight;
    return { w: w, h: h, rot: false };
  }

  function camFov(vs) {
    var a = vs.w / vs.h;
    var t = Math.tan(30 * Math.PI / 180);
    if (a < 1) t = Math.max(t, 0.5 / a);
    return 2 * Math.atan(t) * 180 / Math.PI;
  }

  function setupScene() {
    var vs = viewSize();
    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(vs.w, vs.h);
    document.body.insertBefore(renderer.domElement, document.body.firstChild);

    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x1a1f33);
    scene.fog = new THREE.Fog(0x1a1f33, 30, 150);

    camera = new THREE.PerspectiveCamera(camFov(vs), vs.w / vs.h, 0.1, 300);
    camera.position.set(0, 4.2, 8.2);

    scene.add(new THREE.AmbientLight(0xffffff, 0.75));
    var sun = new THREE.DirectionalLight(0xffffff, 0.7);
    sun.position.set(3, 8, 4);
    scene.add(sun);

    // railway bed: gravel ground, ballast strip, two rails per track
    var ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 400), new THREE.MeshLambertMaterial({ color: 0x3b3229 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(0, 0, -100);
    scene.add(ground);
    addBox(scene, 7.4, 0.04, 400, 0x4a4238, 0, 0.02, -100);
    LANES.forEach(function (lx) {
      rails.push(addBox(scene, 0.12, 0.14, 400, 0xc9d1dc, lx - 0.34, 0.07, -100));
      rails.push(addBox(scene, 0.12, 0.14, 400, 0xc9d1dc, lx + 0.34, 0.07, -100));
    });

    for (var i = 0; i < SLEEPER_COUNT; i++) {
      sleepers.push(addBox(scene, 7.6, 0.08, 0.34, 0x6b4a2b, 0, 0.05, 12 - i * SLEEPER_STEP));
    }

    // telegraph poles on both sides
    for (var j = 0; j < POLE_COUNT; j++) {
      var pz = 12 - j * POLE_STEP;
      [-6.2, 6.2].forEach(function (px) {
        var g = new THREE.Group();
        addBox(g, 0.28, 5, 0.28, 0x3a2a1c, 0, 2.5, 0);
        addBox(g, 2.2, 0.2, 0.2, 0x3a2a1c, 0, 4.6, 0);
        g.position.set(px, 0, pz);
        scene.add(g);
        poles.push(g);
      });
    }

    // player: Rod billboard, feet at the origin
    player.group = new THREE.Group();
    scene.add(player.group);
    figGeo = new THREE.PlaneGeometry(1.0, 2.0);
    figGeo.translate(0, 1.0, 0);
    rodFrames = buildRodFrames();
    rodOk = true;
    var rodMat = new THREE.MeshBasicMaterial({ map: rodFrames.run[0], transparent: true, alphaTest: 0.3, side: THREE.DoubleSide });
    player.spriteMat = rodMat;
    player.sprite = new THREE.Mesh(figGeo, rodMat);
    player.group.add(player.sprite);

    var shGeo = new THREE.CircleGeometry(0.5, 20);
    shGeo.rotateX(-Math.PI / 2);
    player.shadow = new THREE.Mesh(shGeo, new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.3, depthWrite: false }));
    scene.add(player.shadow);

    // police officer: its own drawn chase cycle, with the flashing lights above the cap
    cop.group = new THREE.Group();
    scene.add(cop.group);
    copFrames = buildCopFrames();
    cop.frames = copFrames;
    cop.sprite = new THREE.Mesh(figGeo, new THREE.MeshBasicMaterial({ map: copFrames.run[0], transparent: true, alphaTest: 0.3, side: THREE.DoubleSide }));
    cop.group.add(cop.sprite);
    cop.lightA = addBox(cop.group, 0.16, 0.1, 0.14, 0xff2222, -0.12, 1.8, 0.1);
    cop.lightB = addBox(cop.group, 0.16, 0.1, 0.14, 0x2266ff, 0.12, 1.8, 0.1);
    cop.group.position.set(-1.1, 0, S.copGap);

    coinMat = new THREE.MeshLambertMaterial({ color: 0xffd23f, emissive: 0x553300 });
    camera.lookAt(0, 1.4, -6);
  }

  /* ---------- world objects ---------- */

  function addObs(kind, laneIdx, z) {
    var g = new THREE.Group();
    var lx = LANES[laneIdx];
    var hx, hz, y0, y1, wheels = null;
    if (kind === 'train') {
      // locomotive-style train, nose toward the player
      addBox(g, 1.7, 2.5, 8.2, 0xc0392b, 0, 1.45, -0.9);
      addBox(g, 1.72, 0.3, 8.3, 0xffd23f, 0, 1.6, -0.9);
      addBox(g, 1.6, 2.1, 1.8, 0x1f2a44, 0, 1.2, 4.1);
      addBox(g, 1.75, 0.15, 8.4, 0x2b2b2b, 0, 2.8, -0.9);
      addBox(g, 0.02, 0.8, 6, 0xbfe9ff, -0.86, 2.1, -0.9);
      addBox(g, 0.02, 0.8, 6, 0xbfe9ff, 0.86, 2.1, -0.9);
      addBox(g, 1.3, 0.8, 0.05, 0xbfe9ff, 0, 2.0, 5.02);
      addBox(g, 0.4, 0.3, 0.06, 0xfff27a, -0.45, 1.3, 5.06);
      addBox(g, 0.4, 0.3, 0.06, 0xfff27a, 0.45, 1.3, 5.06);
      addBox(g, 1.5, 0.4, 0.08, 0xff3030, 0, 1.0, -5.05);
      wheels = [];
      var wgeo = new THREE.CylinderGeometry(0.35, 0.35, 0.12, 12);
      wgeo.rotateZ(Math.PI / 2);
      [-3.4, -1.0, 1.4, 3.4].forEach(function (wz) {
        [-0.9, 0.9].forEach(function (wx) {
          var w = new THREE.Mesh(wgeo, mat(0x222222));
          w.position.set(wx, 0.35, wz);
          g.add(w);
          wheels.push(w);
        });
      });
      hx = 0.85; hz = 5; y0 = 0; y1 = 3.0;
    } else if (kind === 'barrier') {
      addBox(g, 1.4, 0.9, 0.5, 0xff7a1a, 0, 0.45, 0);
      addBox(g, 1.42, 0.14, 0.52, 0xffffff, 0, 0.6, 0);
      hx = 0.7; hz = 0.25; y0 = 0; y1 = 0.9;
    } else {
      // signal gantry over the tracks
      addBox(g, 1.9, 1.1, 0.5, 0x3c4452, 0, 2.05, 0);
      addBox(g, 1.92, 0.2, 0.52, 0xffd23f, 0, 1.62, 0);
      addBox(g, 0.14, 1.5, 0.14, 0x3c4452, -0.95, 0.75, 0);
      addBox(g, 0.14, 1.5, 0.14, 0x3c4452, 0.95, 0.75, 0);
      kind = 'beam';
      hx = 0.95; hz = 0.25; y0 = 1.5; y1 = 2.6;
    }
    g.position.set(lx, 0, z);
    scene.add(g);
    var o = { kind: kind, lane: laneIdx, lx: lx, z: z, hx: hx, hz: hz, y0: y0, y1: y1, mesh: g, wheels: wheels };
    objs.push(o);
    return o;
  }

  function addCoin(laneIdx, z) {
    var g = new THREE.Group();
    var c = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.06, 18), coinMat);
    c.rotation.x = Math.PI / 2;
    g.add(c);
    var lx = LANES[laneIdx];
    g.position.set(lx, 1.0, z);
    scene.add(g);
    var o = { lx: lx, z: z, mesh: g };
    coinsArr.push(o);
    return o;
  }

  // a house beside the track: its door faces the outer lane on its side (side -1 = left, 1 = right)
  function addHouse(side, z) {
    var g = new THREE.Group();
    var doorX = side * 3.25;   // the door faces the outer lane on this side
    addBox(g, 2.4, 4.2, 9, 0xd9a066, side * 4.45, 2.1, 0);
    addBox(g, 2.8, 0.4, 9.4, 0x8b2e1f, side * 4.45, 4.35, 0);
    addBox(g, 0.1, 2.5, 2.0, 0x5a3418, doorX, 1.25, 0);
    addBox(g, 0.1, 0.5, 2.4, 0xffd23f, doorX, 2.9, 0);
    addBox(g, 0.1, 0.8, 0.9, 0xffe9a8, side * 3.22, 2.9, 3.0);
    addBox(g, 0.1, 0.8, 0.9, 0xffe9a8, side * 3.22, 2.9, -3.0);
    g.position.set(0, 0, z);
    scene.add(g);
    var h = { side: side, z: z, mesh: g, used: false };
    houses.push(h);
    return h;
  }

  function spawnChunk() {
    var r = Math.random();
    var type;
    if (S.t > 10 && r < 0.25) type = 'train';
    else if (r < 0.5) type = 'barrier';
    else if (r < 0.72) type = 'beam';
    else if (r < 0.9) type = 'mix';
    else type = 'coins';

    var lanes = [0, 1, 2];
    var blocked = [];
    var zc = Z_SPAWN;
    var A, B;
    if (type === 'train') {
      A = pick(lanes);
      addObs('train', A, zc);
      blocked = [A];
      sfxHorn();
    } else if (type === 'barrier') {
      A = pick(lanes);
      addObs('barrier', A, zc);
      blocked = [A];
      if (S.t > 25 && Math.random() < 0.4) {
        B = pick(lanes.filter(function (x) { return x !== A; }));
        addObs('barrier', B, zc);
        blocked.push(B);
      }
    } else if (type === 'beam') {
      A = pick(lanes);
      addObs('beam', A, zc);
      blocked = [A];
    } else if (type === 'mix') {
      A = pick(lanes);
      B = pick(lanes.filter(function (x) { return x !== A; }));
      addObs('barrier', A, zc);
      addObs('beam', B, zc);
      blocked = [A, B];
    }
    var free = lanes.filter(function (x) { return blocked.indexOf(x) < 0; });
    if (type === 'coins') {
      lanes.forEach(function (ln) {
        for (var k = 0; k < 6; k++) addCoin(ln, zc + 10 + k * 1.8);
      });
      return;
    }
    var cl = pick(free);
    for (var i = 0; i < 7; i++) addCoin(cl, zc + 10 + i * 1.8);
  }

  /* ---------- game flow ---------- */

  function score() { return Math.floor(S.dist) + S.runCoins * 10; }

  function saveCoins() {
    try { localStorage.setItem('subway-coins', String(S.coins)); } catch (e) {}
  }

  function resetWorld() {
    objs.forEach(function (o) { scene.remove(o.mesh); });
    coinsArr.forEach(function (c) { scene.remove(c.mesh); });
    houses.forEach(function (h) { scene.remove(h.mesh); });
    objs = [];
    coinsArr = [];
    houses = [];
    player.laneIdx = 1; player.x = 0; player.y = 0; player.vy = 0;
    player.onGround = true; player.sliding = 0; player.phase = 0; player.stepAcc = 0;
    player.sprite.rotation.z = 0;
    player.sprite.scale.y = 1;
    player.sprite.visible = true;
    S.t = 0; S.dist = 0; S.runCoins = 0; S.speed = 10;   // S.coins (the total) is not reset
    S.nextSpawn = 28; S.nextPant = 4; S.nextPolice = 3; S.dieT = 0;
    S.nextHouse = 40; S.houseSide = -1;
    S.copGap = COP_GAP; S.catchDone = false; S.hitKind = '';
    S.strikes = 0; S.stumbleT = 0; S.shoutAt = -1; S.lastShoutT = -100;
    cop.x = 0;
  }

  function startGame() {
    if (S.state !== 'menu' && S.state !== 'over') return;
    initAudio();
    resetWorld();
    document.getElementById('menu').classList.add('hidden');
    document.getElementById('over').classList.add('hidden');
    S.state = 'playing';
  }

  /* ---------- story (narrated, before the first run) ---------- */

  // The intro narration (intro.mp3) plays once at the start; the three story lines are shown in turn
  // while it plays. If the browser blocks sound until a tap, the story waits for the first tap.
  function storyPlay() {
    if (S.state !== 'story' || story.done) return;
    story.waitTap = false;
    if (!buffers.intro && failedVoices.indexOf('intro') < 0 && story.tries < 30) {
      story.tries++;
      story.timers.push(setTimeout(storyPlay, 150));   // still decoding
      return;
    }
    var ok = playVoice('intro', 1);
    var total = ((ok && buffers.intro) ? buffers.intro.duration : 9) * 1000 + 400;
    var per = total / STORY_LINES.length;
    STORY_LINES.forEach(function (line, i) {
      story.timers.push(setTimeout(function () {
        if (S.state !== 'story') return;
        story.line = i;
        document.getElementById('story-text').textContent = line;
      }, i * per));
    });
    story.timers.push(setTimeout(storyEnd, total));
  }

  function storyStart() {
    if (story.started) return;
    story.started = true;
    initAudio();
    if (ctx && ctx.state !== 'running') {
      story.waitTap = true;
      document.getElementById('story-text').textContent = 'اضغط على الشاشة عشان القصة تبدأ';
      return;
    }
    storyPlay();
  }

  // first tap (or Enter) after a blocked autoplay: resume the sound, then play the intro
  function tapToStory() {
    if (!story.waitTap) return;
    story.waitTap = false;
    initAudio();
    // do not wait for the resume promise: the story must go on even if the browser keeps the sound off
    if (ctx && ctx.resume) { try { var p = ctx.resume(); if (p && p.catch) p.catch(function () {}); } catch (e) {} }
    storyPlay();
  }

  function storyEnd() {
    if (story.done) return;
    story.done = true;
    story.timers.forEach(function (t) { clearTimeout(t); });
    story.timers = [];
    S.state = 'menu';
    document.getElementById('story').classList.add('hidden');
    document.getElementById('menu').classList.remove('hidden');
  }

  function skipStory() {
    if (S.state !== 'story' || story.done) return;
    // skip: stop the narration and go to the menu
    if (curVoice) { try { curVoice.stop(); } catch (e) {} }
    document.getElementById('skip-btn').classList.add('hidden');
    storyEnd();
  }

  // A hit with a barrier or a beam is forgiven once per run: he stumbles, the police comes closer,
  // and the next hit (or any train) is a catch.
  function hit(kind, o) {
    if (S.state !== 'playing') return;
    if (kind !== 'train' && S.strikes < 1) {
      S.strikes++;
      o.spent = true;
      S.stumbleT = 0.9;
      S.shoutAt = S.t + 1.0;
      sfxCrash();
      playVoice('player_hurt', 1);
      S.copGap = Math.min(S.copGap, 2.4) - 0.6;
      return;
    }
    crash(kind);
  }

  function crash(kind) {
    if (S.state !== 'playing') return;
    S.state = 'dying';
    S.dieT = 0;
    S.hitKind = kind;
    S.catchDone = false;
    sfxCrash();
    if (kind === 'train') playVoice('player_train', 1);
    else if (kind === 'barrier') playVoice('player_hurt', 1);
    else playVoice('player_no', 1);
    S.copGap = 1.6;
  }

  // the house: he runs in, the police stops, the runner's line plays, then the safe screen
  function enterHouse(h) {
    h.used = true;
    S.state = 'safe';
    S.dieT = 0;
    S.hitKind = 'house';
    S.shoutAt = -1;
    player.sprite.visible = false;
    sfxSwoosh();
    playVoice('hero', 1);
  }

  // result screen: 'over' (caught) or 'safe' (got into the house)
  function gameOver() {
    var safe = S.state === 'safe';
    S.state = 'over';
    var sc = score();
    if (sc > S.best) S.best = sc;
    try { localStorage.setItem('subway-best', String(S.best)); } catch (e) {}
    saveCoins();
    if (!safe) { playVoice('player_gameover', 1); sfxSting(); }
    document.getElementById('over-title').textContent = safe ? 'دخلت البيت! نجيت' : 'خلاص... وقعت!';
    document.getElementById('over-stats').textContent =
      'المسافة: ' + Math.floor(S.dist) + ' م  |  عملات الجري ده: ' + S.runCoins +
      '  |  مجموع عملاتك: ' + S.coins + '  |  النتيجة: ' + sc + '  |  أفضل نتيجة: ' + S.best;
    document.getElementById('over').classList.remove('hidden');
  }

  function jump() {
    if (S.state !== 'playing' || !player.onGround) return;
    player.vy = JUMP_V;
    player.onGround = false;
    player.sliding = 0;
    sfxJump();
    playVoice('player_jump', 0.9);
  }

  function slide() {
    if (S.state !== 'playing') return;
    if (!player.onGround) { player.vy = Math.min(player.vy, -12); return; }
    player.sliding = SLIDE_T;
    sfxSlide();
  }

  function laneMove(d) {
    if (S.state !== 'playing') return;
    var n = player.laneIdx + d;
    if (n < 0 || n > 2) return;
    player.laneIdx = n;
    sfxSwoosh();
  }

  function checkCollisions() {
    var ph = player.sliding > 0 ? SLIDE_H : STAND_H;
    var px0 = player.x - 0.33, px1 = player.x + 0.33, py0 = player.y, py1 = player.y + ph;
    for (var i = 0; i < objs.length; i++) {
      var o = objs[i];
      if (o.spent) continue;
      if (px0 < o.lx + o.hx && px1 > o.lx - o.hx && py0 < o.y1 && py1 > o.y0 &&
          o.z - o.hz < 0.35 && o.z + o.hz > -0.35) {
        hit(o.kind, o);
        if (S.state !== 'playing') return;
      }
    }
    for (var j = coinsArr.length - 1; j >= 0; j--) {
      var c = coinsArr[j];
      if (px0 < c.lx + 0.45 && px1 > c.lx - 0.45 && py0 < 1.5 && py1 > 0.5 &&
          c.z - 0.45 < 0.35 && c.z + 0.45 > -0.35) {
        scene.remove(c.mesh);
        coinsArr.splice(j, 1);
        S.coins++;
        S.runCoins++;
        saveCoins();
        sfxCoin();
      }
    }
    // the house door: a runner standing in the outer lane on that side, as the door passes, goes in
    for (var hh = 0; hh < houses.length; hh++) {
      var hs = houses[hh];
      if (!hs.used && Math.abs(hs.z) < HOUSE_WIN && player.laneIdx === (hs.side < 0 ? 0 : 2) &&
          Math.abs(player.x - LANES[player.laneIdx]) < 0.6) {
        enterHouse(hs);
        return;
      }
    }
  }

  function update(dt) {
    var st = S.state;
    var running = st === 'playing', dying = st === 'dying', safe = st === 'safe';

    if (running) { S.t += dt; S.speed = Math.min(24, 10 + S.t * 0.35); }
    if (dying || safe) { S.speed *= Math.exp(-dt * 5); S.dieT += dt; }
    var mv = S.speed * dt;
    if (running || dying || safe) S.dist += mv;

    if (running) {
      S.nextPant -= dt;
      if (S.nextPant <= 0) { playVoice('player_pant', 0.55); S.nextPant = rnd(5, 8); }
      S.nextPolice -= dt;
      if (S.nextPolice <= 0) {
        playVoice(pick(['police_stop', 'police_dont_run', 'police_wait']), 1);
        sfxSiren();
        S.nextPolice = rnd(7, 12);
      }
      if (S.shoutAt >= 0 && S.t >= S.shoutAt) { S.shoutAt = -1; playVoice('police', 1); }
      if (S.stumbleT > 0) S.stumbleT = Math.max(0, S.stumbleT - dt);
    }

    if (running || dying || safe) {
      player.x += (LANES[player.laneIdx] - player.x) * Math.min(1, dt * 14);
    }
    if (running) {
      if (!player.onGround) {
        player.vy -= GRAV * dt;
        player.y += player.vy * dt;
        if (player.y <= 0) {
          player.y = 0; player.vy = 0;
          if (!player.onGround) sfxLand();
          player.onGround = true;
        }
      }
      if (player.sliding > 0) player.sliding = Math.max(0, player.sliding - dt);
      player.phase += dt * S.speed * 0.9;
      if (player.onGround) {
        player.stepAcc += mv;
        if (player.stepAcc >= 2.4) { player.stepAcc = 0; sfxFootstep(); }
      }
    }

    for (var i = objs.length - 1; i >= 0; i--) {
      var o = objs[i];
      // trains come on a little slower than the rest of the track
      var step = o.kind === 'train' ? mv * TRAIN_SLOW : mv;
      o.z += step;
      o.mesh.position.z = o.z;
      if (o.wheels) for (var w = 0; w < o.wheels.length; w++) o.wheels[w].rotation.x += step / 0.35;
      if (o.z - o.hz > 8) { scene.remove(o.mesh); objs.splice(i, 1); }
    }
    for (var hi = houses.length - 1; hi >= 0; hi--) {
      var hs = houses[hi];
      hs.z += mv;
      hs.mesh.position.z = hs.z;
      if (hs.z > 14) { scene.remove(hs.mesh); houses.splice(hi, 1); }
    }
    for (var k = coinsArr.length - 1; k >= 0; k--) {
      var c = coinsArr[k];
      c.z += mv;
      c.mesh.position.z = c.z;
      c.mesh.rotation.y += dt * 4;
      if (c.z > 6) { scene.remove(c.mesh); coinsArr.splice(k, 1); }
    }
    for (var sl = 0; sl < sleepers.length; sl++) {
      sleepers[sl].position.z += mv;
      if (sleepers[sl].position.z > 12) sleepers[sl].position.z -= SLEEPER_STEP * SLEEPER_COUNT;
    }
    for (var p = 0; p < poles.length; p++) {
      poles[p].position.z += mv;
      if (poles[p].position.z > 12) poles[p].position.z -= POLE_STEP * POLE_COUNT;
    }

    if (running && S.dist >= S.nextSpawn) {
      spawnChunk();
      var diff = Math.min(1, S.t / 90);
      S.nextSpawn = S.dist + Math.max(15, 20 - diff * 5) + rnd(0, 4);
    }
    if (running && S.dist >= S.nextHouse) {
      addHouse(S.houseSide, Z_SPAWN);
      S.houseSide = -S.houseSide;
      S.nextHouse = S.dist + rnd(55, 75);
    }

    if (running) checkCollisions();

    if (running || dying || safe) {
      // police chase: runs beside the player, gap pulses while chasing, closes in after a hit.
      // In the safe state (inside the house) the policeman stops where he is.
      var cs = dying ? 0.3 : (safe ? 0 : 1);
      var tx = player.x + (player.x >= 0 ? -1.1 : 1.1);
      cop.x += (tx - cop.x) * Math.min(1, dt * 6);
      cop.phase += dt * S.speed * 0.9 * cs;
      if (running) {
        var gapTarget = COP_GAP + COP_WOBBLE * Math.sin(S.t * 0.9);
        S.copGap += (gapTarget - S.copGap) * Math.min(1, dt * 1.5);
        // the policeman is close: he shouts once, with a pause before the next shout
        if (S.copGap < 1.5 && S.t - S.lastShoutT > 6) { S.lastShoutT = S.t; playVoice('police', 1); }
        if (S.stumbleT > 0) player.sprite.rotation.z = Math.sin(S.stumbleT * 20) * 0.25;
        else player.sprite.rotation.z = 0;
      }
      var zt = dying ? Math.max(0.5, S.copGap - S.dieT * 1.2) : S.copGap;
      cop.group.position.set(cop.x, 0, zt);
      // police pose: shout when he catches him, palm up when the run is over, arm out when close, else the run cycle
      var cp;
      if (dying) cp = cop.frames.shout;
      else if (safe) cp = cop.frames.stop;
      else if (running && S.copGap < 2.1) cp = cop.x < player.x ? cop.frames.reachR : cop.frames.reachL;
      else cp = cop.frames.run[Math.floor(cop.phase * 0.5) % 6];
      if (cop.sprite.material.map !== cp) cop.sprite.material.map = cp;
      var flash = Math.floor(S.t * 6) % 2;
      cop.lightA.visible = flash === 0;
      cop.lightB.visible = flash === 1;
    }

    if (dying && !S.catchDone && S.hitKind !== 'train' && S.dieT > 1.0) {
      S.catchDone = true;
      playVoice('police', 1);
    }

    player.group.position.set(player.x, player.y, 0);
    player.shadow.position.set(player.x, 0.02, 0);
    player.shadow.scale.setScalar(Math.max(0.5, 1 - player.y * 0.2));
    var targetScale = player.sliding > 0 ? CROUCH_SCALE : 1;
    player.sprite.scale.y += (targetScale - player.sprite.scale.y) * Math.min(1, dt * 20);
    player.sprite.position.y = (player.onGround && running) ? Math.abs(Math.sin(player.phase * 2)) * 0.05 : 0;
    if (dying) player.sprite.rotation.z = Math.min(1.3, S.dieT * 2.5);
    // Rod's pose: caught or stumbling, in the air, sliding, or the running cycle
    var hp;
    if (dying || (running && S.stumbleT > 0)) hp = rodFrames.caught;
    else if (!player.onGround) hp = rodFrames.jump;
    else if (player.sliding > 0) hp = rodFrames.slide;
    else hp = rodFrames.run[Math.floor(player.phase * 0.5) % 6];
    if (player.spriteMat.map !== hp) player.spriteMat.map = hp;

    camera.position.x += (player.x * 0.5 - camera.position.x) * Math.min(1, dt * 6);
    camera.position.y = 4.2;
    camera.position.z = 8.2;
    camera.lookAt(player.x * 0.4, 1.4, -6);

    var d = 'المسافة: ' + Math.floor(S.dist) + ' م';
    if (d !== S.hudDist) { document.getElementById('hud-dist').textContent = d; S.hudDist = d; }
    var cc = 'عملات: ' + S.coins;
    if (cc !== S.hudCoins) { document.getElementById('hud-coins').textContent = cc; S.hudCoins = cc; }

    if (dying && S.dieT > 3.4) gameOver();
    if (safe && S.dieT > SAFE_TIME) gameOver();
  }

  function loop(now) {
    var dt = Math.min(0.033, Math.max(0, (now - lastFrame) / 1000));
    lastFrame = now;
    try {
      update(dt);
      renderer.render(scene, camera);
    } catch (e) {
      errs.push(String(e && e.message || e));
    }
    requestAnimationFrame(loop);
  }

  /* ---------- input ---------- */

  function onKey(e) {
    var k = e.key;
    if (k === 'Enter') {
      if (e.repeat) return;
      if (S.state === 'story') { if (story.waitTap) tapToStory(); else skipStory(); }
      else if (S.state === 'menu' || S.state === 'over') startGame();
      return;
    }
    if (S.state !== 'playing') return;
    var handled = true;
    if (k === 'ArrowLeft' || k === 'a' || k === 'A') laneMove(-1);
    else if (k === 'ArrowRight' || k === 'd' || k === 'D') laneMove(1);
    else if (k === 'ArrowUp' || k === 'w' || k === 'W' || k === ' ') { if (!e.repeat) jump(); }
    else if (k === 'ArrowDown' || k === 's' || k === 'S') slide();
    else handled = false;
    if (handled) e.preventDefault();
  }

  function onPointerDown(e) {
    initAudio();
    pd = { x: e.clientX, y: e.clientY };
    // the first tap starts the story when the browser blocked the sound until a tap
    if (story.waitTap) tapToStory();
  }

  function onPointerUp(e) {
    if (!pd) return;
    var dx = e.clientX - pd.x, dy = e.clientY - pd.y;
    pd = null;
    if (S.state !== 'playing') return;
    var ax = Math.abs(dx), ay = Math.abs(dy);
    if (Math.max(ax, ay) < 28) { jump(); return; }
    if (ax > ay) laneMove(dx > 0 ? 1 : -1);
    else if (dy < 0) jump();
    else slide();
  }

  function onResize() {
    var vs = viewSize();
    camera.aspect = vs.w / vs.h;
    camera.fov = camFov(vs);
    camera.updateProjectionMatrix();
    renderer.setSize(vs.w, vs.h);
  }

  /* ---------- boot ---------- */

  window.addEventListener('error', function (e) { errs.push(String(e.message || e)); });

  function boot() {
    if (!window.THREE) { errs.push('three missing'); return; }
    setupScene();
    document.getElementById('start-btn').addEventListener('click', startGame);
    document.getElementById('again-btn').addEventListener('click', startGame);
    document.getElementById('skip-btn').addEventListener('click', skipStory);
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('resize', onResize);
    try { S.best = Number(localStorage.getItem('subway-best')) || 0; } catch (e) {}
    try { S.coins = Number(localStorage.getItem('subway-coins')) || 0; } catch (e) {}
    initAudio();
    lastFrame = performance.now();
    requestAnimationFrame(loop);
    setTimeout(storyStart, 600);
  }

  window.__game = {
    get state() { return S.state; },
    get story() { return { line: story.line, done: story.done, skipping: story.skip, text: document.getElementById('story-text').textContent }; },
    get lane() { return player.laneIdx; },
    get x() { return player.x; },
    get y() { return player.y; },
    get onGround() { return player.onGround; },
    get sliding() { return player.sliding; },
    get spriteScale() { return player.sprite.scale.y; },
    get nearest() {
      var best = null;
      for (var i = 0; i < objs.length; i++) {
        var o = objs[i];
        if (o.lane === player.laneIdx && o.z - o.hz < 0.35 && (best === null || o.z > best.z)) best = { z: o.z, kind: o.kind };
      }
      return best;
    },
    get dist() { return S.dist; },
    get coins() { return S.coins; },
    get runCoins() { return S.runCoins; },
    get houses() { return houses.length; },
    get houseUsed() { return houses.some(function (h) { return h.used; }); },
    get strikes() { return S.strikes; },
    get copGap() { return S.copGap; },
    get shownStoryText() { return document.getElementById('story-text').textContent; },
    get overTitle() { return document.getElementById('over-title').textContent; },
    get hasStoryWaitTap() { return story.waitTap; },
    get played() { return JSON.parse(JSON.stringify(played)); },
    get speed() { return S.speed; },
    get objects() { return objs.length; },
    get trains() { return objs.filter(function (o) { return o.kind === 'train'; }).length; },
    get rails() { return rails.length; },
    get sleepers() { return sleepers.length; },
    get cop() { return { x: cop.group.position.x, z: cop.group.position.z }; },
    get rodLoaded() { return rodOk; },
    get errors() { return errs.slice(); },
    get voices() { return { loaded: Object.keys(buffers).sort(), failed: failedVoices.slice(), total: Object.keys(VOICES).length }; },
    get audio() { return { ready: !!ctx, state: ctx ? ctx.state : 'none' }; },
    get lastCrash() { return S.hitKind; },
    start: startGame,
    skip: skipStory,
    left: function () { laneMove(-1); },
    right: function () { laneMove(1); },
    jump: jump,
    slide: slide,
    spawnTest: function (kind, lane, z) { return addObs(kind, lane, z).z; },
    spawnHouse: function (side, z) { return addHouse(side, z).z; },
    hitTest: function (kind) { hit(kind, { kind: kind }); },
    tapTest: function () { onPointerDown({ clientX: 0, clientY: 0 }); onPointerUp({ clientX: 0, clientY: 0 }); },
    pump: function (sec) { var n = Math.round(sec * 60); for (var i = 0; i < n; i++) update(1 / 60); }
  };

  boot();
})();
