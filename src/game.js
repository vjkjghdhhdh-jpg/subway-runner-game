(function () {
  'use strict';

  var LANES = [-2, 0, 2];
  var GRAV = 22, JUMP_V = 8.5, STAND_H = 1.7, SLIDE_H = 0.9, SLIDE_T = 0.85;
  var CROUCH_SCALE = 0.5;
  var PLAYER_LINE = { v: 'player_line', t: 'مش بالعرض' };
  var Z_SPAWN = -110;
  var SLEEPER_STEP = 1.1, SLEEPER_COUNT = 36;
  var POLE_STEP = 12, POLE_COUNT = 12;
  var STORY_LINES = [
    { v: 'narr_1', t: 'روود كان بيبيع آيس كريم في حتة هادية، لحد ما الشرطة ظهرت وراه فجأة.' },
    { v: 'narr_2', t: 'الشرطي جري وراه على السكة الحديد، والقطر جاي من بعيد.' },
    { v: 'narr_3', t: 'اجري يا روود، وبص قدامك كويس... ويلا بينا!' }
  ];

  var renderer = null, scene = null, camera = null;
  var player = { laneIdx: 1, x: 0, y: 0, vy: 0, onGround: true, sliding: 0, phase: 0, stepAcc: 0, group: null, sprite: null, shadow: null, spriteMat: null };
  var cop = { group: null, x: 0, phase: 0, legL: null, legR: null, armL: null, armR: null, lightA: null, lightB: null };
  var S = { state: 'story', t: 0, dist: 0, coins: 0, speed: 10, nextSpawn: 28, nextPant: 4, nextPolice: 3, dieT: 0, best: 0, hudDist: '', hudCoins: '', copGap: 2.2, hitKind: '', catchDone: false };
  var objs = [], coinsArr = [], stripes = [], sleepers = [], poles = [], rails = [];
  var coinMat = null, rodOk = false;
  var ctx = null, master = null, sfxBus = null, voiceBus = null, noiseBuf = null;
  var buffers = {}, failedVoices = [], curVoice = null;
  var matCache = {};
  var pd = null;
  var lastFrame = 0;
  var errs = [];
  var story = { line: -1, skip: false, timer: null, done: false, started: false };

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

  function playVoice(name, vol) {
    if (!ctx || !buffers[name]) return false;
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

  // the character's own line ("مش بالعرض"): spoken when the clip exists, always shown as a subtitle
  var subTimer = null;
  function showSubtitle(text, ms) {
    var el = document.getElementById('subtitle');
    el.textContent = text;
    el.classList.remove('hidden');
    if (subTimer) clearTimeout(subTimer);
    subTimer = setTimeout(function () { el.classList.add('hidden'); subTimer = null; }, ms);
  }
  function sayLine() {
    var ok = playVoice(PLAYER_LINE.v, 1);
    var ms = (ok && buffers[PLAYER_LINE.v]) ? buffers[PLAYER_LINE.v].duration * 1000 + 300 : 2200;
    showSubtitle(PLAYER_LINE.t, Math.max(2200, ms));
    return ok;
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

  /* ---------- scene ---------- */

  function setupScene() {
    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(window.innerWidth, window.innerHeight);
    document.body.insertBefore(renderer.domElement, document.body.firstChild);

    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x1a1f33);
    scene.fog = new THREE.Fog(0x1a1f33, 30, 150);

    camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 300);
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
    var geo = new THREE.PlaneGeometry(0.58, 1.9);
    geo.translate(0, 0.95, 0);
    var rodTex = new THREE.TextureLoader().load(document.getElementById('portrait').src, function () {
      rodOk = true;
      rodMat.needsUpdate = true;
    });
    var rodMat = new THREE.MeshBasicMaterial({ map: rodTex, transparent: true, alphaTest: 0.3, side: THREE.DoubleSide });
    player.spriteMat = rodMat;
    player.sprite = new THREE.Mesh(geo, rodMat);
    player.group.add(player.sprite);

    var shGeo = new THREE.CircleGeometry(0.5, 20);
    shGeo.rotateX(-Math.PI / 2);
    player.shadow = new THREE.Mesh(shGeo, new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.3, depthWrite: false }));
    scene.add(player.shadow);

    // police officer (distinct figure, runs beside the player and flashes lights)
    cop.group = new THREE.Group();
    scene.add(cop.group);
    var navy = 0x1d3557, dark = 0x111111;
    addBox(cop.group, 0.6, 0.75, 0.36, navy, 0, 1.3, 0);
    addBox(cop.group, 0.62, 0.08, 0.38, 0xe9c46a, 0, 1.05, 0);
    addBox(cop.group, 0.64, 0.1, 0.4, dark, 0, 0.92, 0);
    var head = new THREE.Mesh(new THREE.SphereGeometry(0.19, 16, 12), mat(0xb97a4b));
    head.position.set(0, 1.95, 0);
    cop.group.add(head);
    var cap = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.24, 0.14, 14), mat(dark));
    cap.position.set(0, 2.14, 0);
    cop.group.add(cap);
    addBox(cop.group, 0.44, 0.04, 0.2, dark, 0, 2.08, -0.2);
    cop.lightA = addBox(cop.group, 0.16, 0.1, 0.14, 0xff2222, -0.12, 2.27, 0);
    cop.lightB = addBox(cop.group, 0.16, 0.1, 0.14, 0x2266ff, 0.12, 2.27, 0);
    function limb(w, h, d, c, px, py) {
      var p = new THREE.Group();
      p.position.set(px, py, 0);
      addBox(p, w, h, d, c, 0, -h / 2, 0);
      cop.group.add(p);
      return p;
    }
    cop.armL = limb(0.2, 0.65, 0.2, navy, -0.42, 1.6);
    cop.armR = limb(0.2, 0.65, 0.2, navy, 0.42, 1.6);
    addBox(cop.armR, 0.06, 0.5, 0.06, 0x6b3e1e, 0, -0.85, 0.05);
    cop.legL = limb(0.24, 0.9, 0.24, 0x0b1a2e, -0.16, 0.95);
    cop.legR = limb(0.24, 0.9, 0.24, 0x0b1a2e, 0.16, 0.95);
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

  function score() { return Math.floor(S.dist) + S.coins * 10; }

  function resetWorld() {
    objs.forEach(function (o) { scene.remove(o.mesh); });
    coinsArr.forEach(function (c) { scene.remove(c.mesh); });
    objs = [];
    coinsArr = [];
    player.laneIdx = 1; player.x = 0; player.y = 0; player.vy = 0;
    player.onGround = true; player.sliding = 0; player.phase = 0; player.stepAcc = 0;
    player.sprite.rotation.z = 0;
    player.sprite.scale.y = 1;
    S.t = 0; S.dist = 0; S.coins = 0; S.speed = 10;
    S.nextSpawn = 28; S.nextPant = 4; S.nextPolice = 3; S.dieT = 0;
    S.copGap = 2.2; S.catchDone = false; S.hitKind = '';
    cop.x = 0;
  }

  function startGame() {
    if (S.state !== 'menu' && S.state !== 'over') return;
    initAudio();
    resetWorld();
    document.getElementById('menu').classList.add('hidden');
    document.getElementById('over').classList.add('hidden');
    S.state = 'playing';
    sayLine();
  }

  /* ---------- story (narrated, before the first run) ---------- */

  function storyStep(i) {
    if (S.state !== 'story') return;
    story.line = i;
    if (i >= STORY_LINES.length) { storyEnd(); return; }
    var L = STORY_LINES[i];
    document.getElementById('story-text').textContent = L.t;
    var ok = playVoice(L.v, 1);
    var ms = (ok && buffers[L.v]) ? buffers[L.v].duration * 1000 + 350 : 3000;
    story.timer = setTimeout(function () {
      story.timer = null;
      if (story.skip) storyEnd(); else storyStep(i + 1);
    }, ms);
  }

  function storyStart() {
    if (story.started) return;
    story.started = true;
    storyStep(0);
  }

  function storyEnd() {
    if (story.done) return;
    story.done = true;
    if (story.timer) { clearTimeout(story.timer); story.timer = null; }
    S.state = 'menu';
    document.getElementById('story').classList.add('hidden');
    document.getElementById('menu').classList.remove('hidden');
  }

  function skipStory() {
    if (S.state !== 'story' || story.done) return;
    // the current line finishes, then the story ends: the voice is never cut mid-word
    story.skip = true;
    document.getElementById('skip-btn').classList.add('hidden');
  }

  function crash(kind) {
    if (S.state !== 'playing') return;
    S.state = 'dying';
    S.dieT = 0;
    S.hitKind = kind;
    S.catchDone = false;
    sfxCrash();
    // the character's line on every crash; the older crash clips play only if the line clip is missing
    if (!sayLine()) {
      if (kind === 'train') playVoice('player_train', 1);
      else if (kind === 'barrier') playVoice('player_hurt', 1);
      else playVoice('player_no', 1);
    }
    S.copGap = 0.9;
  }

  function gameOver() {
    S.state = 'over';
    var sc = score();
    if (sc > S.best) S.best = sc;
    try { localStorage.setItem('subway-best', String(S.best)); } catch (e) {}
    playVoice('player_gameover', 1);
    sfxSting();
    document.getElementById('over-stats').textContent =
      'المسافة: ' + Math.floor(S.dist) + ' م  |  عملات: ' + S.coins + '  |  النتيجة: ' + sc + '  |  أفضل نتيجة: ' + S.best;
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
    var px0 = player.x - 0.38, px1 = player.x + 0.38, py0 = player.y, py1 = player.y + ph;
    for (var i = 0; i < objs.length; i++) {
      var o = objs[i];
      if (px0 < o.lx + o.hx && px1 > o.lx - o.hx && py0 < o.y1 && py1 > o.y0 &&
          o.z - o.hz < 0.35 && o.z + o.hz > -0.35) {
        crash(o.kind);
        return;
      }
    }
    for (var j = coinsArr.length - 1; j >= 0; j--) {
      var c = coinsArr[j];
      if (px0 < c.lx + 0.45 && px1 > c.lx - 0.45 && py0 < 1.5 && py1 > 0.5 &&
          c.z - 0.45 < 0.35 && c.z + 0.45 > -0.35) {
        scene.remove(c.mesh);
        coinsArr.splice(j, 1);
        S.coins++;
        sfxCoin();
      }
    }
  }

  function update(dt) {
    var st = S.state;
    var running = st === 'playing', dying = st === 'dying';

    if (running) { S.t += dt; S.speed = Math.min(24, 10 + S.t * 0.35); }
    if (dying) { S.speed *= Math.exp(-dt * 5); S.dieT += dt; }
    var mv = S.speed * dt;
    if (running || dying) S.dist += mv;

    if (running) {
      S.nextPant -= dt;
      if (S.nextPant <= 0) { playVoice('player_pant', 0.55); S.nextPant = rnd(5, 8); }
      S.nextPolice -= dt;
      if (S.nextPolice <= 0) {
        playVoice(pick(['police_stop', 'police_dont_run', 'police_wait']), 1);
        sfxSiren();
        S.nextPolice = rnd(7, 12);
      }
    }

    if (running || dying) {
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
      o.z += mv;
      o.mesh.position.z = o.z;
      if (o.wheels) for (var w = 0; w < o.wheels.length; w++) o.wheels[w].rotation.x += mv / 0.35;
      if (o.z - o.hz > 8) { scene.remove(o.mesh); objs.splice(i, 1); }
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

    if (running) checkCollisions();

    if (running || dying) {
      // police chase: runs beside the player, gap pulses while chasing, closes in after a hit
      var cs = dying ? 0.3 : 1;
      var tx = player.x + (player.x >= 0 ? -1.1 : 1.1);
      cop.x += (tx - cop.x) * Math.min(1, dt * 6);
      cop.phase += dt * S.speed * 0.9 * cs;
      if (running) {
        var gapTarget = 2.0 + 0.35 * Math.sin(S.t * 0.9);
        S.copGap += (gapTarget - S.copGap) * Math.min(1, dt * 1.5);
      }
      var zt = dying ? Math.max(0.5, S.copGap - S.dieT * 1.2) : S.copGap;
      cop.group.position.set(cop.x, 0, zt);
      var sw = Math.sin(cop.phase) * 0.9;
      cop.legL.rotation.x = sw;
      cop.legR.rotation.x = -sw;
      cop.armL.rotation.x = -sw * 0.8;
      cop.armR.rotation.x = sw * 0.8;
      var flash = Math.floor(S.t * 6) % 2;
      cop.lightA.visible = flash === 0;
      cop.lightB.visible = flash === 1;
    }

    if (dying && !S.catchDone && S.hitKind !== 'train' && S.dieT > 1.0) {
      S.catchDone = true;
      playVoice('police_catch', 1);
    }

    player.group.position.set(player.x, player.y, 0);
    player.shadow.position.set(player.x, 0.02, 0);
    player.shadow.scale.setScalar(Math.max(0.5, 1 - player.y * 0.2));
    var targetScale = player.sliding > 0 ? CROUCH_SCALE : 1;
    player.sprite.scale.y += (targetScale - player.sprite.scale.y) * Math.min(1, dt * 20);
    player.sprite.position.y = (player.onGround && running) ? Math.abs(Math.sin(player.phase * 2)) * 0.05 : 0;
    player.sprite.rotation.z = dying ? Math.min(1.3, S.dieT * 2.5) : 0;

    camera.position.x += (player.x * 0.5 - camera.position.x) * Math.min(1, dt * 6);
    camera.position.y = 4.2;
    camera.position.z = 8.2;
    camera.lookAt(player.x * 0.4, 1.4, -6);

    var d = 'المسافة: ' + Math.floor(S.dist) + ' م';
    if (d !== S.hudDist) { document.getElementById('hud-dist').textContent = d; S.hudDist = d; }
    var cc = 'عملات: ' + S.coins;
    if (cc !== S.hudCoins) { document.getElementById('hud-coins').textContent = cc; S.hudCoins = cc; }

    if (dying && S.dieT > 3.4) gameOver();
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
      if (S.state === 'story') skipStory();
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

  function onPointerDown(e) { initAudio(); pd = { x: e.clientX, y: e.clientY }; }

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
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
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
    get line() {
      var el = document.getElementById('subtitle');
      return { text: PLAYER_LINE.t, voice: !!buffers[PLAYER_LINE.v], subtitle: el.textContent, shown: !el.classList.contains('hidden') };
    },
    get dist() { return S.dist; },
    get coins() { return S.coins; },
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
    pump: function (sec) { var n = Math.round(sec * 60); for (var i = 0; i < n; i++) update(1 / 60); }
  };

  boot();
})();
