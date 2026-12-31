/* Claude Control — Agent Office: the 3D view.
   Every live Claude Code session is a person at a desk in an open-plan office;
   its running subagents pull up stools beside it; background sessions work at
   desks of their own. Poses say what each one is doing — typing, watching a
   command, leaning back idle, or standing with a hand up because it needs you.

   Layers, kept apart on purpose:
     state  (st)        what the host told us, and what the user selected
     render core        renderer, PBR environment, composer, camera, controls
     assets             shared geometry/material cache, procedural textures
     world builders     room, stations, people — create and dispose
     logic  update(dt)  poses, camera damping, cutaway walls, screens, FX
     loop               rAF → update(dt) → render(); dt is clamped
     HUD                plain HTML/CSS over the canvas
   Loaded after vendor/three.min.js (window.THREE) and mission-layout.js
   (window.CCMission). */
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const THREE = window.THREE;
  const L = window.CCMission;
  const P = window.CCPlay;
  const hud = document.getElementById('hud');
  const labels = document.getElementById('labels');
  const canvas = document.getElementById('scene');
  const damp = (a, b, lambda, dt) => THREE.MathUtils.damp(a, b, lambda, dt);

  // =========================================================== i18n / text ==
  let T = {};
  function tr(key, ...args) {
    let s = T[key] != null ? T[key] : key;
    if (args.length) s = s.replace(/\{(\d+)\}/g, (m, i) => (args[i] == null ? m : String(args[i])));
    return s;
  }
  const has = (key) => T[key] != null;
  const ENT = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"'`]/g, (c) => ENT[c]);
  const attrs = (o) =>
    Object.entries(o || {})
      .map(([k, v]) => `data-${String(k).replace(/[^a-z0-9-]/gi, '')}="${esc(v)}"`)
      .join(' ');
  function kfmt(n) {
    n = Number(n) || 0;
    if (n >= 1e6) return +(n / 1e6).toFixed(1) + 'M';
    return n >= 1000 ? Math.round(n / 1000) + 'k' : String(n);
  }
  function ago(ms) {
    if (!ms) return '';
    const s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 5) return tr('time.now');
    if (s < 60) return Math.round(s) + 's';
    if (s < 3600) return Math.round(s / 60) + 'm';
    if (s < 86400) return Math.round(s / 3600) + 'h';
    return Math.round(s / 86400) + 'd';
  }
  function minutes(m) {
    if (m == null) return '';
    if (m < 60) return m + 'm';
    return Math.floor(m / 60) + 'h' + String(m % 60).padStart(2, '0');
  }
  const hex = (c) => '#' + (c >>> 0).toString(16).padStart(6, '0');
  const verb = (v) => (has('activity.' + v) ? tr('activity.' + v) : v);
  const jobState = (v) => (has('job.state.' + v) ? tr('job.state.' + v) : v);

  // ================================================================= state ==
  const saved = vscode.getState() || {};
  const hour = new Date().getHours();
  const st = {
    scene: null,
    layout: null,
    campus: null, // the game room and the other squads' offices
    everyone: [], // every desk on the floor, Claude's first
    gameRoom: true,
    lang: 'en',
    decks: saved.decks || null, // lines not said yet
    names: Object.create(null),
    focus: saved.focus || null, // station key: 'session:<id>' | 'job:<short>' | 'guest:<id>'
    hover: null,
    day: typeof saved.day === 'boolean' ? saved.day : hour >= 6 && hour < 18,
    autoRotate: !!saved.autoRotate,
    calm: false,
    quality: 'high',
    officeName: '',
    seats: [], // hand-made desk order, station keys
    arrange: false,
    panel: '', // the open sheet: 'inbox' | 'board' | 'memory' | 'hire'
    board: null,
    memories: null,
    places: [],
    crews: [],
    custom: {}, // names given by hand, by station key
    cast: null,
    pets: {}, // coats adopted, by station key
    petsOpen: false,
    memoryUse: Object.create(null), // file name -> who last took it from the shelf
    talk: Object.create(null), // session id -> { turns, channel, menu }
    drafts: Object.create(null), // what is being typed, by field: survives a redraw
    picks: Object.create(null), // options ticked, by '<ask id>:<question>'
    sending: Object.create(null), // session id -> when
    sent: Object.create(null), // session id -> what was just answered
    renaming: '',
    feed: [],
    webgl: true,
  };
  const BOARD = '@board'; // what picking the whiteboard returns
  const SHELF = '@shelf'; // and the bookshelf
  const DOOR = '@door'; // the way in: hires someone
  const LIMITS = '@limits';
  const CLOCK = '@clock';
  const LAMP = '@lamp';
  const save = () => vscode.setState({ focus: st.focus, day: st.day, autoRotate: st.autoRotate, decks: st.decks });
  const osReduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  // The people's models sit next to this script.
  const SCRIPT = (document.currentScript && document.currentScript.src) || '';
  const people = window.CCPeople && window.THREE ? window.CCPeople(window.THREE, SCRIPT.replace(/mission\.js.*$/, 'people/')) : null;

  // =========================================================== render core ==
  let renderer, scene3, camera, controls, composer, bloom, timer, pmrem, envTex, maxAniso;
  const lights = {};

  function initRenderer() {
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    } catch (e) {
      return false;
    }
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.shadowMap.enabled = true;
    // r18x folded PCFSoft into PCF: PCF now filters softly, widened by
    // shadow.radius (PCFSoftShadowMap only logs a warning and falls back).
    renderer.shadowMap.type = THREE.PCFShadowMap;
    maxAniso = renderer.capabilities.getMaxAnisotropy ? renderer.capabilities.getMaxAnisotropy() : 4;

    scene3 = new THREE.Scene();
    scene3.background = new THREE.Color(0x0b1020);
    // Atmospheric depth in the colour of the sky, so the diorama's edges melt
    // into the background instead of ending at a hard line.
    scene3.fog = new THREE.FogExp2(0x0b1020, 0.02);

    // Image-based lighting: a neutral studio room, prefiltered once. It is what
    // makes glossy desks, monitor glass and metal legs read as materials rather
    // than flat colour.
    pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new THREE.RoomEnvironment();
    envTex = pmrem.fromScene(roomEnv, 0.04).texture;
    roomEnv.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
    pmrem.dispose();
    scene3.environment = envTex;

    camera = new THREE.PerspectiveCamera(30, 1, 0.1, 300);
    controls = new THREE.OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 4;
    controls.maxDistance = 70;
    controls.minPolarAngle = 0.28;
    controls.maxPolarAngle = 1.32;
    controls.autoRotateSpeed = 0.5;
    controls.screenSpacePanning = false;
    controls.addEventListener('start', () => {
      fly.active = false;
    });

    timer = THREE.Timer ? new THREE.Timer() : new THREE.Clock();
    if (timer.connect) timer.connect(document);

    buildLights();
    setupComposer();
    resize();
    return true;
  }

  function setupComposer() {
    if (composer) {
      composer.renderTarget1.dispose();
      composer.renderTarget2.dispose();
      composer.passes.forEach((p) => p.dispose && p.dispose());
    }
    composer = null;
    bloom = null;
    renderer.shadowMap.enabled = st.quality !== 'low';
    if (st.quality === 'low') return;
    try {
      // MSAA on the composer's target: post-processing otherwise loses the
      // canvas's own antialiasing; SMAA then cleans up what MSAA leaves.
      const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
      composer = new THREE.EffectComposer(renderer, rt);
      composer.addPass(new THREE.RenderPass(scene3, camera));
      // A high threshold: only emissive things — screens, bulbs, the neon sign —
      // bloom. Lit walls and desks never reach it.
      bloom = new THREE.UnrealBloomPass(new THREE.Vector2(256, 256), TUNE_DEFAULT.bloomStrength, TUNE_DEFAULT.bloomRadius, TUNE_DEFAULT.bloomThreshold);
      composer.addPass(bloom);
      composer.addPass(new THREE.SMAAPass());
      composer.addPass(new THREE.OutputPass());
    } catch (e) {
      composer = null;
    }
  }

  function resize() {
    if (!renderer) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, st.quality === 'low' ? 1 : 2));
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
    if (composer) {
      composer.setPixelRatio(renderer.getPixelRatio());
      composer.setSize(w, h);
    }
    offset.cur = -1; // force the view offset to be re-applied at the new size
  }
  window.addEventListener('resize', () => resize());

  // ================================================================ assets ==
  // Shared geometry and materials live for the page's lifetime; anything sized
  // by the room or owned by one desk is created uncached and disposed with it.
  const geoCache = new Map();
  const matCache = new Map();
  const cached = (map, key, make) => {
    let v = map.get(key);
    if (!v) map.set(key, (v = make()));
    return v;
  };
  const rbox = (w, h, d, r, seg) =>
    cached(geoCache, `rb:${w}:${h}:${d}:${r}:${seg || 3}`, () => new THREE.RoundedBoxGeometry(w, h, d, seg || 3, r));
  const cyl = (rt, rb, h, seg) =>
    cached(geoCache, `cy:${rt}:${rb}:${h}:${seg || 20}`, () => new THREE.CylinderGeometry(rt, rb, h, seg || 20));
  const sphere = (r, ws, hs) =>
    cached(geoCache, `sp:${r}:${ws || 24}:${hs || 16}`, () => new THREE.SphereGeometry(r, ws || 24, hs || 16));
  const capsule = (r, h) => cached(geoCache, `ca:${r}:${h}`, () => new THREE.CapsuleGeometry(r, h, 6, 14));
  const std = (color, rough, metal, extra) =>
    cached(matCache, `st:${color}:${rough}:${metal}:${extra ? Object.keys(extra).join(',') + JSON.stringify(Object.values(extra).map((v) => (v && v.uuid) || v)) : ''}`, () =>
      new THREE.MeshStandardMaterial(Object.assign({ color, roughness: rough, metalness: metal }, extra || {}))
    );

  function canvasTex(w, h, draw, opts) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c);
    if (!opts || opts.color !== false) t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = maxAniso || 4;
    if (opts && opts.repeat) {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(opts.repeat[0], opts.repeat[1]);
    }
    return t;
  }

  // A tiny seeded RNG, so the procedural textures are identical every load.
  function rng(seed) {
    let s = (seed >>> 0) || 1;
    return () => {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      return ((s >>> 0) % 100000) / 100000;
    };
  }

  // Oak planks: colour, plus a grey copy used as bump and roughness map where
  // the seams are darker (recessed, rougher) — the floor catches the light
  // along its grain instead of reading as a printed picture.
  function woodTextures(seed, tone) {
    const draw = (ctx, w, h, grey) => {
      const r = rng(seed);
      const plankH = h / 8;
      for (let i = 0; i < 8; i++) {
        let x = -r() * w * 0.5;
        while (x < w) {
          const len = w * (0.35 + r() * 0.45);
          const v = 0.82 + r() * 0.3;
          if (grey) {
            const g = (150 * v) | 0;
            ctx.fillStyle = `rgb(${g},${g},${g})`;
          } else {
            ctx.fillStyle = `rgb(${(tone[0] * v) | 0},${(tone[1] * v) | 0},${(tone[2] * v) | 0})`;
          }
          ctx.fillRect(x, i * plankH, len, plankH);
          for (let k = 0; k < 9; k++) {
            ctx.strokeStyle = grey ? 'rgba(90,90,90,0.25)' : 'rgba(60,30,10,0.12)';
            ctx.lineWidth = 1 + r() * 1.5;
            ctx.beginPath();
            const y = i * plankH + r() * plankH;
            ctx.moveTo(x, y);
            ctx.bezierCurveTo(x + len * 0.3, y + (r() - 0.5) * 6, x + len * 0.7, y + (r() - 0.5) * 6, x + len, y);
            ctx.stroke();
          }
          ctx.fillStyle = grey ? '#202020' : 'rgba(40,20,8,0.55)';
          ctx.fillRect(x + len - 2, i * plankH, 2, plankH);
          x += len;
        }
        ctx.fillStyle = grey ? '#202020' : 'rgba(40,20,8,0.6)';
        ctx.fillRect(0, i * plankH + plankH - 2, w, 2);
      }
    };
    return {
      map: canvasTex(1024, 1024, (c, w, h) => draw(c, w, h, false), { repeat: [1, 1] }),
      bump: canvasTex(1024, 1024, (c, w, h) => draw(c, w, h, true), { repeat: [1, 1], color: false }),
    };
  }

  // Height canvas -> tangent-space normal map (Sobel, wrapping at the edges so
  // it tiles). This is what gives plaster, cloth and planks real micro-relief.
  function normalFrom(src, strength, repeat) {
    const w = src.image.width;
    const h = src.image.height;
    const px = src.image.getContext('2d').getImageData(0, 0, w, h).data;
    const at = (x, y) => px[(((y + h) % h) * w + ((x + w) % w)) * 4] / 255;
    return canvasTex(
      w,
      h,
      (ctx) => {
        const img = ctx.createImageData(w, h);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const dx = (at(x - 1, y) - at(x + 1, y)) * strength;
            const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
            const l = 1 / Math.sqrt(dx * dx + dy * dy + 1);
            const o = (y * w + x) * 4;
            img.data[o] = (dx * l * 0.5 + 0.5) * 255;
            img.data[o + 1] = (dy * l * 0.5 + 0.5) * 255;
            img.data[o + 2] = (l * 0.5 + 0.5) * 255;
            img.data[o + 3] = 255;
          }
        }
        ctx.putImageData(img, 0, 0);
      },
      { color: false, repeat }
    );
  }

  // Procedural height maps. 'plaster': octaves of smoothed noise, like a rolled
  // wall. 'weave': over-under threads with a little irregularity, like cloth.
  function heightTex(kind, seed, size, repeat) {
    const r = rng(seed);
    return canvasTex(
      size,
      size,
      (ctx, w, h) => {
        if (kind === 'weave') {
          const img = ctx.createImageData(w, h);
          const cell = 8;
          for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
              const over = (Math.floor(x / cell) + Math.floor(y / cell)) % 2;
              const u = Math.sin((((over ? x : y) % cell) / cell) * Math.PI);
              const v = Math.max(0, Math.min(255, 70 + u * 140 + (r() - 0.5) * 40));
              const o = (y * w + x) * 4;
              img.data[o] = img.data[o + 1] = img.data[o + 2] = v;
              img.data[o + 3] = 255;
            }
          }
          ctx.putImageData(img, 0, 0);
          return;
        }
        ctx.fillStyle = '#808080';
        ctx.fillRect(0, 0, w, h);
        ctx.imageSmoothingEnabled = true;
        for (const n of [16, 48, 128]) {
          const c = document.createElement('canvas');
          c.width = c.height = n;
          const g = c.getContext('2d');
          for (let y = 0; y < n; y++) {
            for (let x = 0; x < n; x++) {
              const v = (r() * 255) | 0;
              g.fillStyle = `rgb(${v},${v},${v})`;
              g.fillRect(x, y, 1, 1);
            }
          }
          ctx.globalAlpha = 0.35;
          ctx.drawImage(c, 0, 0, w, h);
        }
        ctx.globalAlpha = 1;
      },
      { repeat, color: false }
    );
  }

  // The same height, squeezed into [min, 1]: matte walls with slight variation.
  function roughFrom(src, min, repeat) {
    return canvasTex(
      src.image.width,
      src.image.height,
      (ctx, w, h) => {
        ctx.drawImage(src.image, 0, 0);
        ctx.globalAlpha = min;
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, w, h);
      },
      { repeat, color: false }
    );
  }

  function softDot() {
    return canvasTex(64, 64, (ctx) => {
      const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.4, 'rgba(255,255,255,0.45)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 64, 64);
    });
  }

  // Shared library, made once the renderer exists.
  let LIB = null;
  function buildLibrary() {
    const floorWood = woodTextures(7, [168, 112, 70]);
    const deskWood = woodTextures(19, [196, 150, 104]);
    floorWood.normal = normalFrom(floorWood.bump, 1.6, [1, 1]);
    deskWood.normal = normalFrom(deskWood.bump, 1.0, [1, 1]);
    const plaster = heightTex('plaster', 3, 256, [4, 2]);
    plaster.normal = normalFrom(plaster, 1.1, [4, 2]);
    const fabric = normalFrom(heightTex('weave', 11, 128, [5, 5]), 1.4, [5, 5]);
    LIB = {
      floorWood,
      deskWood,
      plaster,
      plasterRough: roughFrom(plaster, 0.78, [4, 2]),
      fabric,
      dot: softDot(),
      mat: {
        desk: new THREE.MeshPhysicalMaterial({
          map: deskWood.map,
          normalMap: deskWood.normal,
          roughnessMap: deskWood.bump,
          roughness: 0.75,
          clearcoat: 0.35,
          clearcoatRoughness: 0.35,
        }),
        metal: std(0x8d939c, 0.32, 0.85),
        darkMetal: std(0x24272d, 0.4, 0.7),
        plasticDark: std(0x1c1f24, 0.55, 0.05),
        chairFabric: new THREE.MeshStandardMaterial({ color: 0x2c3442, roughness: 0.9, normalMap: fabric }),
        sofa: new THREE.MeshStandardMaterial({ color: 0x2f5a5a, roughness: 0.92, normalMap: fabric }),
        pot: std(0xd9d2c5, 0.6, 0.0),
        soil: std(0x3a2a1c, 1, 0),
        leaf: std(0xffffff, 0.6, 0.0, { flatShading: true }),
        bezel: std(0x101216, 0.35, 0.4),
        glass: new THREE.MeshPhysicalMaterial({
          color: 0xdfefff,
          roughness: 0.04,
          metalness: 0,
          transparent: true,
          opacity: 0.12,
          envMapIntensity: 1.4,
          depthWrite: false,
        }),
        bulb: new THREE.MeshStandardMaterial({ color: 0xfff1d6, emissive: 0xffd89a, emissiveIntensity: 0, roughness: 0.3 }),
        shade: std(0x2a2d33, 0.45, 0.6, { side: THREE.DoubleSide }),
        mug: std(0xf4f1ea, 0.35, 0.0),
        keyboard: std(0x2b2e34, 0.6, 0.1),
        eye: std(0x15151a, 0.25, 0.0),
      },
    };
  }

  // ============================================================ the room =====
  // Rebuilt only when the office has to grow or shrink; everything in it that is
  // sized by the room is tracked in `own` and disposed with it.
  const room = {
    group: null, W: 0, D: 0, own: [], ownSet: new Set(), walls: [],
    whiteboard: null, sign: null, clock: null, dust: null, skyDay: null, skyNight: null,
    neons: [], lamps: [], plants: [], games: null, sig: '',
  };
  const H = 3.3; // wall height

  function own(x) {
    room.own.push(x);
    room.ownSet.add(x);
    return x;
  }

  function disposeRoom() {
    if (!room.group) return;
    scene3.remove(room.group);
    for (const x of room.own) if (x && x.dispose) x.dispose();
    room.own = [];
    room.ownSet = new Set();
    room.walls = [];
    room.group = null;
  }

  // Contact shadow: a soft dark decal where something meets the floor. The sun's
  // shadow map cannot resolve that last centimetre, and without it furniture
  // floats — most of all at night, when the key light is weak. Unlit on purpose:
  // it is absence of light, not a surface.
  function contact(w, d, x, z, opacity) {
    const m = new THREE.Mesh(
      cached(geoCache, 'contact', () => new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)),
      cached(matCache, 'contact:' + opacity, () => new THREE.MeshBasicMaterial({ map: LIB.dot, color: 0x000000, transparent: true, opacity, depthWrite: false }))
    );
    m.scale.set(w, 1, d);
    m.position.set(x, 0.009, z);
    m.renderOrder = 1;
    return m;
  }

  function mesh(geo, mat, opts) {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = !opts || opts.cast !== false;
    m.receiveShadow = !opts || opts.receive !== false;
    return m;
  }

  function buildRoom(W, D) {
    disposeRoom();
    room.plants = []; // what the annexes put in people's way
    wallWas.clear();
    room.W = W;
    room.D = D;
    const g = new THREE.Group();
    room.group = g;

    // Diorama base: a floor slab on a dark plinth with a clay trim line.
    const fw = LIB.floorWood;
    fw.map.repeat.set(W / 2.6, D / 2.6);
    fw.bump.repeat.set(W / 2.6, D / 2.6);
    fw.normal.repeat.set(W / 2.6, D / 2.6);
    const floorMat = own(
      new THREE.MeshPhysicalMaterial({
        map: fw.map,
        normalMap: fw.normal,
        roughnessMap: fw.bump,
        roughness: 0.75,
        clearcoat: 0.25,
        clearcoatRoughness: 0.4,
      })
    );
    const floor = mesh(own(new THREE.PlaneGeometry(W, D)), floorMat, { cast: false });
    floor.rotation.x = -Math.PI / 2;
    g.add(floor);
    const plinth = mesh(own(new THREE.RoundedBoxGeometry(W + 0.5, 0.5, D + 0.5, 3, 0.08)), std(0x1a1c22, 0.7, 0.1), { cast: false });
    plinth.position.y = -0.26;
    g.add(plinth);
    const trim = mesh(own(new THREE.BoxGeometry(W + 0.52, 0.05, D + 0.52)), std(0xb5482c, 0.5, 0.2), { cast: false });
    trim.position.y = -0.04;
    g.add(trim);

    // Back wall with real window openings — the sun comes through them and
    // lays bright panes on the floor.
    const wallMat = () =>
      own(new THREE.MeshStandardMaterial({ color: 0xe8dccb, roughness: 1, normalMap: LIB.plaster.normal, roughnessMap: LIB.plasterRough }));
    const back = new THREE.Group();
    back.userData.axis = 'z';
    back.userData.plane = -D / 2;
    const bm = wallMat();
    const t = 0.22;
    const deskStart = -W / 2 + 4.2;
    const winW = 1.7;
    const sill = 0.95;
    const top = 2.55;
    const doorX = W / 2 - DOOR_IN;
    const span = doorX - 0.75 - deskStart;
    const winCount = Math.max(1, Math.floor(span / 2.4));
    const xs = [];
    for (let i = 0; i < winCount; i++) xs.push(deskStart + (span * (i + 0.5)) / winCount);
    const addWall = (x0, x1, y0, y1) => {
      if (x1 - x0 < 0.01 || y1 - y0 < 0.01) return;
      const m = mesh(own(new THREE.BoxGeometry(x1 - x0, y1 - y0, t)), bm);
      m.position.set((x0 + x1) / 2, (y0 + y1) / 2, -D / 2 - t / 2);
      back.add(m);
    };
    addWall(-W / 2 - t, doorX - 0.5, 0, sill);
    addWall(-W / 2 - t, doorX - 0.5, top, H);
    addWall(doorX - 0.5, doorX + 0.5, 2.15, H);
    addWall(doorX + 0.5, W / 2, 0, H);
    let cursor = -W / 2 - t;
    for (const x of xs) {
      addWall(cursor, x - winW / 2, sill, top);
      cursor = x + winW / 2;
    }
    addWall(cursor, doorX - 0.5, sill, top);
    const frameMat = own(new THREE.MeshStandardMaterial({ color: 0x2a2e36, roughness: 0.45, metalness: 0.5 }));
    const ledgeMat = own(new THREE.MeshStandardMaterial({ color: 0xf2ede4, roughness: 0.5 }));
    const addWindow = (wall, x) => {
      const fr = new THREE.Group();
      const bar = (w, h, px, py) => {
        const m = mesh(rbox(w, h, 0.09, 0.02), frameMat);
        m.position.set(px, py, 0);
        fr.add(m);
      };
      bar(winW + 0.1, 0.08, 0, sill);
      bar(winW + 0.1, 0.08, 0, top);
      bar(0.08, top - sill, -winW / 2, (sill + top) / 2);
      bar(0.08, top - sill, winW / 2, (sill + top) / 2);
      bar(0.05, top - sill, 0, (sill + top) / 2);
      bar(winW, 0.04, 0, sill + (top - sill) * 0.55);
      const glass = new THREE.Mesh(rbox(winW, top - sill, 0.01, 0.002), LIB.mat.glass);
      glass.position.set(0, (sill + top) / 2, 0.02);
      fr.add(glass);
      const ledge = mesh(rbox(winW + 0.3, 0.05, 0.28, 0.02), ledgeMat);
      ledge.position.set(0, sill - 0.02, 0.12);
      fr.add(ledge);
      fr.position.set(x, 0, -D / 2 - t / 2);
      wall.add(fr);
    };
    for (const x of xs) addWindow(back, x);
    const baseMat = own(new THREE.MeshStandardMaterial({ color: 0x5a3a28, roughness: 0.6 }));
    const base = mesh(own(new THREE.BoxGeometry(W, 0.12, 0.03)), baseMat);
    base.position.set(0, 0.06, -D / 2 + 0.015);
    back.add(base);
    g.add(back);
    room.walls.push(back);

    // The sky outside: two painted backdrops, crossfaded between day and night.
    // Just wider than the window strip and close behind the wall: seen through
    // the glass, never around the room's edges.
    const skyL = deskStart - 0.3;
    const skyR = doorX - 0.6;
    const skyGeo = own(new THREE.PlaneGeometry(skyR - skyL, top - sill + 0.6));
    const skyMat = (day) =>
      own(new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: own(skyTexture(day)), transparent: true, fog: false, opacity: day ? 1 : 0 }));
    room.skyDay = new THREE.Mesh(skyGeo, skyMat(true));
    room.skyNight = new THREE.Mesh(skyGeo, skyMat(false));
    const skyX = (skyL + skyR) / 2;
    room.skyDay.position.set(skyX, (sill + top) / 2, -D / 2 - 0.4);
    room.skyNight.position.set(skyX, (sill + top) / 2, -D / 2 - 0.39);
    g.add(room.skyDay, room.skyNight);

    // Left wall: whiteboard and bookshelf.
    const left = new THREE.Group();
    left.userData.axis = 'x';
    left.userData.plane = -W / 2;
    const lw = mesh(own(new THREE.BoxGeometry(t, H, D + t)), wallMat());
    lw.position.set(-W / 2 - t / 2, H / 2, -t / 2);
    left.add(lw);
    const lbase = mesh(own(new THREE.BoxGeometry(0.03, 0.12, D)), baseMat);
    lbase.position.set(-W / 2 + 0.015, 0.06, 0);
    left.add(lbase);
    // Whiteboard: the real task board is drawn on it (drawWhiteboard).
    const wbTex = own(canvasTex(640, 400, () => {}));
    const wb = new THREE.Group();
    const wbFrame = mesh(rbox(2.5, 1.5, 0.06, 0.02), own(new THREE.MeshStandardMaterial({ color: 0xb8bcc4, roughness: 0.35, metalness: 0.8 })));
    const wbFace = new THREE.Mesh(
      own(new THREE.PlaneGeometry(2.38, 1.38)),
      own(new THREE.MeshPhysicalMaterial({ map: wbTex, roughness: 0.25, clearcoat: 0.6, clearcoatRoughness: 0.15 }))
    );
    wbFace.position.z = 0.035;
    wbFace.receiveShadow = true;
    wb.add(wbFrame, wbFace);
    wb.position.set(-W / 2 + 0.04, 1.75, -D / 2 + 2.2);
    wb.rotation.y = Math.PI / 2;
    left.add(wb);
    wbFace.userData.pick = BOARD;
    room.whiteboard = { tex: wbTex, sig: '', face: wbFace };
    room.shelves = [];
    for (let i = 0; i < SHELVES; i++) left.add(bookshelf(-W / 2 + 0.25, -D / 2 + 4.4 + i * 1.31, i));
    fillShelf();
    g.add(left);
    room.walls.push(left);

    back.add(buildDoor(doorX, D));

    // The neon sign over the windows: the office's name, lit at night.
    const signTex = own(canvasTex(1024, 160, () => {}));
    const signMat = own(
      new THREE.MeshStandardMaterial({ color: 0x000000, map: signTex, emissive: 0xffffff, emissiveMap: signTex, emissiveIntensity: 0.4, transparent: true, roughness: 0.5 })
    );
    const sign = new THREE.Mesh(own(new THREE.PlaneGeometry(4.2, 0.66)), signMat);
    sign.scale.setScalar(Math.min(1, span / 4.4));
    sign.position.set(deskStart + span / 2, 2.95, -D / 2 + 0.02);
    back.add(sign);
    room.sign = { tex: signTex, mat: signMat, text: '' };

    // A wall clock that tells the actual time.
    const clock = new THREE.Group();
    const face = mesh(cyl(0.32, 0.32, 0.05, 40), own(new THREE.MeshStandardMaterial({ color: 0xf5f2ea, roughness: 0.5 })));
    face.rotation.x = Math.PI / 2;
    const rim = mesh(cached(geoCache, 'clockrim', () => new THREE.TorusGeometry(0.32, 0.03, 12, 48)), own(new THREE.MeshStandardMaterial({ color: 0x222428, roughness: 0.3, metalness: 0.8 })));
    const handMat = own(new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.4, metalness: 0.3 }));
    const hourGeo = own(new THREE.RoundedBoxGeometry(0.03, 0.17, 0.01, 2, 0.005).translate(0, 0.07, 0));
    const minGeo = own(new THREE.RoundedBoxGeometry(0.02, 0.25, 0.01, 2, 0.005).translate(0, 0.11, 0));
    const hourHand = mesh(hourGeo, handMat);
    const minHand = mesh(minGeo, handMat);
    hourHand.position.z = minHand.position.z = 0.04;
    clock.add(face, rim, hourHand, minHand);
    clock.position.set(-W / 2 + 2.3, 2.55, -D / 2 + 0.05);
    back.add(clock);
    face.userData.pick = CLOCK;
    room.clock = { hour: hourHand, min: minHand, face, spin: 0 };

    // Under it, the plan's limits: the 5-hour session and the week.
    const limTex = own(canvasTex(640, 360, () => {}));
    const lim = new THREE.Group();
    const limFrame = mesh(rbox(1.86, 1.08, 0.05, 0.02), LIB.mat.bezel);
    const limMat = own(new THREE.MeshStandardMaterial({ color: 0x050608, emissive: 0xffffff, emissiveMap: limTex, emissiveIntensity: 0.95, roughness: 0.2 }));
    const limFace = new THREE.Mesh(own(new THREE.PlaneGeometry(1.78, 1.0)), limMat);
    limFace.position.z = 0.027;
    lim.add(limFrame, limFace);
    lim.position.set(-W / 2 + 2.3, 1.5, -D / 2 + 0.04);
    back.add(lim);
    limFace.userData.pick = LIMITS;
    room.limits = { tex: limTex, sig: '', face: limFace };

    const cooler = waterCooler();
    cooler.position.set(-W / 2 + COOLER, 0, -D / 2 + 0.24);
    g.add(cooler, contact(0.6, 0.6, -W / 2 + COOLER, -D / 2 + 0.24, 0.55));

    // Lounge and plants.
    g.add(lounge(-W / 2 + 2.1, D / 2 - 2.6));
    for (const [cx, cz, cs] of [[-W / 2 + 0.55, D / 2 - 0.55, 1], [W / 2 - 0.5, D / 2 - 0.5, 0.9], [-W / 2 + 0.55, -D / 2 + 0.6, 0.75]]) {
      g.add(contact(cs, cs, cx, cz, 0.6));
    }
    g.add(contact(0.9, 1.9, -W / 2 + 0.3, -D / 2 + 4.4, 0.6));
    g.add(plant(-W / 2 + 0.55, D / 2 - 0.55, 1.3, 31, own));
    g.add(plant(W / 2 - 0.5, D / 2 - 0.5, 1.1, 47, own));
    g.add(plant(-W / 2 + 0.55, -D / 2 + 0.6, 0.9, 53, own));

    // Dust in the sunbeams: one Points draw, drifting upward.
    room.dust = null;
    if (st.quality !== 'low') {
      const n = 260;
      const pos = new Float32Array(n * 3);
      const r = rng(99);
      for (let i = 0; i < n; i++) {
        pos[i * 3] = (r() - 0.5) * W;
        pos[i * 3 + 1] = 0.3 + r() * (H - 0.5);
        pos[i * 3 + 2] = (r() - 0.5) * D;
      }
      const geo = own(new THREE.BufferGeometry());
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const pm = own(
        new THREE.PointsMaterial({ size: 0.035, map: LIB.dot, color: 0xfff3d6, transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending })
      );
      room.dust = new THREE.Points(geo, pm);
      g.add(room.dust);
    }

    buildAnnexes(g, D, { t, sill, top, winW, addWindow, baseMat, wallMat });

    scene3.add(g);
    fitShadowCamera(W, D);
  }

  // ---- next door: the game room and the other squads' offices ---------------------
  // One floor, no walls between: people walk from one office to another. Part of
  // the room, so they are built and disposed of with it.
  const WING_NEON = { cursor: ['#9fd0ff', '#4a9dff'], opencode: ['#b6f2c4', '#3ecf74'], games: ['#ffd98a', '#ffb020'] };
  function neon(text, id, width) {
    const [ink, glow] = WING_NEON[id] || WING_NEON.cursor;
    const tex = own(
      canvasTex(1024, 160, (ctx, w, h) => {
        ctx.font = 'bold 92px -apple-system, "SF Pro Display", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.shadowColor = glow;
        ctx.shadowBlur = 14;
        ctx.fillStyle = ink;
        ctx.fillText(text.toUpperCase().slice(0, 22), w / 2, h / 2 + 4, w - 40);
      })
    );
    const mat = own(new THREE.MeshStandardMaterial({ color: 0x000000, map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.4, transparent: true, roughness: 0.5 }));
    const m = new THREE.Mesh(own(new THREE.PlaneGeometry(4.2, 0.66)), mat);
    m.scale.setScalar(Math.min(1, width / 4.4));
    room.neons.push(mat);
    return m;
  }
  function buildAnnexes(g, D, k) {
    room.neons = [];
    room.lamps = [];
    room.games = null;
    const c = st.campus;
    if (!c) return;
    const list = c.wings.map((w) => ({ ...w, floor: 0xb4bfd2, wall: 0xdfe5ec }));
    if (c.games) list.unshift({ id: 'games', name: tr('office.games'), ...c.games, floor: 0x8d7f9e, wall: 0x4b4466 });
    for (const a of list) {
      const x0 = a.x - a.W / 2;
      const x1 = a.x + a.W / 2;
      const tex = (src) => {
        const m = own(src.clone());
        m.repeat.set(a.W / 2.6, D / 2.6);
        return m;
      };
      const fw = LIB.floorWood;
      const floor = mesh(
        own(new THREE.PlaneGeometry(a.W, D)),
        own(new THREE.MeshPhysicalMaterial({ color: a.floor, map: tex(fw.map), normalMap: tex(fw.normal), roughnessMap: tex(fw.bump), roughness: 0.85 })),
        { cast: false }
      );
      floor.rotation.x = -Math.PI / 2;
      floor.position.x = a.x;
      const plinth = mesh(own(new THREE.RoundedBoxGeometry(a.W + 0.5, 0.5, D + 0.5, 3, 0.08)), std(0x1a1c22, 0.7, 0.1), { cast: false });
      plinth.position.set(a.x, -0.26, 0);
      const trim = mesh(own(new THREE.BoxGeometry(a.W + 0.52, 0.05, D + 0.52)), std(0xb5482c, 0.5, 0.2), { cast: false });
      trim.position.set(a.x, -0.04, 0);
      // Where one office ends and the next begins.
      const sill = mesh(own(new THREE.BoxGeometry(0.07, 0.012, D)), LIB.mat.metal, { cast: false });
      sill.position.set(x0, 0.004, 0);
      g.add(floor, plinth, trim, sill);

      const wall = new THREE.Group();
      wall.userData.axis = 'z';
      wall.userData.plane = -D / 2;
      const wm = k.wallMat();
      wm.color.setHex(a.wall);
      const piece = (l, r, lo, hi) => {
        if (r - l < 0.01) return;
        const m = mesh(own(new THREE.BoxGeometry(r - l, hi - lo, k.t)), wm);
        m.position.set((l + r) / 2, (lo + hi) / 2, -D / 2 - k.t / 2);
        wall.add(m);
      };
      if (a.id === 'games') piece(x0, x1, 0, H);
      else {
        const n = Math.max(1, Math.floor((a.W - 0.6) / 2.4));
        piece(x0, x1, 0, k.sill);
        piece(x0, x1, k.top, H);
        let from = x0;
        for (let i = 0; i < n; i++) {
          const wx = x0 + (a.W * (i + 0.5)) / n;
          piece(from, wx - k.winW / 2, k.sill, k.top);
          from = wx + k.winW / 2;
          k.addWindow(wall, wx);
        }
        piece(from, x1, k.sill, k.top);
        const sky = own(new THREE.PlaneGeometry(a.W - 0.3, k.top - k.sill + 0.6));
        [room.skyDay, room.skyNight].forEach((s, i) => {
          const m = new THREE.Mesh(sky, s.material);
          m.position.set(a.x, (k.sill + k.top) / 2, -D / 2 - 0.4 + i * 0.01);
          g.add(m);
        });
      }
      const skirting = mesh(own(new THREE.BoxGeometry(a.W, 0.12, 0.03)), k.baseMat);
      skirting.position.set(a.x, 0.06, -D / 2 + 0.015);
      wall.add(skirting);
      const sign = neon(a.name, a.id, a.W - 0.5);
      sign.position.set(a.x, 2.95, -D / 2 + 0.02);
      wall.add(sign);
      g.add(wall);
      room.walls.push(wall);
      const lamp = new THREE.PointLight(a.id === 'games' ? 0xffb98a : 0xffd29a, 0, 14, 1.6);
      lamp.position.set(a.x, 2.9, 0);
      g.add(lamp);
      room.lamps.push(lamp);
      if (a.id === 'games') furnishGames(g, wall, a, D);
      else {
        g.add(contact(0.8, 0.8, x1 - 0.5, D / 2 - 0.5, 0.6), plant(x1 - 0.5, D / 2 - 0.5, 1.0, Math.floor(L.hash(a.id) * 90), own));
        room.plants.push({ x: x1 - 0.5, z: D / 2 - 0.5, w: 0.6, d: 0.6 });
      }
    }
  }

  // The table with a real four-in-a-row on it, a sofa under the screen that shows
  // the match, and a rug.
  const CELL = 0.075;
  const SQUARE = 0.082; // of the Reversi board
  const TABLE_Z = 0.7;
  const PLAYER_X = 0.72; // from the table's centre to each chair
  const DISC = [0, 0xf2b632, 0xe2523d];
  const discMat = (who) => cached(matCache, 'disc:' + who, () => new THREE.MeshStandardMaterial({ color: DISC[who], roughness: 0.35, emissive: DISC[who], emissiveIntensity: 0.12 }));
  function furnishGames(g, wall, a, D) {
    const rug = mesh(own(new THREE.CircleGeometry(1.75, 48)), own(new THREE.MeshStandardMaterial({ color: 0x31557d, roughness: 1, normalMap: LIB.fabric })), { cast: false });
    rug.rotation.x = -Math.PI / 2;
    rug.position.set(a.x, 0.006, TABLE_Z);
    const table = new THREE.Group();
    const topM = mesh(cyl(0.44, 0.44, 0.035, 40), LIB.mat.desk);
    topM.position.y = 0.718;
    const pole = mesh(cyl(0.045, 0.045, 0.7, 16), LIB.mat.darkMetal);
    pole.position.y = 0.35;
    const foot = mesh(cyl(0.26, 0.28, 0.03, 28), LIB.mat.darkMetal);
    foot.position.y = 0.015;
    table.add(topM, pole, foot);
    table.position.set(a.x, 0, TABLE_Z);
    // The rack: two sheets with holes and the discs between them.
    const rack = new THREE.Group();
    const bw = P.COLS * CELL + 0.03;
    const bh = P.ROWS * CELL + 0.03;
    const sheetTex = own(
      canvasTex(512, Math.round((512 * bh) / bw), (ctx, w, h) => {
        ctx.fillStyle = '#2f62d8';
        ctx.fillRect(0, 0, w, h);
        ctx.globalCompositeOperation = 'destination-out';
        const px = w / bw;
        for (let r = 0; r < P.ROWS; r++) {
          for (let c = 0; c < P.COLS; c++) {
            ctx.beginPath();
            ctx.arc((0.015 + (c + 0.5) * CELL) * px, (0.015 + (r + 0.5) * CELL) * px, 0.03 * px, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      })
    );
    const sheetMat = own(new THREE.MeshStandardMaterial({ map: sheetTex, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.4 }));
    for (const z of [-0.014, 0.014]) {
      const m = mesh(own(new THREE.PlaneGeometry(bw, bh)), sheetMat);
      m.position.set(0, bh / 2, z);
      rack.add(m);
    }
    for (const x of [-bw / 2, bw / 2]) {
      const post = mesh(rbox(0.02, bh + 0.03, 0.09, 0.006), std(0x234aa8, 0.4, 0));
      post.position.set(x, bh / 2, 0);
      rack.add(post);
    }
    const discs = new THREE.Group();
    rack.add(discs);
    // The other game: a flat board, brought out when it is its turn.
    const flat = new THREE.Group();
    const size = P.SIDE * SQUARE;
    const feltTex = own(
      canvasTex(384, 384, (ctx, w, h) => {
        ctx.fillStyle = '#1f7a4d';
        ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = '#0f4a2d';
        ctx.lineWidth = 5;
        for (let i = 0; i <= P.SIDE; i++) {
          const p = (i * w) / P.SIDE;
          ctx.beginPath();
          ctx.moveTo(p, 0);
          ctx.lineTo(p, h);
          ctx.moveTo(0, p);
          ctx.lineTo(w, p);
          ctx.stroke();
        }
      })
    );
    const felt = mesh(own(new THREE.PlaneGeometry(size, size)), own(new THREE.MeshStandardMaterial({ map: feltTex, roughness: 0.9 })));
    felt.rotation.x = -Math.PI / 2;
    felt.position.y = 0.0215;
    const frame = mesh(rbox(size + 0.04, 0.02, size + 0.04, 0.006), std(0x3a2418, 0.6, 0));
    frame.position.y = 0.01;
    const chips = new THREE.Group();
    flat.add(frame, felt, chips);
    flat.position.y = 0.737;
    flat.visible = false;
    table.add(flat);
    rack.rotation.y = Math.PI / 2; // each player has a side of it
    rack.position.y = 0.737;
    table.add(rack);
    g.add(rug, contact(1.5, 1.5, a.x, TABLE_Z, 0.5), table);
    for (const s of [-1, 1]) {
      const stool = buildStool();
      stool.position.set(a.x + s * PLAYER_X, 0, TABLE_Z);
      g.add(stool);
    }
    const sofaZ = -D / 2 + 0.78;
    const sofa = buildSofa(std(0x2f6f73, 0.95, 0, { normalMap: LIB.fabric }), 0xf2b632);
    sofa.rotation.y = Math.PI;
    sofa.position.set(a.x, 0, sofaZ);
    g.add(contact(3.1, 1.6, a.x, sofaZ, 0.6), sofa);

    const tex = own(canvasTex(640, 360, () => {}));
    const tv = new THREE.Group();
    const face = new THREE.Mesh(own(new THREE.PlaneGeometry(1.86, 1.05)), own(new THREE.MeshStandardMaterial({ color: 0x050608, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.95, roughness: 0.2 })));
    face.position.z = 0.027;
    tv.add(mesh(rbox(1.94, 1.13, 0.05, 0.02), LIB.mat.bezel), face);
    tv.position.set(a.x, 1.95, -D / 2 + 0.04);
    wall.add(tv);
    const px = a.x + a.W / 2 - 0.55;
    g.add(contact(0.8, 0.8, px, -D / 2 + 0.6, 0.6), plant(px, -D / 2 + 0.6, 1.2, 71, own));
    room.plants.push(
      { x: px, z: -D / 2 + 0.6, w: 0.5, d: 0.5 },
      { x: a.x, z: sofaZ, w: 2.5, d: 0.9 },
      { x: a.x, z: TABLE_Z, w: 0.8, d: 0.8 },
      { x: a.x - PLAYER_X, z: TABLE_Z, w: 0.36, d: 0.36 },
      { x: a.x + PLAYER_X, z: TABLE_Z, w: 0.36, d: 0.36 }
    );
    room.games = { x: a.x, sofaZ, discs, rack, flat, chips, tex };
    drawTv(null);
  }

  function skyTexture(day) {
    return canvasTex(1024, 512, (ctx, w, h) => {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      if (day) {
        g.addColorStop(0, '#5ea4e8');
        g.addColorStop(0.6, '#a9d3f5');
        g.addColorStop(1, '#e8f3fb');
      } else {
        g.addColorStop(0, '#050816');
        g.addColorStop(0.6, '#101a3a');
        g.addColorStop(1, '#1d2550');
      }
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      const r = rng(day ? 5 : 6);
      if (day) {
        for (let i = 0; i < 9; i++) {
          const cx = r() * w;
          const cy = 40 + r() * 160;
          ctx.fillStyle = 'rgba(255,255,255,0.8)';
          for (let k = 0; k < 6; k++) {
            ctx.beginPath();
            ctx.ellipse(cx + (r() - 0.5) * 90, cy + (r() - 0.5) * 18, 30 + r() * 40, 14 + r() * 12, 0, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      } else {
        for (let i = 0; i < 260; i++) {
          ctx.fillStyle = `rgba(255,255,255,${0.3 + r() * 0.7})`;
          ctx.fillRect(r() * w, r() * h * 0.6, 1.5, 1.5);
        }
        ctx.fillStyle = '#fff6d8';
        ctx.beginPath();
        ctx.arc(w * 0.78, 90, 34, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#101a3a';
        ctx.beginPath();
        ctx.arc(w * 0.78 + 14, 82, 30, 0, Math.PI * 2);
        ctx.fill();
      }
      let x = 0;
      while (x < w) {
        const bw = 30 + r() * 70;
        const bh = 60 + r() * 190;
        ctx.fillStyle = day ? `rgba(120,140,165,${0.55 + r() * 0.3})` : '#0a0f22';
        ctx.fillRect(x, h - bh, bw, bh);
        if (!day) {
          for (let wy = h - bh + 8; wy < h - 6; wy += 12) {
            for (let wx = x + 5; wx < x + bw - 6; wx += 10) {
              if (r() > 0.62) {
                ctx.fillStyle = r() > 0.5 ? '#ffd27a' : '#9fd0ff';
                ctx.fillRect(wx, wy, 4, 6);
              }
            }
          }
        }
        x += bw + 4;
      }
    });
  }

  // The way in and out: it swings open for whoever comes near, and clicking it
  // hires someone.
  const DOOR_IN = 1.0; // from the right wall
  function buildDoor(x, D) {
    const g = new THREE.Group();
    const frame = std(0x3a2a20, 0.55, 0.05);
    for (const [w, h, px, py] of [[0.08, 2.19, -0.5, 1.095], [0.08, 2.19, 0.5, 1.095], [1.08, 0.08, 0, 2.17]]) {
      const m = mesh(rbox(w, h, 0.28, 0.012), frame);
      m.position.set(px, py, -0.11);
      g.add(m);
    }
    // The hallway behind: dark, so the opening reads as depth.
    const hall = new THREE.Mesh(own(new THREE.PlaneGeometry(0.96, 2.13)), own(new THREE.MeshBasicMaterial({ color: 0x14161c })));
    hall.position.set(0, 1.065, -0.6);
    const hallFloor = mesh(own(new THREE.PlaneGeometry(0.96, 0.6)), std(0x2b2622, 0.9, 0), { cast: false });
    hallFloor.rotation.x = -Math.PI / 2;
    hallFloor.position.set(0, 0.004, -0.3);
    g.add(hall, hallFloor);
    const leaf = new THREE.Group();
    const slab = mesh(rbox(0.9, 2.1, 0.045, 0.012), std(0x7a4a2c, 0.5, 0.02));
    slab.position.set(0.45, 1.055, 0);
    const pane = new THREE.Mesh(rbox(0.5, 0.8, 0.05, 0.01), LIB.mat.glass);
    pane.position.set(0.45, 1.5, 0);
    const knob = mesh(sphere(0.032, 16, 12), std(0xc9a14a, 0.25, 0.95));
    knob.position.set(0.81, 1.02, 0.05);
    leaf.add(slab, pane, knob);
    leaf.position.set(-0.46, 0, -0.03);
    g.add(leaf);
    const hit = new THREE.Mesh(own(new THREE.BoxGeometry(1, 2.15, 0.2)), cached(matCache, 'hitmat', () => new THREE.MeshBasicMaterial({ visible: false })));
    hit.position.y = 1.07;
    hit.userData.pick = DOOR;
    g.add(hit);
    g.position.set(x, 0, -D / 2);
    room.door = { leaf, hit, open: 0 };
    return g;
  }
  const door = () => ({ x: room.W / 2 - DOOR_IN, z: -room.D / 2 + 0.55 });
  const outside = () => ({ x: room.W / 2 - DOOR_IN, z: -room.D / 2 - 0.35 });
  function updateDoor(dt) {
    if (!room.door) return;
    const d = door();
    let near = false;
    const check = (h) => {
      if (h && h.state === 'up' && Math.hypot(h.pos.x - d.x, h.pos.z - d.z) < 1.3) near = true;
    };
    for (const s of stations.values()) {
      check(s.human);
      for (const h of s.helpers.values()) check(h.human);
    }
    for (const o of leavers) check(o.h);
    if (courier) check(courier.h);
    room.door.open = damp(room.door.open, near ? 1 : 0, near ? 7 : 3, dt);
    room.door.leaf.rotation.y = -room.door.open * 1.75; // swings into the room
  }

  const COOLER = 3.72; // from the left wall: between the limits and the first window
  function waterCooler() {
    const g = new THREE.Group();
    const white = std(0xe9ecef, 0.35, 0.05);
    const body = mesh(rbox(0.32, 0.98, 0.32, 0.03), white);
    body.position.y = 0.49;
    const bay = mesh(rbox(0.22, 0.2, 0.02, 0.01), LIB.mat.plasticDark);
    bay.position.set(0, 0.78, 0.155);
    const tray = mesh(rbox(0.2, 0.015, 0.09, 0.005), LIB.mat.metal);
    tray.position.set(0, 0.69, 0.19);
    g.add(body, bay, tray);
    [[-0.05, 0x3f86d8], [0.05, 0xd8573d]].forEach(([x, c]) => {
      const tap = mesh(rbox(0.026, 0.04, 0.05, 0.008), std(c, 0.4, 0.1));
      tap.position.set(x, 0.855, 0.18);
      g.add(tap);
    });
    const water = own(new THREE.MeshPhysicalMaterial({ color: 0x8cc8ee, transparent: true, opacity: 0.5, roughness: 0.05, clearcoat: 1, depthWrite: false }));
    const jug = new THREE.Mesh(cyl(0.135, 0.135, 0.3, 28), water);
    jug.position.y = 1.19;
    const neck = new THREE.Mesh(cyl(0.135, 0.05, 0.07, 28), water);
    neck.position.y = 1.005;
    const cap = mesh(cyl(0.12, 0.135, 0.03, 28), water, { cast: false });
    cap.position.y = 1.355;
    g.add(jug, neck, cap);
    return g;
  }
  // One book per memory. A full bookcase gets another beside it, up to three.
  const SHELVES = 3;
  function fillShelf() {
    if (!room.shelves || !room.shelves.length) return;
    let n = st.memories ? st.memories.reduce((a, s) => a + s.items.length + (s.more || 0), 0) : room.shelves[0].max;
    room.shelves.forEach((u, i) => {
      u.group.visible = i === 0 || n > 0;
      u.books.count = Math.min(u.max, n);
      n = Math.max(0, n - u.max);
    });
  }
  const shelvesUp = () => (room.shelves || []).filter((u) => u.group.visible).length || 1;
  function bookshelf(x, z, index) {
    const g = new THREE.Group();
    const wood = own(new THREE.MeshStandardMaterial({ color: 0x6b4a33, roughness: 0.6 }));
    for (const pz of [-0.62, 0.62]) {
      const m = mesh(rbox(0.36, 2.1, 0.04, 0.012), wood);
      m.position.set(0, 1.05, pz);
      g.add(m);
    }
    const shelfY = [0.05, 0.55, 1.05, 1.55, 2.08];
    for (const y of shelfY) {
      const m = mesh(rbox(0.36, 0.035, 1.28, 0.01), wood);
      m.position.set(0, y, 0);
      g.add(m);
    }
    const backP = mesh(rbox(0.02, 2.1, 1.28, 0.005), wood);
    backP.position.set(-0.17, 1.05, 0);
    g.add(backP);
    // Books: one InstancedMesh — every book its own height, thickness, colour.
    const count = 64;
    const books = new THREE.InstancedMesh(rbox(1, 1, 1, 0.04, 2), own(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.75 })), count);
    books.castShadow = true;
    books.receiveShadow = true;
    const r = rng(77 + (index || 0) * 13);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const axis = new THREE.Vector3(1, 0, 0);
    const palette = [0x9c3b2a, 0x2f5a8a, 0x3f7a4f, 0xc8963e, 0x5b3f78, 0x2a2d33, 0xd9d2c5, 0x8a2f4a];
    const col = new THREE.Color();
    let i = 0;
    for (let s = 0; s < 4 && i < count; s++) {
      let zc = -0.58;
      while (zc < 0.56 && i < count) {
        const th = 0.035 + r() * 0.035;
        const hh = 0.28 + r() * 0.14;
        q.setFromAxisAngle(axis, r() > 0.9 ? 0.2 : 0);
        m4.compose(new THREE.Vector3(0, shelfY[s] + 0.02 + hh / 2, zc + th / 2), q, new THREE.Vector3(0.24, hh, th));
        books.setMatrixAt(i, m4);
        books.setColorAt(i, col.setHex(palette[Math.floor(r() * palette.length)]));
        zc += th + 0.004 + (r() > 0.85 ? 0.06 : 0);
        i++;
      }
    }
    const shelfHit = new THREE.Mesh(own(new THREE.BoxGeometry(0.5, 2.15, 1.35)), cached(matCache, 'hitmat', () => new THREE.MeshBasicMaterial({ visible: false })));
    shelfHit.position.y = 1.07;
    shelfHit.userData.pick = SHELF;
    g.add(shelfHit);
    room.shelves.push({ group: g, books, max: i, hit: shelfHit });
    books.instanceMatrix.needsUpdate = true;
    if (books.instanceColor) books.instanceColor.needsUpdate = true;
    own(books);
    g.add(books);
    g.position.set(x, 0, z);
    return g;
  }

  // `track` receives the per-plant InstancedMesh so whoever owns the plant (the
  // room, or one desk) disposes it.
  function plant(x, z, scale, seed, track) {
    const g = new THREE.Group();
    const pot = mesh(cyl(0.2, 0.15, 0.36, 24), LIB.mat.pot);
    pot.position.y = 0.18;
    const soil = mesh(cyl(0.18, 0.18, 0.02, 20), LIB.mat.soil);
    soil.position.y = 0.35;
    g.add(pot, soil);
    const n = 26;
    const leaves = new THREE.InstancedMesh(cached(geoCache, 'leaf', () => new THREE.IcosahedronGeometry(1, 1)), LIB.mat.leaf, n);
    leaves.castShadow = true;
    leaves.receiveShadow = true;
    const r = rng(seed);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const col = new THREE.Color();
    for (let i = 0; i < n; i++) {
      const a = r() * Math.PI * 2;
      const up = 0.45 + r() * 0.75;
      const out = 0.06 + r() * 0.22;
      e.set((r() - 0.5) * 0.9, a, 0.6 + r() * 0.5);
      q.setFromEuler(e);
      m4.compose(new THREE.Vector3(Math.cos(a) * out, up, Math.sin(a) * out), q, new THREE.Vector3(0.05, 0.2 + r() * 0.08, 0.11));
      leaves.setMatrixAt(i, m4);
      leaves.setColorAt(i, col.setHSL(0.3 + r() * 0.06, 0.45, 0.3 + r() * 0.14));
    }
    leaves.instanceMatrix.needsUpdate = true;
    if (leaves.instanceColor) leaves.instanceColor.needsUpdate = true;
    if (track) track(leaves);
    g.add(leaves);
    g.position.set(x, 0, z);
    g.scale.setScalar(scale);
    return g;
  }

  function buildSofa(sm, cushion) {
    const sofa = new THREE.Group();
    const seat = mesh(rbox(2.1, 0.32, 0.82, 0.1), sm);
    seat.position.set(0, 0.3, 0);
    const backr = mesh(rbox(2.1, 0.6, 0.24, 0.1), sm);
    backr.position.set(0, 0.62, 0.33);
    const armL = mesh(rbox(0.24, 0.52, 0.86, 0.09), sm);
    armL.position.set(-1.05, 0.4, 0);
    const armR = mesh(rbox(0.24, 0.52, 0.86, 0.09), sm);
    armR.position.set(1.05, 0.4, 0);
    const c1 = mesh(rbox(0.92, 0.14, 0.62, 0.06), sm);
    c1.position.set(-0.47, 0.5, -0.06);
    const c2 = mesh(rbox(0.92, 0.14, 0.62, 0.06), sm);
    c2.position.set(0.47, 0.5, -0.06);
    const pillow = mesh(rbox(0.42, 0.36, 0.12, 0.08), std(cushion, 0.95, 0));
    pillow.position.set(-0.7, 0.72, 0.15);
    pillow.rotation.z = 0.2;
    sofa.add(seat, backr, armL, armR, c1, c2, pillow);
    return sofa;
  }
  function lounge(x, z) {
    const g = new THREE.Group();
    const rugTex = own(
      canvasTex(512, 512, (ctx, w, h) => {
        ctx.fillStyle = '#7a2e2a';
        ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = '#e8d6b8';
        ctx.lineWidth = 14;
        ctx.strokeRect(26, 26, w - 52, h - 52);
        ctx.lineWidth = 4;
        ctx.strokeRect(52, 52, w - 104, h - 104);
        ctx.fillStyle = 'rgba(232,214,184,0.18)';
        for (let i = 0; i < 6; i++) {
          ctx.beginPath();
          ctx.arc(w / 2, h / 2, 40 + i * 28, 0, Math.PI * 2);
          ctx.fill();
        }
      })
    );
    const rug = mesh(own(new THREE.PlaneGeometry(3.2, 2.4)), own(new THREE.MeshStandardMaterial({ map: rugTex, roughness: 1, normalMap: LIB.fabric })), { cast: false });
    rug.rotation.x = -Math.PI / 2;
    rug.position.y = 0.006;
    g.add(rug);
    const sofa = buildSofa(LIB.mat.sofa, 0xe2a23b);
    sofa.position.set(0, 0, 0.9);
    g.add(contact(3.1, 1.6, 0, 0.9, 0.6), contact(1.6, 1.0, 0, -0.72, 0.35), contact(0.7, 0.7, 1.4, 1.0, 0.5));
    g.add(sofa);
    const table = new THREE.Group();
    const ttop = mesh(rbox(1.1, 0.05, 0.6, 0.02), LIB.mat.desk);
    ttop.position.y = 0.42;
    table.add(ttop);
    for (const [lx, lz] of [[-0.48, -0.24], [0.48, -0.24], [-0.48, 0.24], [0.48, 0.24]]) {
      const leg = mesh(cyl(0.02, 0.02, 0.4, 10), LIB.mat.darkMetal);
      leg.position.set(lx, 0.2, lz);
      table.add(leg);
    }
    const book = mesh(rbox(0.3, 0.04, 0.22, 0.01), std(0x2f5a8a, 0.7, 0));
    book.position.set(-0.2, 0.47, 0);
    const cup = mug();
    cup.position.set(0.25, 0.445, 0.05);
    table.add(book, cup);
    table.position.set(0, 0, -0.72); // room for knees, and to walk in front of the sofa
    g.add(table);
    const fl = new THREE.Group();
    const flBase = mesh(cyl(0.18, 0.2, 0.04, 24), LIB.mat.darkMetal);
    const flPole = mesh(cyl(0.015, 0.015, 1.6, 10), LIB.mat.metal);
    flPole.position.y = 0.82;
    const flShade = mesh(cyl(0.12, 0.24, 0.3, 24), std(0xf1e3c8, 0.8, 0));
    flShade.position.y = 1.65;
    const flBulb = new THREE.Mesh(sphere(0.06), LIB.mat.bulb);
    flBulb.position.y = 1.47;
    fl.add(flBase, flPole, flShade, flBulb);
    fl.position.set(1.4, 0, 1.0);
    g.add(fl);
    g.position.set(x, 0, z);
    const lampHit = new THREE.Mesh(own(new THREE.CylinderGeometry(0.22, 0.12, 1.7, 10)), cached(matCache, 'hitmat', () => new THREE.MeshBasicMaterial({ visible: false })));
    lampHit.position.set(1.4, 0.85, 1.0);
    lampHit.userData.pick = LAMP;
    g.add(lampHit);
    room.lamp = lampHit;
    return g;
  }

  function mug() {
    const g = new THREE.Group();
    const body = mesh(cyl(0.04, 0.035, 0.09, 18), LIB.mat.mug);
    body.position.y = 0.045;
    const handle = mesh(cached(geoCache, 'mughandle', () => new THREE.TorusGeometry(0.025, 0.007, 8, 16)), LIB.mat.mug);
    handle.position.set(0.045, 0.05, 0);
    const coffee = new THREE.Mesh(cyl(0.035, 0.035, 0.005, 16), std(0x3b2414, 0.2, 0));
    coffee.position.y = 0.086;
    g.add(body, handle, coffee);
    return g;
  }

  // The orthographic shadow camera hugs the room: too large and the shadows go
  // soft and blocky, too small and they are cut off at the edges.
  function fitShadowCamera(W, D) {
    const sun = lights.sun;
    const all = st.campus ? st.campus.W : W;
    const cx = st.campus ? st.campus.cx : 0;
    const half = Math.max(all, D) * 0.62 + 2;
    const c = sun.shadow.camera;
    c.left = -half;
    c.right = half;
    c.top = half;
    c.bottom = -half;
    c.near = 1;
    c.far = 60;
    c.updateProjectionMatrix();
    sun.position.set(cx + W * 0.18, 11, -D / 2 - 9);
    sun.target.position.set(cx, 0, D * 0.05);
    sun.target.updateMatrixWorld();
  }

  // ============================================================== lights =====
  function buildLights() {
    const sun = new THREE.DirectionalLight(0xfff0d8, 3.2);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.025;
    sun.shadow.radius = 3;
    scene3.add(sun, sun.target);
    const hemi = new THREE.HemisphereLight(0xcfe3ff, 0x5a4636, 0.5);
    scene3.add(hemi);
    // Night key: warm interior light from above the desks.
    const interior = new THREE.PointLight(0xffd29a, 0, 30, 1.6);
    interior.position.set(0, 3.0, 0);
    scene3.add(interior);
    Object.assign(lights, { sun, hemi, interior });
  }

  // Live calibration (the G panel). Every value is the baseline the day/night
  // curve is built on, so tuning keeps the dusk transition working: exposure
  // and the bloom pair are absolute; light, environment and fog are gains.
  const TUNE_DEFAULT = {
    exposure: 1.0,
    sun: 1.0,
    env: 1.0,
    fog: 1.0,
    bloomStrength: 0.35,
    bloomThreshold: 0.85,
    bloomRadius: 0.4,
  };
  const tune = Object.assign({}, TUNE_DEFAULT);
  let gui = null;
  function buildTuning() {
    if (gui || !THREE.GUI || !renderer) return;
    {
      gui = new THREE.GUI({ title: tr('office.tune.title'), autoPlace: false, width: 260 });
      gui.domElement.classList.add('tune');
      document.getElementById('mc').appendChild(gui.domElement);
      gui.add(tune, 'exposure', 0.3, 2.5, 0.01).name(tr('office.tune.exposure'));
      gui.add(tune, 'sun', 0, 3, 0.01).name(tr('office.tune.sun'));
      gui.add(tune, 'env', 0, 3, 0.01).name(tr('office.tune.env'));
      gui.add(tune, 'fog', 0, 4, 0.01).name(tr('office.tune.fog'));
      const b = gui.addFolder(tr('office.tune.bloom'));
      b.add(tune, 'bloomStrength', 0, 2, 0.01).name(tr('office.tune.strength'));
      b.add(tune, 'bloomThreshold', 0, 1, 0.005).name(tr('office.tune.threshold'));
      b.add(tune, 'bloomRadius', 0, 1, 0.01).name(tr('office.tune.radius'));
      gui.add({ reset: () => { Object.assign(tune, TUNE_DEFAULT); gui.controllersRecursive().forEach((c) => c.updateDisplay()); } }, 'reset').name(tr('office.tune.reset'));
      gui.hide(); // out of the way of the conversation until G asks for it
    }
  }
  function toggleTuning() {
    if (!gui) return buildTuning();
    gui.show(gui._hidden);
    gui.open();
  }

  // 0 = night, 1 = day; eased so the toggle is a dusk, not a light switch.
  const sky = { k: st.day ? 1 : 0 };
  const C = {
    bgNight: new THREE.Color(0x0b1020),
    bgDay: new THREE.Color(0x8fa6bd),
    moon: new THREE.Color(0x9db4ff),
    sun: new THREE.Color(0xfff0d8),
  };
  // ---- easter eggs ---------------------------------------------------------------
  // Nothing here touches a session. Some pet, a clock with a temper, a lamp that
  // works, Friday evenings, and an old code from the arcades.
  function strokePet(id) {
    const at = id.indexOf(':');
    const s = stations.get(id.slice(at + 1));
    const p = s && s.pets && s.pets.get(id.slice(0, at));
    if (!p || !p.root) return;
    burstAt(p.root.position.clone().setY(0.6), 0xff6f91, 12);
    if (!st.calm) p.lap(route);
  }
  let pokes = 0;
  let pokedAt = 0;
  function pokeClock() {
    pokes = Date.now() - pokedAt < 1500 ? pokes + 1 : 1;
    pokedAt = Date.now();
    if (pokes < 5) return;
    pokes = 0;
    if (!st.calm) room.clock.spin = 1;
    flash(tr('office.egg.clock'));
  }
  const CODE = 'ArrowUp ArrowUp ArrowDown ArrowDown ArrowLeft ArrowRight ArrowLeft ArrowRight b a';
  let typed = [];
  function codeKey(key) {
    typed = typed.concat(key.length === 1 ? key.toLowerCase() : key).slice(-10);
    if (typed.join(' ') !== CODE) return false;
    typed = [];
    startParty();
    return true;
  }
  let partyEnd = 0;
  function startParty() {
    if (st.panel) openPanel(st.panel);
    focus(null);
    frameAll(false);
    flash(tr('office.egg.party'));
    if (st.calm || !scene3) return;
    partyEnd = Date.now() + 14000;
    // Whoever can leave the desk gets up and waves.
    for (const s of stations.values()) {
      sendTo(s, spot(s, { x: 0.3, z: 1.7 }), { face: { x: camera.position.x, z: camera.position.z }, act: 'wave', stay: 9 });
    }
  }
  const partyC = new THREE.Color();
  let partyBeat = 0;
  function updateParty(dt, t) {
    const on = Date.now() < partyEnd;
    if (!on) return void lights.interior.color.setHex(0xffd29a);
    // Slow colour turns, never a strobe.
    lights.interior.color.copy(partyC.setHSL((t * 0.12) % 1, 0.85, 0.6));
    lights.interior.intensity = 11;
    lights.sun.intensity *= 0.35;
    partyBeat -= dt;
    if (partyBeat > 0) return;
    partyBeat = 0.5;
    const W = room.W - 3;
    burstAt(new THREE.Vector3((Math.random() - 0.5) * W, 2.4, (Math.random() - 0.5) * (room.D - 3)), partyC.setHSL(Math.random(), 0.9, 0.6).getHex(), 14);
  }

  function updateDayNight(dt) {
    sky.k = damp(sky.k, st.day ? 1 : 0, 2.2, dt);
    const k = sky.k;
    const n = 1 - k;
    scene3.background.copy(C.bgNight).lerp(C.bgDay, k);
    scene3.fog.color.copy(scene3.background);
    // Daylight is the strong key; the fog thins out by day (clear air) and
    // closes in a little at night, always in the background's colour.
    scene3.fog.density = (0.016 - 0.009 * k) * tune.fog;
    lights.sun.intensity = (0.35 + 1.9 * k) * tune.sun;
    lights.sun.color.copy(C.moon).lerp(C.sun, k);
    lights.hemi.intensity = 0.12 + 0.28 * k;
    lights.interior.intensity = 7 * n;
    scene3.environmentIntensity = (0.28 + 0.27 * k) * tune.env;
    renderer.toneMappingExposure = tune.exposure * (1 - 0.05 * k);
    LIB.mat.bulb.emissiveIntensity = 0.3 + 3.2 * n;
    if (room.skyDay) {
      room.skyDay.material.opacity = k;
      room.skyNight.material.opacity = n;
    }
    if (room.sign) room.sign.mat.emissiveIntensity = 0.55 + 0.6 * n;
    for (const m of room.neons) m.emissiveIntensity = 0.55 + 0.6 * n;
    for (const l of room.lamps) l.intensity = 6 * n;
    if (room.dust) room.dust.material.opacity = 0.55 * k;
    if (bloom) {
      // Only emissives bloom (screens, bulbs, the sign): the threshold keeps lit
      // walls out. Full strength at night; by day a third of it, a notch higher.
      bloom.strength = tune.bloomStrength * (0.35 + 0.65 * n);
      bloom.threshold = Math.min(1, tune.bloomThreshold + 0.1 * k);
      bloom.radius = tune.bloomRadius;
    }
  }

  // ========================================================= the stations ====
  const stations = new Map(); // key -> station
  const tmpV = new THREE.Vector3();

  function screenCanvas() {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 320;
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = maxAniso || 4;
    return { c, ctx: c.getContext('2d'), tex: t };
  }

  // The context, as sand: what is left sits in the top bulb, what was used piles
  // up below. Cones scale by the cube root, so the volume is the real fraction.
  function buildHourglass(owned) {
    const g = new THREE.Group();
    const wood = std(0x6b3f26, 0.45, 0.05);
    for (const y of [0.012, 0.268]) {
      const m = mesh(cyl(0.068, 0.072, 0.022, 28), wood);
      m.position.y = y;
      g.add(m);
    }
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + 0.5;
      const m = mesh(cyl(0.006, 0.006, 0.25, 8), std(0xb98a3a, 0.3, 0.9));
      m.position.set(Math.sin(a) * 0.058, 0.14, Math.cos(a) * 0.058);
      g.add(m);
    }
    const glassGeo = cached(geoCache, 'hourglass', () => {
      const pts = [];
      for (let i = 0; i <= 24; i++) {
        const y = -0.115 + (0.23 * i) / 24;
        pts.push(new THREE.Vector2(0.006 + 0.046 * Math.pow(Math.abs(y) / 0.115, 0.75), y));
      }
      return new THREE.LatheGeometry(pts, 28);
    });
    const glass = new THREE.Mesh(
      glassGeo,
      cached(matCache, 'hourglass', () => new THREE.MeshPhysicalMaterial({ color: 0xffffff, transparent: true, opacity: 0.22, roughness: 0.04, metalness: 0, clearcoat: 1, side: THREE.DoubleSide, depthWrite: false }))
    );
    glass.position.y = 0.14;
    glass.renderOrder = 2;
    const mat = new THREE.MeshStandardMaterial({ color: 0xe0b060, emissive: 0xe0b060, emissiveIntensity: 0.25, roughness: 0.95 });
    owned.push(mat);
    // Apex at the origin, opening upward / base at the origin, rising to a point.
    const topGeo = cached(geoCache, 'sandtop', () => new THREE.ConeGeometry(0.044, 0.1, 24).rotateX(Math.PI).translate(0, 0.05, 0));
    const botGeo = cached(geoCache, 'sandbot', () => new THREE.ConeGeometry(0.046, 0.09, 24).translate(0, 0.045, 0));
    const top = new THREE.Mesh(topGeo, mat);
    top.position.y = 0.146;
    const bot = new THREE.Mesh(botGeo, mat);
    bot.position.y = 0.027;
    const stream = new THREE.Mesh(cyl(0.0022, 0.0022, 0.11, 6), mat);
    stream.position.y = 0.085;
    g.add(top, bot, stream, glass);
    g.scale.setScalar(1.25);
    return { group: g, top, bot, stream, mat, used: -1, pct: -1, flip: 0 };
  }
  function updateHourglass(hg, d, busy, dt) {
    const pct = d && d.window ? d.pct : 0;
    // The context shrank: it was compacted or cleared, and the glass is turned.
    if (hg.pct >= 0 && hg.pct - pct > 20) hg.flip = 1;
    hg.pct = pct;
    const used = pct / 100;
    hg.used = hg.used < 0 ? used : damp(hg.used, used, 2, dt);
    const cone = (m, x) => {
      m.visible = x > 0.004;
      m.scale.setScalar(Math.max(0.05, Math.cbrt(x)));
    };
    cone(hg.top, 1 - hg.used);
    cone(hg.bot, hg.used);
    hg.stream.visible = busy && hg.used < 0.995;
    hg.mat.color.setHex(pct >= 85 ? 0xff5d4a : pct >= 60 ? 0xf0a03c : 0xe3c07a);
    hg.mat.emissive.copy(hg.mat.color);
    hg.flip = Math.max(0, hg.flip - dt / 0.9);
    const e = hg.flip * hg.flip * (3 - 2 * hg.flip);
    hg.group.rotation.z = st.calm ? 0 : e * Math.PI;
    hg.group.position.y = 0.78 + (st.calm ? 0 : Math.sin(e * Math.PI) * 0.22);
  }

  function buildDesk(key, owned) {
    const g = new THREE.Group();
    const top = mesh(rbox(1.7, 0.06, 0.85, 0.02), LIB.mat.desk);
    top.position.y = 0.75;
    g.add(top);
    for (const lx of [-0.78, 0.78]) {
      const leg = mesh(rbox(0.05, 0.72, 0.7, 0.015), LIB.mat.darkMetal);
      leg.position.set(lx, 0.36, -0.02);
      g.add(leg);
    }
    const modesty = mesh(rbox(1.5, 0.36, 0.02, 0.008), LIB.mat.darkMetal);
    modesty.position.set(0, 0.52, -0.38);
    g.add(modesty);
    const mon = new THREE.Group();
    const bodyM = mesh(rbox(0.74, 0.46, 0.04, 0.015), LIB.mat.bezel);
    const scr = screenCanvas();
    const screenMat = new THREE.MeshStandardMaterial({ color: 0x050608, emissive: 0xffffff, emissiveMap: scr.tex, emissiveIntensity: 1.25, roughness: 0.18, metalness: 0 });
    const screen = new THREE.Mesh(cached(geoCache, 'screenplane', () => new THREE.PlaneGeometry(0.69, 0.41)), screenMat);
    screen.position.z = 0.022;
    const neck = mesh(rbox(0.05, 0.22, 0.04, 0.01), LIB.mat.metal);
    neck.position.set(0, -0.3, -0.03);
    const foot = mesh(rbox(0.26, 0.015, 0.18, 0.006), LIB.mat.metal);
    foot.position.set(0, -0.41, 0);
    mon.add(bodyM, screen, neck, foot);
    mon.position.set(0, 1.19, -0.22);
    g.add(mon);
    const kb = mesh(rbox(0.46, 0.022, 0.15, 0.008), LIB.mat.keyboard);
    kb.position.set(0, 0.79, 0.1);
    const mouse = mesh(rbox(0.06, 0.025, 0.1, 0.012), LIB.mat.keyboard);
    mouse.position.set(0.34, 0.79, 0.12);
    g.add(kb, mouse);
    const r = L.hash(key);
    const hg = buildHourglass(owned);
    hg.group.position.set(0.62, 0.78, 0.16);
    g.add(hg.group);
    if (r > 0.35) {
      const m = mug();
      m.position.set(-0.6, 0.78, 0.05);
      g.add(m);
    }
    if (r > 0.6) {
      const p = plant(0.66, -0.25, 0.42, Math.floor(r * 1000), (x) => owned.push(x));
      p.position.y = 0.78;
      g.add(p);
    }
    // Pendant lamp over the desk.
    const lamp = new THREE.Group();
    const cord = mesh(cyl(0.006, 0.006, 1.1, 6), LIB.mat.plasticDark, { cast: false });
    cord.position.y = 0.55;
    const shade = mesh(cached(geoCache, 'shade', () => new THREE.ConeGeometry(0.22, 0.2, 28, 1, true)), LIB.mat.shade, { cast: false });
    const bulb = new THREE.Mesh(sphere(0.055), LIB.mat.bulb);
    bulb.position.y = -0.07;
    lamp.add(cord, shade, bulb);
    lamp.position.set(0, H - 1.15, 0);
    g.add(lamp);
    return { hourglass: hg, group: g, screen: scr, screenMat };
  }

  function buildChair() {
    const g = new THREE.Group();
    const seat = mesh(rbox(0.5, 0.08, 0.48, 0.035), LIB.mat.chairFabric);
    seat.position.y = 0.48;
    // The backrest is behind the sitter (+z), who faces the desk (-z).
    const back = mesh(rbox(0.46, 0.56, 0.07, 0.035), LIB.mat.chairFabric);
    back.position.set(0, 0.86, 0.26);
    back.rotation.x = 0.12;
    const pole = mesh(cyl(0.025, 0.025, 0.34, 12), LIB.mat.metal);
    pole.position.y = 0.27;
    g.add(seat, back, pole);
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      const leg = mesh(rbox(0.04, 0.03, 0.28, 0.012), LIB.mat.darkMetal);
      leg.position.set(Math.sin(a) * 0.14, 0.07, Math.cos(a) * 0.14);
      leg.rotation.y = a;
      const wheel = mesh(sphere(0.03, 10, 8), LIB.mat.plasticDark);
      wheel.position.set(Math.sin(a) * 0.28, 0.03, Math.cos(a) * 0.28);
      g.add(leg, wheel);
    }
    return g;
  }

  function buildStool() {
    const g = new THREE.Group();
    const seat = mesh(cyl(0.18, 0.18, 0.06, 24), LIB.mat.chairFabric);
    seat.position.y = 0.5;
    const pole = mesh(cyl(0.02, 0.02, 0.45, 10), LIB.mat.metal);
    pole.position.y = 0.25;
    const base = mesh(cyl(0.16, 0.18, 0.03, 20), LIB.mat.darkMetal);
    base.position.y = 0.015;
    g.add(seat, pole, base);
    return g;
  }

  // ---- people -------------------------------------------------------------
  // A seated person facing -z. Joints are groups so poses can be blended:
  // root → hips → (torso → head, shoulders → upper arm → forearm → hand),
  // (thigh → shin → shoe) per side. Upper arms and shins hang along -y at rest;
  // a positive x-rotation swings a limb forward.
  function buildPerson(look, scale) {
    const skin = std(look.skin, 0.55, 0.0);
    const hair = std(look.hair, 0.75, 0.05);
    const shirt = std(look.shirt, 0.85, 0.0, { normalMap: LIB.fabric });
    const pants = std(look.pants, 0.9, 0.0, { normalMap: LIB.fabric });
    const shoe = std(0x1c1c1f, 0.5, 0.1);

    const root = new THREE.Group();
    const hips = new THREE.Group();
    hips.position.y = 0.58;
    root.add(hips);
    hips.add(mesh(rbox(0.38, 0.14, 0.26, 0.06), pants));

    const legs = [];
    for (const side of [-1, 1]) {
      const thigh = new THREE.Group();
      thigh.position.set(side * 0.1, -0.02, 0);
      const tm = mesh(capsule(0.075, 0.3), pants);
      tm.rotation.x = Math.PI / 2;
      tm.position.z = -0.2;
      thigh.add(tm);
      const shin = new THREE.Group();
      shin.position.set(0, 0, -0.4);
      const sm = mesh(capsule(0.065, 0.32), pants);
      sm.position.y = -0.22;
      shin.add(sm);
      const sh = mesh(rbox(0.12, 0.08, 0.24, 0.035), shoe);
      sh.position.set(0, -0.48, -0.05);
      shin.add(sh);
      thigh.add(shin);
      hips.add(thigh);
      legs.push({ thigh, shin });
    }

    const torso = new THREE.Group();
    torso.position.y = 0.05;
    hips.add(torso);
    const chest = mesh(rbox(0.44, 0.52, 0.27, 0.1), shirt);
    chest.position.y = 0.28;
    torso.add(chest);
    const neck = mesh(cyl(0.055, 0.06, 0.08, 14), skin);
    neck.position.y = 0.57;
    torso.add(neck);

    const head = new THREE.Group();
    head.position.y = 0.6;
    torso.add(head);
    const skull = mesh(sphere(0.17, 32, 24), skin);
    skull.scale.set(1, 1.08, 1);
    skull.position.y = 0.17;
    head.add(skull);
    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(sphere(0.022, 12, 10), LIB.mat.eye);
      eye.position.set(side * 0.062, 0.19, -0.152);
      head.add(eye);
      const ear = mesh(sphere(0.035, 10, 8), skin);
      ear.position.set(side * 0.168, 0.16, 0);
      head.add(ear);
    }
    const nose = new THREE.Mesh(sphere(0.022, 10, 8), skin);
    nose.position.set(0, 0.14, -0.168);
    head.add(nose);
    const cap = mesh(cached(geoCache, 'haircap', () => new THREE.SphereGeometry(0.182, 28, 18, 0, Math.PI * 2, 0, Math.PI * 0.55)), hair);
    cap.position.y = 0.19;
    cap.rotation.x = 0.25;
    head.add(cap);
    if (look.style === 1) {
      const bun = mesh(sphere(0.08, 16, 12), hair);
      bun.position.set(0, 0.36, 0.1);
      head.add(bun);
    } else if (look.style === 2) {
      const longH = mesh(rbox(0.34, 0.34, 0.12, 0.05), hair);
      longH.position.set(0, 0.06, 0.1);
      head.add(longH);
    } else if (look.style === 3) {
      const capMat = std(look.shirt, 0.7, 0);
      const capTop = mesh(cached(geoCache, 'capdome', () => new THREE.SphereGeometry(0.19, 24, 14, 0, Math.PI * 2, 0, Math.PI * 0.5)), capMat);
      capTop.position.y = 0.21;
      const brim = mesh(rbox(0.26, 0.02, 0.16, 0.01), capMat);
      brim.position.set(0, 0.22, -0.2);
      head.add(capTop, brim);
    }
    if (look.glasses) {
      const gm = std(0x15151a, 0.3, 0.6);
      for (const side of [-1, 1]) {
        const ring = new THREE.Mesh(cached(geoCache, 'glassring', () => new THREE.TorusGeometry(0.04, 0.006, 8, 20)), gm);
        ring.position.set(side * 0.062, 0.19, -0.17);
        head.add(ring);
      }
    }
    if (look.headphones) {
      const hm = std(0x2a2d33, 0.4, 0.5);
      const band = mesh(cached(geoCache, 'phoneband', () => new THREE.TorusGeometry(0.19, 0.016, 8, 24, Math.PI)), hm);
      band.position.y = 0.17;
      const cupL = mesh(cyl(0.05, 0.05, 0.04, 16), hm);
      cupL.rotation.z = Math.PI / 2;
      cupL.position.set(-0.185, 0.15, 0);
      const cupR = mesh(cyl(0.05, 0.05, 0.04, 16), hm);
      cupR.rotation.z = Math.PI / 2;
      cupR.position.set(0.185, 0.15, 0);
      head.add(band, cupL, cupR);
    }

    const arms = [];
    for (const side of [-1, 1]) {
      const upper = new THREE.Group();
      upper.position.set(side * 0.26, 0.5, 0);
      const um = mesh(capsule(0.06, 0.2), shirt);
      um.position.y = -0.15;
      upper.add(um);
      const fore = new THREE.Group();
      fore.position.y = -0.3;
      const fm = mesh(capsule(0.05, 0.2), skin);
      fm.position.y = -0.13;
      fore.add(fm);
      const hand = mesh(sphere(0.055, 14, 10), skin);
      hand.position.y = -0.29;
      fore.add(hand);
      upper.add(fore);
      torso.add(upper);
      arms.push({ upper, fore, side });
    }
    root.scale.setScalar(scale || 1);
    return { root, hips, torso, head, legs, arms, pose: Object.assign({}, POSES.idle) };
  }

  // Joint targets per pose. The current pose is damped toward the target every
  // frame (a smooth stand-up, a smooth lean-back), then the procedural motion —
  // typing, breathing, waving — is layered on top. Left arm: uX/uZ/fX, right:
  // rUX/rUZ/rFX; a positive z spreads the right arm outward, negative the left.
  const POSES = {
    typing: { hipsY: 0.58, rootZ: 0, lean: 0.08, headX: 0.22, thighX: 0, uX: 0.85, uZ: -0.12, fX: 0.75, rUX: 0.85, rUZ: 0.12, rFX: 0.75 },
    watching: { hipsY: 0.58, rootZ: 0, lean: 0.02, headX: 0.06, thighX: 0, uX: 0.55, uZ: -0.14, fX: 1.0, rUX: 0.6, rUZ: 0.14, rFX: 0.95 },
    idle: { hipsY: 0.58, rootZ: 0.04, lean: -0.26, headX: -0.18, thighX: 0, uX: 2.85, uZ: -0.5, fX: 2.2, rUX: 2.85, rUZ: 0.5, rFX: 2.2 },
    waiting: { hipsY: 0.96, rootZ: 0.34, lean: 0, headX: -0.12, thighX: -Math.PI / 2, uX: 0.05, uZ: -0.1, fX: 0.1, rUX: 0.15, rUZ: 2.7, rFX: 0.45 },
    laptop: { hipsY: 0.58, rootZ: 0, lean: 0.14, headX: 0.38, thighX: 0, uX: 0.45, uZ: -0.22, fX: 1.15, rUX: 0.45, rUZ: 0.22, rFX: 1.15 },
  };

  function animatePerson(p, poseName, t, dt, seed) {
    const target = POSES[poseName] || POSES.idle;
    const P = p.pose;
    for (const k of Object.keys(target)) P[k] = damp(P[k], target[k], 7, dt);
    const calm = st.calm;
    const breath = calm ? 0 : Math.sin(t * 1.6 + seed);
    p.hips.position.y = P.hipsY + breath * 0.004;
    p.root.position.z = P.rootZ;
    p.torso.rotation.x = -P.lean + breath * 0.012;
    p.head.rotation.set(P.headX, 0, 0);
    for (const leg of p.legs) {
      leg.thigh.rotation.x = P.thighX;
      leg.shin.rotation.x = -P.thighX; // shins stay vertical, seated or standing
    }
    const [l, r] = p.arms;
    l.upper.rotation.set(P.uX, 0, P.uZ);
    l.fore.rotation.set(P.fX, 0, 0);
    r.upper.rotation.set(P.rUX, 0, P.rUZ);
    r.fore.rotation.set(P.rFX, 0, 0);
    if (calm) return;
    if (poseName === 'typing' || poseName === 'laptop') {
      const f = poseName === 'laptop' ? 9 : 13;
      l.fore.rotation.x += Math.sin(t * f + seed) * 0.1;
      r.fore.rotation.x += Math.sin(t * f + seed + 1.7) * 0.1;
      p.head.rotation.x += Math.sin(t * 2.1 + seed) * 0.03;
      p.head.rotation.y = Math.sin(t * 0.7 + seed) * 0.12;
    } else if (poseName === 'watching') {
      r.fore.rotation.x += Math.max(0, Math.sin(t * 3 + seed)) * 0.15;
      p.head.rotation.y = Math.sin(t * 0.5 + seed) * 0.08;
    } else if (poseName === 'idle') {
      p.head.rotation.y = Math.sin(t * 0.35 + seed) * 0.35;
    } else if (poseName === 'waiting') {
      // A wave you can see from the other side of the room.
      r.upper.rotation.z += Math.sin(t * 7 + seed) * 0.25;
      r.fore.rotation.z = Math.sin(t * 7 + seed + 0.6) * 0.3;
      p.head.rotation.y = Math.sin(t * 1.3) * 0.15;
      p.hips.position.y += Math.abs(Math.sin(t * 3.5 + seed)) * 0.02;
    }
  }

  // A speech bubble: canvas sprite, "!" for waiting, "z" for idle.
  const bubbleTex = {};
  function bubbleTexture(kind) {
    if (bubbleTex[kind]) return bubbleTex[kind];
    bubbleTex[kind] = canvasTex(128, 128, (ctx) => {
      const amber = kind === 'ask';
      ctx.fillStyle = amber ? '#ffc24b' : 'rgba(230,236,255,0.92)';
      ctx.beginPath();
      ctx.arc(64, 56, 46, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(52, 96);
      ctx.lineTo(64, 122);
      ctx.lineTo(76, 96);
      ctx.fill();
      ctx.fillStyle = amber ? '#2a1600' : '#3a4060';
      ctx.font = 'bold 64px -apple-system, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(amber ? '!' : 'z', 64, 60);
    });
    return bubbleTex[kind];
  }

  function createStation(s0) {
    const group = new THREE.Group();
    const owned = [];
    const desk = buildDesk(s0.key, owned);
    group.add(desk.group);
    const chair = buildChair();
    // The rigged people sit closer: their real arms have to reach the keyboard.
    const seatZ = realPeople() ? 0.58 : 0.72;
    chair.position.set(0, 0, seatZ);
    group.add(chair, contact(2.3, 1.4, 0, 0, 0.5), contact(1.1, 1.1, 0, seatZ, 0.55));
    const look = L.lookFor(s0.key);
    const person = buildPerson(look, 1);
    const seat = new THREE.Group();
    seat.position.set(0, 0, seatZ);
    seat.add(person.root);
    person.root.visible = !realPeople();
    group.add(seat);
    // Selection ring on the floor, under the chair.
    const ringMat = new THREE.MeshStandardMaterial({ color: 0xff8a5c, emissive: 0xff8a5c, emissiveIntensity: 0, transparent: true, opacity: 0, roughness: 0.4, depthWrite: false });
    const ring = new THREE.Mesh(cached(geoCache, 'selring', () => new THREE.RingGeometry(0.62, 0.655, 64)), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(0, 0.012, 0.7);
    group.add(ring);
    // Invisible hitbox: the whole workstation is one click target.
    const hit = new THREE.Mesh(cached(geoCache, 'hitbox', () => new THREE.BoxGeometry(1.9, 2.0, 2.3)), cached(matCache, 'hitmat', () => new THREE.MeshBasicMaterial({ visible: false })));
    // Hidden by its material, not by .visible: the raycaster still hits it.
    hit.position.set(0, 1.0, 0.35);
    hit.userData.pick = s0.key;
    group.add(hit);
    const bubble = new THREE.Sprite(new THREE.SpriteMaterial({ map: bubbleTexture('ask'), transparent: true, depthWrite: false, opacity: 0 }));
    bubble.scale.setScalar(0.42);
    bubble.position.set(0, 2.15, 0.9);
    group.add(bubble);
    // Real light at night for the first few desks only: no shadows, cheap.
    let point = null;
    let lit = 0;
    for (const x of stations.values()) if (x.point) lit++;
    if (lit < 6) {
      point = new THREE.PointLight(0xffd29a, 0, 4.5, 1.8);
      point.position.set(0, H - 1.3, 0.2);
      group.add(point);
    }
    group.scale.setScalar(0.001);
    scene3.add(group);
    const s = {
      key: s0.key, kind: s0.kind, group, desk, person, human: null, seatZ, stroll: 20 + Math.random() * 50, say: null, ring, hit, bubble, point, owned,
      helpers: new Map(),
      label: makeLabel(),
      grow: 0,
      target: new THREE.Vector3(s0.x, 0, s0.z),
      rotY: s0.rotY,
      data: s0.data,
      pose: 'idle',
      seed: L.hash(s0.key) * 10,
      screenAt: -1,
      scroll: 0,
      placed: false,
    };
    stations.set(s0.key, s);
    bringHuman(s, s0.key, 1, () => stations.get(s0.key) === s);
    return s;
  }

  // ---- the rigged people --------------------------------------------------------
  // They live in the room, not in their desk's group: they get up and leave it.
  // The drawn figure stays hidden underneath and only shows if a model fails.
  const realPeople = () => !!people && st.quality !== 'low';
  const drawn = (o) => o.human || o.person; // whoever is visible has the head to follow
  function bringHuman(o, key, scale, still, owner) {
    if (!realPeople()) return;
    const cast = st.cast && st.cast[key] != null ? st.cast[key] : Math.floor(L.hash(key) * 10) % 10;
    const props = {
      cup: mesh(cyl(0.032, 0.026, 0.085, 18), LIB.mat.mug),
      book: mesh(rbox(0.17, 0.035, 0.23, 0.008), std(0x9c3b2a, 0.7, 0)),
    };
    props.cup.visible = props.book.visible = false;
    people.create(cast, scale, props).then(
      (h) => {
        if (!still()) return h.dispose();
        o.human = h;
        o.person.root.visible = false;
        // They can be clicked wherever they have walked to.
        h.hit = new THREE.Mesh(cached(geoCache, 'bodyhit', () => new THREE.CylinderGeometry(0.3, 0.3, 1.75, 10).translate(0, 0.88, 0)), cached(matCache, 'hitmat', () => new THREE.MeshBasicMaterial({ visible: false })));
        h.hit.userData.pick = owner || key;
        h.root.add(h.hit);
        scene3.add(h.root, props.cup, props.book);
        if (o.arriving) {
          o.arriving = false;
          const path = route(door(), spot(o, EXIT));
          if (path.length > 1 && !st.calm) h.enter([outside(), ...path]);
        }
      },
      () => {
        o.person.root.visible = true;
      }
    );
  }
  const EXIT = { x: -0.74, z: 0.95 }; // where someone stands up to, beside the chair
  function spot(s, local) {
    const c = Math.cos(s.rotY);
    const n = Math.sin(s.rotY);
    return { x: s.target.x + local.x * c + local.z * n, z: s.target.z - local.x * n + local.z * c };
  }
  // What people walk around: desks with their chairs, the lounge, the shelf.
  function blocks() {
    const { W, D } = room;
    const out = [
      { x: -W / 2 + 0.3, z: -D / 2 + 4.4 + (shelvesUp() - 1) * 0.655, w: 0.5, d: 1.4 + (shelvesUp() - 1) * 1.31 },
      { x: -W / 2 + 2.1, z: D / 2 - 1.7, w: 2.5, d: 0.9 },
      { x: -W / 2 + 2.1, z: D / 2 - 3.32, w: 1.1, d: 0.6 },
      { x: -W / 2 + 3.5, z: D / 2 - 1.6, w: 0.4, d: 0.4 },
      { x: -W / 2 + COOLER, z: -D / 2 + 0.24, w: 0.34, d: 0.4 },
      { x: -W / 2 + 0.55, z: D / 2 - 0.55, w: 0.6, d: 0.6 },
      { x: W / 2 - 0.5, z: D / 2 - 0.5, w: 0.6, d: 0.6 },
      { x: -W / 2 + 0.55, z: -D / 2 + 0.6, w: 0.5, d: 0.5 },
    ];
    out.push(...room.plants);
    for (const s of stations.values()) {
      const c = spot(s, { x: 0, z: s.seatZ });
      out.push({ x: s.target.x, z: s.target.z, w: 1.75, d: 0.9 }, { x: c.x, z: c.z, w: 0.5, d: 0.5 });
      for (const h of s.helpers.values()) {
        if (h.leaving) continue;
        const p = spot(s, { x: h.group.position.x, z: h.group.position.z });
        const q = spot(s, { x: h.group.position.x, z: h.group.position.z - 0.46 });
        out.push({ x: p.x, z: p.z, w: 0.4, d: 0.4 }, { x: q.x, z: q.z, w: 0.62, d: 0.5 });
      }
    }
    return out;
  }
  // A way across the whole floor. The grid is centred on what it covers, and
  // Claude's office is only its left end when there are others beside it.
  function route(from, to) {
    const c = st.campus;
    if (!c || !c.cx) return L.findPath(room.W, room.D, blocks(), from, to);
    const by = (p, dx) => ({ x: p.x + dx, z: p.z });
    return L.findPath(c.W, room.D, blocks().map((b) => ({ ...b, x: b.x - c.cx })), by(from, -c.cx), by(to, -c.cx)).map((p) => by(p, c.cx));
  }
  // Someone resting away from their desk can be sent on from where they are.
  function sendOn(s, to, trip) {
    const T = s.human && s.human.trip;
    if (!T) return sendTo(s, to, trip);
    if (st.calm || T.phase !== 'there') return false;
    const out = route(T.seat ? T.from : s.human.pos, to);
    const back = route(to, spot(s, EXIT));
    return out.length > 0 && back.length > 0 && s.human.divert({ ...trip, out, back });
  }
  // Send someone across the room and back to their chair.
  function sendTo(s, to, trip) {
    if (!s.human || st.calm || s.human.trip || s.pose === 'waiting') return false;
    const from = spot(s, EXIT);
    const out = route(from, to);
    if (out.length < 1) return false;
    return s.human.go({ ...trip, out, back: out.slice().reverse().concat([from]) });
  }
  // A quiet office is not a still one: now and then someone with nothing to do
  // stretches their legs — to the board, the books, the window, the sofa.
  function stroll(s, dt) {
    if (s.pose !== 'idle' || !s.human || s.human.trip || s.act) return;
    s.stroll -= dt;
    if (s.stroll > 0) return;
    s.stroll = 45 + Math.random() * 70;
    for (const o of stations.values()) if (o !== s && o.human && o.human.trip) return;
    const { W, D } = room;
    const sofaZ = D / 2 - 1.74;
    const cx = -W / 2 + COOLER;
    const sofa = (x) => ({
      to: { x, z: sofaZ - 0.72 },
      trip: { seat: { x, z: sofaZ, heading: Math.PI }, stay: 25 + Math.random() * 30 },
    });
    const stand = (x, z, fx, fz, more) => ({ to: { x, z }, trip: { face: { x: fx, z: fz }, act: 'stand', stay: 5 + Math.random() * 4, ...more } });
    const water = () => stand(cx, -D / 2 + 0.86, cx, -D / 2, { act: 'drink', stay: 9 });
    const places = [
      sofa(-W / 2 + 1.63),
      sofa(-W / 2 + 2.57),
      water(),
      water(),
      stand(-W / 2 + 1.1, -D / 2 + 2.2, -W / 2, -D / 2 + 2.2),
      stand(-W / 2 + 1.1, -D / 2 + 4.4, -W / 2, -D / 2 + 4.4),
    ];
    // The game room's sofa is for anybody, when nobody is on it.
    const g = room.games;
    if (g && !acts.some((a) => a.type === 'chat') && ![...stations.values()].some((o) => o.human && o.human.trip && o.human.trip.lounge)) {
      const x = g.x + (Math.random() < 0.5 ? -0.47 : 0.47);
      const rest = { to: { x, z: g.sofaZ + 0.76 }, trip: { lounge: true, seat: { x, z: g.sofaZ + 0.04, heading: 0 }, stay: 25 + Math.random() * 30 } };
      if (s.kind === 'guest') places.length = 0;
      places.push(rest, rest);
    } else if (s.kind === 'guest') return; // the rest of the furniture is Claude's
    const p = places[Math.floor(Math.random() * places.length)];
    sendTo(s, p.to, p.trip);
  }
  // Errands that mean something: tasks changed, so to the board; a memory was
  // read or written, so to the shelf, book in hand.
  function toBoard(s, text) {
    if (Date.now() - (s.boardAt || 0) < 25000) return;
    const { W, D } = room;
    const lane = ((Math.floor(s.seed) % 3) - 1) * 0.6;
    const ok = sendTo(s, { x: -W / 2 + 1.05, z: -D / 2 + 2.2 + lane }, {
      face: { x: -W / 2, z: -D / 2 + 2.2 + lane }, act: 'talk', stay: 4,
      onArrive: () => (s.say = { text, until: Date.now() + 4000 }),
    });
    if (ok) s.boardAt = Date.now();
  }
  function toShelf(s, text) {
    const { W, D } = room;
    const z = -D / 2 + 4.4 + Math.floor(Math.random() * shelvesUp()) * 1.31;
    sendTo(s, { x: -W / 2 + 0.98, z }, {
      face: { x: -W / 2, z }, act: 'read', stay: 5.5,
      onArrive: () => (s.say = { text, until: Date.now() + 5500 }),
    });
  }
  // Whoever is dismissed, or whose session ended, walks out of the door.
  const leavers = new Set();
  function walkOut(s) {
    const h = s.human;
    if (!h || st.calm || leavers.size > 5) return;
    // Their office may have gone with them: nobody walks where there is no floor.
    if (st.campus && h.pos.x > st.campus.right - 0.3) return;
    const path = route({ x: h.pos.x, z: h.pos.z }, door());
    if (path.length < 2) return;
    s.human = null; // no longer the desk's to dispose of
    const o = { h, fade: 1, gone: false };
    leavers.add(o);
    h.leave(path.concat(outside()), () => (o.gone = true));
  }
  function updateLeavers(dt, t) {
    for (const o of leavers) {
      const at = { x: o.h.pos.x, z: o.h.pos.z, heading: o.h.heading };
      if (!o.gone) o.h.update(dt, t, { seat: at, exit: at, pose: 'waiting', look: camera.position, hands: null, busy: false, calm: false });
      else o.fade -= dt * 2.5;
      o.h.root.scale.setScalar(Math.max(0.001, o.fade));
      if (o.fade <= 0) {
        o.h.dispose();
        leavers.delete(o);
      }
    }
  }
  // ---- the courier -----------------------------------------------------------------
  // A session that turns to an MCP server gets a delivery: someone in that
  // server's cap comes in with a box in its colour and leaves it on the desk. The
  // call is real; one courier at a time, and the same server not again for a while.
  let courier = null;
  const delivered = new Map(); // desk + server -> when
  function boxTexture(m) {
    return canvasTex(128, 128, (ctx, w, h) => {
      ctx.fillStyle = '#c99d66';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.fillRect(w / 2 - 9, 0, 18, h);
      drawBadge(ctx, m, 26, 26, 76);
    });
  }
  function deliver(s, activity) {
    const m = L.mcpOf(activity);
    if (!m || courier || !realPeople() || st.calm || document.hidden || !room.door) return;
    const id = s.key + '|' + m.name;
    if (Date.now() - (delivered.get(id) || 0) < 4 * 60000) return;
    const to = [-1.05, 1.05].map((x) => spot(s, { x, z: 1.2 }))[s.helpers.size === 1 ? 0 : Math.round(Math.random())];
    const way = route(door(), to);
    const home = route(to, door());
    if (!way.length || !home.length) return;
    delivered.set(id, Date.now());
    const c = (courier = { s, m, h: null, own: [], label: makeLabel('helper courier'), say: null, box: null, cap: null, left: 0, over: false });
    c.label.style.display = 'none';
    const keep = (x) => (c.own.push(x), x);
    const tex = keep(boxTexture(m));
    c.box = mesh(rbox(0.32, 0.22, 0.26, 0.012), keep(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85 })));
    const cloth = keep(new THREE.MeshStandardMaterial({ color: new THREE.Color().setHSL(m.hue / 360, 0.62, 0.42), roughness: 0.8 }));
    c.cap = new THREE.Group();
    const dome = mesh(cached(geoCache, 'courierdome', () => new THREE.SphereGeometry(0.115, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2).scale(0.9, 1.02, 1.08)), cloth);
    const brim = mesh(cached(geoCache, 'courierbrim', () => new THREE.CylinderGeometry(0.075, 0.075, 0.01, 24).scale(1, 1, 0.95).translate(0, 0.006, 0.1)), cloth);
    c.cap.add(dome, brim);
    const hidden = { cup: new THREE.Group(), book: new THREE.Group() }; // couriers carry only the box
    people.create(Math.floor(L.hash(m.name) * 10) % 10, 1, hidden).then(
      (h) => {
        if (courier !== c || stations.get(s.key) !== s) return (h.dispose(), dropCourier(c));
        c.h = h;
        h.state = 'up';
        h.fresh = false;
        h.pos.set(outside().x, 0, outside().z);
        h.load = c.box;
        scene3.add(h.root, c.box, c.cap);
        h.go({
          out: [outside(), ...way], back: home.concat(outside()), face: { x: s.target.x, z: s.target.z }, act: 'stand', stay: 3.6,
          onArrive: () => {
            h.load = null;
            c.say = { text: tr('office.courier', m.name) + (m.tool ? ` (${m.tool})` : ''), until: Date.now() + 4200 };
            // On the corner of the desk that is free: the mug keeps the other.
            const p = spot(s, { x: -0.6, z: -0.2 });
            c.box.position.set(p.x, 0.78 + 0.11, p.z);
            c.box.rotation.y = s.rotY;
            c.left = 14;
          },
          onEnd: () => (c.over = true),
        });
      },
      () => dropCourier(c)
    );
  }
  function dropCourier(c) {
    if (c.h) c.h.dispose();
    if (c.box) c.box.removeFromParent();
    if (c.cap) c.cap.removeFromParent();
    for (const x of c.own) x.dispose();
    c.label.remove();
    if (courier === c) courier = null;
  }
  function updateCourier(dt, t) {
    const c = courier;
    if (!c || !c.h) return;
    if (stations.get(c.s.key) !== c.s) return dropCourier(c);
    if (!c.over) {
      const at = { x: c.h.pos.x, z: c.h.pos.z, heading: c.h.heading };
      c.h.update(dt, t, { seat: at, exit: at, pose: 'waiting', look: camera.position, hands: null, busy: false, calm: false });
      c.h.head.getWorldPosition(c.cap.position);
      c.cap.position.y += 0.118;
      c.cap.position.x += Math.sin(c.h.heading) * 0.018;
      c.cap.position.z += Math.cos(c.h.heading) * 0.018;
      c.cap.rotation.y = c.h.heading;
    } else c.h.root.visible = c.cap.visible = false;
    // The box stays a little longer than whoever brought it, then is put away.
    if (c.left > 0) {
      c.left -= dt;
      c.box.scale.setScalar(Math.max(0.001, Math.min(1, c.left * 2)));
    }
    if (c.over && c.left <= 0) dropCourier(c);
  }

  // ---- breaks ---------------------------------------------------------------------
  // Whoever is free plays four in a row, chats on the sofa, or lends a hand at a
  // busy desk of another office. It is theatre: scripted lines (mission-play.js),
  // no model called, no session touched, nothing in the feed. Real work always
  // wins — the moment a session moves, its person says goodbye and walks back.
  const acts = [];
  let lastGame = Math.random() < 0.5 ? 'four' : 'reversi';
  let nextGame = 9;
  let nextChat = 22;
  let nextHelp = 14;
  let talker = null;
  const wins = Object.create(null); // matches won since the office opened
  const line = (kind) => {
    if (!talker) talker = P.chatter(st.lang, st.decks);
    const l = talker.draw(kind);
    st.decks = talker.left;
    save();
    return l;
  };
  const TOOL = (s) => (s.kind === 'guest' ? s.data.tool : 'Claude');
  const who = (s) => ({ name: nameOf(s.key), tool: TOOL(s) });
  function speak(a, s, text) {
    const sec = P.readTime(text);
    const other = a.people[0] === s ? a.people[1] : a.people[0];
    s.say = { text: P.fill(text, who(s), who(other)), until: Date.now() + sec * 1000, play: true };
    return sec + 0.25;
  }
  // `first` opens; the lines alternate from there.
  const script = (a, lines, first) => lines.map((text, i) => ({ s: a.people[(i + first) % 2], text }));
  const arrived = (s) => !!s.human && !!s.human.trip && s.human.trip.phase === 'there';
  const present = (s) => stations.get(s.key) === s && !!s.human;
  const free = (s) => s.kind !== 'job' && s.pose === 'idle' && !s.act && s.human && s.grow >= 1 && !s.arriving;
  const atDesk = (s) => free(s) && !s.human.trip && s.human.state === 'seat';
  const resting = (s) => free(s) && arrived(s);
  const any = (l) => l[Math.floor(Math.random() * l.length)];
  // Two people, from different offices whenever there is a choice.
  function pair(list) {
    const a = any(list);
    const rest = list.filter((s) => s !== a);
    const prefer = (l, test) => (l.some(test) ? l.filter(test) : l);
    // And never face to face with their own double, if it can be helped.
    const good = prefer(prefer(rest, (s) => s.squad !== a.squad), (s) => st.cast[s.key] !== st.cast[a.key]);
    return rest.length ? [a, any(good)] : null;
  }
  function begin(type, people, lines) {
    const a = { type, people, phase: 'call', wait: 0.4, queue: [], age: 0, board: null, turn: 0 };
    for (const s of people) s.act = a;
    a.queue = script(a, lines, 0);
    acts.push(a);
    return a;
  }
  function finish(a) {
    for (const s of a.people) {
      if (s.act !== a) continue;
      s.act = null;
      if (s.human && s.human.trip && !(a.type === 'help' && s === a.people[0])) s.human.recall();
    }
    if (a.bench) a.bench.away = 1; // a moment to stand up from it
    const i = acts.indexOf(a);
    if (i >= 0) acts.splice(i, 1);
  }
  function endActs() {
    if (courier) dropCourier(courier); // the floor plan is about to change
    for (const a of acts.slice()) finish(a);
  }
  function goodbye(a, lines, first) {
    a.phase = 'bye';
    a.wait = 0;
    a.queue = script(a, lines, first);
    for (const s of a.people) if (s.human && s.human.trip) s.human.trip.reach = null;
  }
  // Everyone to their place; false when somebody finds no way there.
  function gather(a) {
    const g = room.games;
    if (a.type === 'help') {
      const [boss, hand] = a.people;
      // Beside the desk, where a helper of its own would sit, if that is free:
      // they pull up a stool and are lent a laptop.
      const taken = [...boss.helpers.values()].map((h) => h.group.position.x);
      const seat = L.HELPER_SEATS.find((p) => !taken.some((x) => Math.abs(x - p.x) < 0.5));
      if (seat) {
        const at = spot(boss, seat);
        const heading = boss.rotY + seat.rotY + Math.PI;
        const local = (x, y, z) => {
          const p = spot(boss, { x: seat.x + x, z: seat.z + z });
          return new THREE.Vector3(p.x, y, p.z);
        };
        const trip = {
          seat: { ...at, heading }, act: 'table', stay: 900, hands: { L: local(-0.09, 0.795, -0.3), R: local(0.09, 0.795, -0.3) },
          onArrive: () => acts.includes(a) && lendBench(a, boss, seat),
        };
        if (sendOn(hand, spot(boss, { x: seat.x, z: seat.z + 0.62 }), trip)) return true;
      }
      return [1.05, -1.05].some((x) => {
        const to = spot(boss, { x, z: 1.35 });
        return sendOn(hand, to, { face: spot(boss, { x: 0, z: 0.4 }), act: 'stand', stay: 900 });
      });
    }
    return a.people.every((s, i) => {
      const side = i ? 1 : -1;
      if (a.type === 'game') {
        const seat = { x: g.x + side * PLAYER_X, z: TABLE_Z, heading: (-side * Math.PI) / 2 };
        return sendOn(s, { x: seat.x, z: TABLE_Z + 0.62 }, { seat, act: 'table', stay: 900 });
      }
      const seat = { x: g.x + side * 0.47, z: g.sofaZ + 0.04, heading: 0 };
      return sendOn(s, { x: seat.x, z: seat.z + 0.72 }, { seat, stay: 900 });
    });
  }
  function lendBench(a, boss, seat) {
    const g = new THREE.Group();
    g.add(buildStool(), contact(0.75, 0.75, 0, 0, 0.5), buildBench(laptopFor({})).lap);
    g.position.set(seat.x, 0, seat.z);
    g.rotation.y = seat.rotY;
    g.scale.setScalar(0.001);
    boss.group.add(g);
    a.bench = { g, size: 0, seat };
    benches.add(a.bench);
  }
  const benches = new Set(); // what was lent, and is put away once they are up
  function updateBenches(dt) {
    for (const b of benches) {
      b.size = Math.max(0, Math.min(1, b.size + (b.away ? (b.away -= dt) > 0 ? 0 : -dt * 3 : dt * 4)));
      if (b.away && b.size <= 0) {
        b.g.removeFromParent();
        benches.delete(b);
      } else b.g.scale.setScalar(Math.max(0.001, b.size));
    }
  }
  function clearDiscs() {
    if (!room.games) return;
    room.games.discs.clear(); // geometry and materials are shared
    room.games.chips.clear();
  }
  const chipAt = (i) => ({ x: ((i % P.SIDE) - (P.SIDE - 1) / 2) * SQUARE, z: (Math.floor(i / P.SIDE) - (P.SIDE - 1) / 2) * SQUARE });
  function putChip(i, who) {
    const m = mesh(cyl(0.032, 0.032, 0.012, 24), discMat(who));
    const p = chipAt(i);
    m.position.set(p.x, 0.028, p.z);
    m.userData = { i, who, flip: 0 };
    room.games.chips.add(m);
  }
  function setTable(a) {
    const g = room.games;
    clearDiscs();
    g.rack.visible = a.game === 'four';
    g.flat.visible = a.game === 'reversi';
    a.board = a.game === 'four' ? P.newBoard() : P.newReversi();
    if (a.game === 'reversi') a.board.forEach((v, i) => v && putChip(i, v));
  }
  function playReversi(a) {
    const g = room.games;
    const me = a.turn + 1;
    const mover = a.people[a.turn];
    const i = P.chooseReversi(a.board, me);
    a.wait = 1.4 + Math.random() * 1.2;
    if (i != null) {
      const d = P.place(a.board, i, me);
      a.board = d.board;
      putChip(i, me);
      d.turned.forEach((x, n) => {
        const m = g.chips.children.find((c) => c.userData.i === x);
        if (m) Object.assign(m.userData, { who: me, flip: 1 + n * 0.25 });
      });
      const p = chipAt(i);
      mover.human.trip.reach = new THREE.Vector3(g.x + p.x, 0.8, TABLE_Z + p.z);
      a.people[1 - a.turn].human.trip.reach = null;
    }
    const over = !P.moves(a.board, 1).length && !P.moves(a.board, 2).length;
    if (!over) {
      drawTv(a);
      if (i != null && Math.random() < 0.26) a.wait = Math.max(a.wait, speak(a, mover, line('rmove')));
      a.turn = 1 - a.turn; // with no move to make, the other goes again
      return;
    }
    const diff = P.count(a.board, 1) - P.count(a.board, 2);
    const won = diff ? { who: diff > 0 ? 1 : 2, cells: [] } : null;
    if (won) {
      const w = a.people[won.who - 1];
      wins[w.key] = (wins[w.key] || 0) + 1;
      burstAt(new THREE.Vector3(g.x, 1.2, TABLE_Z), DISC[won.who], 26);
    }
    drawTv(a, won);
    a.phase = 'over';
    a.wait = 1.6;
    a.queue = script(a, line(won ? 'rover' : 'rdraw'), won ? won.who - 1 : a.turn);
  }
  function playMove(a) {
    if (a.game === 'reversi') return playReversi(a);
    const g = room.games;
    const mover = a.people[a.turn];
    const pick = P.choose(a.board, a.turn + 1);
    const d = P.drop(a.board, pick.col, a.turn + 1);
    a.board = d.board;
    const m = mesh(cyl(0.0325, 0.0325, 0.018, 24), discMat(a.turn + 1));
    m.rotation.x = Math.PI / 2;
    m.position.set((pick.col - (P.COLS - 1) / 2) * CELL, P.ROWS * CELL + 0.1, 0);
    m.userData.y = 0.015 + (d.row + 0.5) * CELL;
    m.userData.v = 0;
    g.discs.add(m);
    // The rack is turned a quarter: its columns run along the floor's z.
    mover.human.trip.reach = new THREE.Vector3(g.x, 0.737 + P.ROWS * CELL + 0.1, TABLE_Z - m.position.x);
    a.people[1 - a.turn].human.trip.reach = null;
    const won = P.winner(a.board);
    if (won) wins[mover.key] = (wins[mover.key] || 0) + 1;
    drawTv(a, won);
    a.wait = 1.5 + Math.random() * 1.5;
    if (won || P.full(a.board)) {
      if (won) burstAt(new THREE.Vector3(g.x, 1.5, TABLE_Z), DISC[a.turn + 1], 26);
      a.phase = 'over';
      a.wait = 1.4;
      a.queue = script(a, line(won ? 'over' : 'draw'), a.turn);
      return;
    }
    if (Math.random() < (pick.why === 'block' ? 0.6 : 0.24)) a.wait = Math.max(a.wait, speak(a, mover, line(pick.why === 'block' ? 'block' : 'move')));
    a.turn = 1 - a.turn;
  }
  function updateAct(a, dt) {
    a.age += dt;
    if (!a.people.every(present)) return finish(a);
    if (a.phase !== 'bye') {
      // The one being helped is meant to be busy; everybody else must be free.
      const called = a.people.findIndex((s, i) => (a.type === 'help' && i === 0 ? s.pose === 'waiting' || s.pose === 'idle' : s.pose !== 'idle'));
      if (called >= 0) {
        const s = a.people[called];
        const lent = a.type === 'help' && called === 0;
        if (a.phase === 'call') return finish(a);
        goodbye(a, line(lent ? 'thanks' : 'work'), called);
        if (s.pose === 'waiting') a.queue.shift(); // its bubble is for you
        if (!lent && s.human.trip) s.human.recall();
      } else if ((a.phase === 'play' || a.phase === 'talk' || a.phase === 'over') && !a.people.every((s, i) => (a.type === 'help' && i === 0) || arrived(s))) {
        return finish(a); // someone was sent elsewhere
      }
    }
    // A helper of its own needs that very spot: the visitor gives it back.
    if (a.bench && a.phase !== 'bye' && [...a.people[0].helpers.values()].some((h) => Math.abs(h.group.position.x - a.bench.seat.x) < 0.5)) return finish(a);
    a.wait -= dt;
    if (a.wait > 0) return;
    if (a.queue.length) {
      const l = a.queue.shift();
      a.wait = speak(a, l.s, l.text);
      return;
    }
    if (a.phase === 'call') {
      a.phase = 'walk';
      a.age = 0;
      if (!gather(a)) finish(a);
    } else if (a.phase === 'walk') {
      if (a.age > 70) return finish(a);
      if (!a.people.every((s, i) => (a.type === 'help' && i === 0) || arrived(s))) return;
      a.wait = 1;
      if (a.type === 'game') {
        a.phase = 'play';
        setTable(a);
        a.turn = Math.random() < 0.5 ? 0 : 1;
        drawTv(a);
      } else {
        a.phase = 'talk';
        a.queue = script(a, a.rest, 0);
      }
    } else if (a.phase === 'play') playMove(a);
    else if (a.phase === 'talk' && a.type === 'help' && !a.done) {
      a.done = true;
      a.wait = 14 + Math.random() * 12; // side by side for a while
    } else if (a.phase === 'bye') finish(a);
    else goodbye(a, line(a.type === 'help' ? 'thanks' : 'bye'), 0);
  }
  function updateActs(dt) {
    const g = room.games;
    if (g) {
      for (const m of g.discs.children) {
        if (m.position.y <= m.userData.y) continue;
        m.userData.v += 3.2 * dt;
        m.position.y = Math.max(m.userData.y, m.position.y - m.userData.v * dt);
      }
      // Turned discs roll over one after the other, and land in the new colour.
      for (const m of g.chips.children) {
        const u = m.userData;
        if (!u.flip) continue;
        u.flip = Math.max(0, u.flip - dt * 2.4);
        const k = Math.min(1, u.flip);
        m.rotation.x = k * Math.PI;
        m.position.y = 0.028 + Math.sin(k * Math.PI) * 0.05;
        if (k < 0.5) m.material = discMat(u.who);
      }
    }
    if (!P || !g || st.calm || drag || Date.now() < partyEnd) return void acts.slice().forEach(finish);
    for (const a of acts.slice()) updateAct(a, dt);
    const on = (type) => acts.some((a) => a.type === type);
    if (!on('game') && (nextGame -= dt) <= 0) {
      nextGame = 6;
      const two = pair([...stations.values()].filter(atDesk));
      if (two) {
        const game = lastGame === 'four' ? 'reversi' : 'four'; // they take turns
        lastGame = game;
        begin('game', two, line(game === 'four' ? 'invite' : 'rinvite')).game = game;
        nextGame = 45 + Math.random() * 50;
      }
    }
    if (!on('chat') && (nextChat -= dt) <= 0) {
      nextChat = 8;
      if ([...stations.values()].some((s) => s.human && s.human.trip && s.human.trip.lounge)) return; // the sofa is taken
      const two = pair([...stations.values()].filter(atDesk));
      if (two) {
        const lines = line(TOOL(two[0]) !== TOOL(two[1]) && Math.random() < 0.7 ? 'cross' : 'chat');
        begin('chat', two, []).rest = lines;
        nextChat = 50 + Math.random() * 60;
      }
    }
    // One office hires another's: a busy desk — sooner if it has just called a
    // helper of its own — and someone doing nothing, on the sofa or anywhere.
    if (!on('help') && (nextHelp -= dt) <= 0) {
      nextHelp = 6;
      const all = [...stations.values()];
      const busy = all.filter((s) => s.kind !== 'job' && s.pose === 'typing' && !s.act && s.human && !s.human.trip && s.human.state === 'seat');
      const need = busy.sort((a, b) => (b.wants || 0) - (a.wants || 0))[0];
      const idle = need ? all.filter((s) => s.squad !== need.squad && (resting(s) || atDesk(s))) : [];
      const hand = any(idle.some(resting) ? idle.filter(resting) : idle);
      if (hand) {
        const lines = line('help');
        begin('help', [need, hand], lines.slice(0, 2)).rest = lines.slice(2);
        need.wants = 0;
        nextHelp = 70 + Math.random() * 80;
      }
    }
  }
  // The screen over the sofa: the match, big enough to follow from anywhere.
  function drawTv(a, won) {
    const tex = room.games.tex;
    const ctx = tex.image.getContext('2d');
    const w = tex.image.width;
    const h = tex.image.height;
    ctx.fillStyle = '#0c111d';
    ctx.fillRect(0, 0, w, h);
    const flat = !!a && a.game === 'reversi';
    const board = (a && a.board) || (flat ? P.newReversi() : P.newBoard());
    const cols = flat ? P.SIDE : P.COLS;
    const rows = flat ? P.SIDE : P.ROWS;
    const s = 46;
    const x0 = (w - cols * s) / 2;
    const y0 = 62;
    ctx.fillStyle = flat ? '#1f7a4d' : '#2f62d8';
    ctx.beginPath();
    ctx.roundRect(x0 - 8, y0 - 8, cols * s + 16, rows * s + 16, 14);
    ctx.fill();
    board.forEach((v, i) => {
      const row = Math.floor(i / cols);
      const cx = x0 + (i % cols) * s + s / 2;
      const cy = y0 + (flat ? row : rows - 1 - row) * s + s / 2;
      ctx.fillStyle = v ? hex(DISC[v]) : flat ? '#17613c' : '#101a33';
      ctx.beginPath();
      ctx.arc(cx, cy, s * (flat && !v ? 0.1 : 0.4), 0, Math.PI * 2);
      ctx.fill();
      if (won && won.cells.includes(i)) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 5;
        ctx.stroke();
      }
    });
    ctx.textAlign = 'center';
    ctx.fillStyle = '#f2f5fc';
    ctx.font = `bold 26px ${SANS}`;
    ctx.fillText(a ? (won ? tr('office.games.won', nameOf(a.people[won.who - 1].key)) : `${nameOf(a.people[0].key)} × ${nameOf(a.people[1].key)}`) : tr('office.games.free'), w / 2, 36, w - 40);
    if (a) {
      a.people.forEach((p, i) => {
        const x = i ? w - 78 : 78;
        ctx.fillStyle = hex(DISC[i + 1]);
        ctx.beginPath();
        ctx.arc(x, 150, 24, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#f2f5fc';
        ctx.font = `bold 22px ${SANS}`;
        ctx.fillText(nameOf(p.key), x, 206, 140);
        ctx.font = `bold 44px ${SANS}`;
        ctx.fillText(String(wins[p.key] || 0), x, 258);
      });
    }
    tex.needsUpdate = true;
  }

  // Pets: asked for from someone's panel, kept beside their chair.
  function syncPets(s) {
    if (!realPeople()) return;
    const want = st.pets[s.key] || [];
    s.pets = s.pets || new Map();
    for (const [coat, p] of s.pets) {
      if (want.includes(coat)) continue;
      if (p.root) p.dispose();
      s.pets.delete(coat);
    }
    want.forEach((coat) => {
      if (s.pets.has(coat)) return;
      const holder = {};
      s.pets.set(coat, holder);
      people.pet(coat).then(
        (p) => {
          if (stations.get(s.key) !== s || s.pets.get(coat) !== holder) return p.dispose();
          s.pets.set(coat, p);
          p.hit = new THREE.Mesh(cached(geoCache, 'pethit', () => new THREE.BoxGeometry(0.4, 0.5, 0.8).translate(0, 0.25, 0)), cached(matCache, 'hitmat', () => new THREE.MeshBasicMaterial({ visible: false })));
          p.hit.userData.pick = `@pet:${coat}:${s.key}`;
          p.root.add(p.hit);
          scene3.add(p.root);
        },
        () => s.pets.delete(coat)
      );
    });
  }
  function updatePets(s, dt) {
    if (!s.pets) return;
    let i = 0;
    for (const p of s.pets.values()) {
      const n = i++;
      if (!p.root) continue;
      const h = s.human;
      const away = h && h.trip;
      const goal = away
        ? { x: h.pos.x - Math.sin(h.heading + n - 0.5) * 0.75, z: h.pos.z - Math.cos(h.heading + n - 0.5) * 0.75 }
        : spot(s, { x: 0.62 - n * 0.62, z: 1.5 });
      p.update(st.calm ? dt * 0.3 : dt, goal, (a, b) => route(a, b).slice(1));
      p.root.scale.setScalar(Math.max(0.001, Math.min(1, s.grow)));
    }
  }
  const tmpL = new THREE.Vector3();
  const tmpR = new THREE.Vector3();
  function updateHuman(s, dt, t) {
    const at = spot(s, { x: 0, z: s.seatZ });
    if (s.pose === 'waiting' && s.human.trip) s.human.recall();
    s.group.updateMatrixWorld();
    s.human.root.scale.setScalar(Math.max(0.001, Math.min(1, s.grow * 1.4)));
    s.human.update(dt, t, {
      // The desk glides when it is moved; its owner stays on the chair.
      seat: { x: at.x + s.group.position.x - s.target.x, z: at.z + s.group.position.z - s.target.z, heading: s.group.rotation.y + Math.PI },
      exit: spot(s, EXIT),
      pose: s.pose,
      look: camera.position,
      busy: s.pose === 'typing',
      calm: st.calm,
      hands: s.pose === 'idle' ? null : {
        L: s.group.localToWorld(tmpL.set(-0.13, 0.835, 0.2)),
        R: s.group.localToWorld(tmpR.set(0.13, 0.835, 0.2)),
      },
    });
    stroll(s, dt);
  }
  function updateHelper(s, h, dt, t) {
    h.group.updateMatrixWorld(true);
    const p = h.group.getWorldPosition(new THREE.Vector3());
    const ry = s.group.rotation.y + h.group.rotation.y;
    h.human.root.scale.setScalar(h.leaving ? Math.max(0.001, h.fade) : Math.max(0.001, h.grow));
    h.human.update(dt, t, {
      seat: { x: p.x, z: p.z, heading: ry + Math.PI },
      exit: { x: p.x + Math.sin(ry) * 0.5, z: p.z + Math.cos(ry) * 0.5 },
      pose: 'laptop',
      look: camera.position,
      busy: true,
      calm: st.calm,
      hands: {
        L: h.group.localToWorld(tmpL.set(-0.09, 0.795, -0.3)),
        R: h.group.localToWorld(tmpR.set(0.09, 0.795, -0.3)),
      },
    });
  }

  function disposeStation(s) {
    scene3.remove(s.group);
    for (const h of s.helpers.values()) disposeHelper(s, h);
    s.helpers.clear();
    if (s.human) s.human.dispose();
    for (const p of s.pets ? s.pets.values() : []) if (p.root) p.dispose();
    s.desk.screen.tex.dispose();
    s.desk.screenMat.dispose();
    s.ring.material.dispose();
    s.bubble.material.dispose();
    if (s.point) s.point.dispose();
    for (const x of s.owned) x.dispose();
    s.label.remove();
  }

  // Every helper's laptop shows the same editor: too small to read, never blank.
  function laptopScreen() {
    return canvasTex(160, 100, (ctx, w, h) => {
      ctx.fillStyle = '#121826';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#222b42';
      ctx.fillRect(0, 0, w, 10);
      ctx.fillRect(0, 10, 26, h);
      const r = rng(5);
      for (let i = 0; i < 12; i++) {
        let x = 32 + Math.floor(r() * 3) * 8;
        for (let k = 0; k < 3; k++) {
          const len = 8 + r() * 26;
          ctx.fillStyle = VERB_COLOR[Math.floor(r() * VERB_COLOR.length)];
          ctx.fillRect(x, 16 + i * 7, len, 3);
          x += len + 4;
        }
      }
    });
  }
  // While a helper is out on an MCP server its laptop shows whose: one screen per
  // server, shared by everybody using it.
  function laptopFor(agent) {
    const m = L.mcpOf(agent.activity);
    if (!m) return cached(matCache, 'laptopscreen', () => new THREE.MeshStandardMaterial({ color: 0x05080a, emissive: 0xffffff, emissiveMap: laptopScreen(), emissiveIntensity: 1, roughness: 0.2 }));
    return cached(matCache, 'laptop:' + m.name, () => {
      const tex = canvasTex(160, 100, (ctx, w, h) => {
        ctx.fillStyle = mcpColor(m, 16);
        ctx.fillRect(0, 0, w, h);
        drawBadge(ctx, m, w / 2 - 24, 10, 48);
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.font = `bold 16px ${SANS}`;
        ctx.fillText(m.name, w / 2, 80, w - 12);
      });
      return new THREE.MeshStandardMaterial({ color: 0x05080a, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 1, roughness: 0.2 });
    });
  }
  // A table of their own with a laptop on it, so nobody types on their knees.
  function buildBench(screen) {
    const lap = new THREE.Group();
    const laptop = new THREE.Group();
    const lb = mesh(rbox(0.32, 0.018, 0.22, 0.008), LIB.mat.metal);
    const ls = new THREE.Mesh(rbox(0.32, 0.2, 0.012, 0.006), screen);
    ls.position.set(0, 0.1, -0.12);
    ls.rotation.x = -0.25; // leans away from the sitter
    laptop.add(lb, ls);
    laptop.position.set(0, 0.745, -0.44);
    const tt = mesh(rbox(0.62, 0.035, 0.46, 0.014), LIB.mat.desk);
    tt.position.set(0, 0.718, -0.46);
    lap.add(tt, contact(0.9, 0.7, 0, -0.46, 0.4));
    for (const lx of [-0.27, 0.27]) {
      const leg = mesh(rbox(0.03, 0.7, 0.38, 0.01), LIB.mat.darkMetal);
      leg.position.set(lx, 0.35, -0.46);
      lap.add(leg);
    }
    lap.add(laptop);
    return { lap, ls };
  }
  function syncHelpers(s) {
    if (s.kind === 'job') return;
    const seats = L.helperSeats(s.data.agents);
    const keep = new Set(seats.map((x) => x.agent.id));
    for (const [id, h] of s.helpers) {
      if (h.leaving) continue;
      if (!keep.has(id)) {
        // Done: they get up and report back before they go.
        if (s.kind === 'session' && h.human && !h.human.trip && !st.calm && h.grow >= 1) {
          const to = spot(s, { x: Math.sign(h.group.position.x) * 0.8, z: 1.2 });
          const from = spot(s, { x: h.group.position.x, z: h.group.position.z });
          const out = route(from, to);
          const exitPath = route(to, door());
          h.leaving = true;
          h.fade = 1;
          h.label.style.display = 'none';
          h.say = { text: tr('office.say.done'), until: Infinity };
          if (out.length && exitPath.length && h.human.go({ out, back: exitPath.concat(outside()), face: { x: s.target.x, z: s.target.z }, act: 'talk', stay: 3, onArrive: () => { h.say.until = Date.now() + 3000; }, onEnd: () => { h.gone = true; } })) continue;
        }
        burstAt(h.group.getWorldPosition(tmpV).clone().setY(1.0), 0x4ee08f, 16);
        disposeHelper(s, h);
        s.helpers.delete(id);
      }
    }
    seats.forEach(({ agent, seat }) => {
      let h = s.helpers.get(agent.id);
      if (!h) {
        const g = new THREE.Group();
        g.add(buildStool(), contact(0.75, 0.75, 0, 0, 0.5));
        const look = L.lookFor('agent:' + agent.id);
        // A cap in the colour of the agent type: the team badge.
        look.style = 3;
        look.shirt = [0x2f9fb8, 0x8a5cd8, 0x3fae7c, 0xe2a23b, 0xd84f8a][Math.floor(L.hash(agent.type || 'x') * 5) % 5];
        const person = buildPerson(look, 0.86);
        const { lap, ls } = buildBench(laptopFor(agent));
        person.root.position.y = 0.02;
        person.root.visible = !realPeople();
        g.add(person.root, lap);
        g.position.set(seat.x, 0, seat.z);
        g.rotation.y = seat.rotY;
        g.scale.setScalar(0.001);
        s.group.add(g);
        h = {
          group: g, lid: ls, person, human: null, name: nameOf('agent:' + agent.id), leaving: false, fade: 1, gone: false, say: null, grow: 0, agent,
          label: makeLabel('helper'),
          seed: L.hash(agent.id) * 10,
        };
        s.helpers.set(agent.id, h);
        bringHuman(h, 'agent:' + agent.id, 0.95, () => s.helpers.get(agent.id) === h, s.key);
        burstAt(s.group.position.clone().setY(1.2), 0x7fe3ff, 18);
      }
      h.agent = agent;
      h.lid.material = laptopFor(agent);
    });
  }

  function disposeHelper(s, h) {
    if (h.human) h.human.dispose();
    s.group.remove(h.group);
    h.label.remove();
  }

  // ---- monitor screens ------------------------------------------------------
  // Drawn into a canvas a few times a second while something is happening. What
  // is on screen matches what the session is doing.
  // What a monitor shows is the session itself: its title, what it is doing right
  // now, the last things it did, how far its tasks are — or the question.
  const MONO = 'ui-monospace, Menlo, Consolas, monospace';
  const SANS = '-apple-system, system-ui, "Segoe UI", sans-serif';
  function wrap(ctx, text, x, y, maxW, lh, lines) {
    const words = String(text).split(/\s+/);
    let line = '';
    let n = 0;
    for (let i = 0; i < words.length; i++) {
      const next = line ? line + ' ' + words[i] : words[i];
      if (line && ctx.measureText(next).width > maxW) {
        n++;
        if (n === lines) return void ctx.fillText(line.slice(0, -1) + '…', x, y);
        ctx.fillText(line, x, y);
        y += lh;
        line = words[i];
      } else line = next;
    }
    if (line) ctx.fillText(line, x, y, maxW);
  }
  // The badge of an MCP server: its letters on its colour.
  const mcpColor = (m, l) => `hsl(${m.hue}, 62%, ${l || 46}%)`;
  function drawBadge(ctx, m, x, y, size) {
    ctx.fillStyle = mcpColor(m);
    ctx.beginPath();
    ctx.roundRect(x, y, size, size, size * 0.22);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = `bold ${Math.round(size * 0.46)}px ${SANS}`;
    ctx.textAlign = 'center';
    ctx.fillText(m.badge, x + size / 2, y + size * 0.66);
    ctx.textAlign = 'left';
  }
  const VERB_COLOR = ['#79c0ff', '#d2a8ff', '#7ee787', '#ffa657', '#a5d6ff', '#ff9d8a'];
  function drawScreen(s, t) {
    const { ctx, c, tex } = s.desk.screen;
    const d = s.data || {};
    const w = c.width;
    const h = c.height;
    const job = s.kind === 'job';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    if (s.pose === 'waiting') {
      const pulse = st.calm ? 1 : 0.85 + 0.15 * Math.sin(t * 4);
      ctx.fillStyle = '#1d1403';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = `rgba(255,194,75,${pulse})`;
      ctx.fillRect(0, 0, w, 46);
      ctx.fillStyle = '#2a1a00';
      ctx.font = `bold 22px ${SANS}`;
      ctx.fillText('? ' + askTitle(d), 16, 31);
      ctx.fillStyle = '#ffe2a6';
      ctx.font = `bold 25px ${SANS}`;
      wrap(ctx, askLine(d) || d.title || d.name || '', 18, 88, w - 36, 32, 3);
      ctx.font = `19px ${SANS}`;
      const opts = (d.ask && d.ask.questions[0] && d.ask.questions[0].options) || [];
      opts.slice(0, 4).forEach((o, i) => {
        ctx.fillStyle = 'rgba(255,194,75,0.16)';
        ctx.fillRect(18, 186 + i * 32, w - 36, 27);
        ctx.fillStyle = '#ffd98c';
        ctx.fillText(`${i + 1}  ${o.label}`, 28, 206 + i * 32, w - 60);
      });
    } else if (s.pose === 'idle') {
      const g = ctx.createLinearGradient(0, 0, w, h);
      g.addColorStop(0, '#0d1424');
      g.addColorStop(1, '#1b2340');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(230,236,255,0.92)';
      ctx.font = `300 84px ${SANS}`;
      ctx.fillText(new Date().toTimeString().slice(0, 5), w / 2, 150);
      ctx.font = `20px ${SANS}`;
      ctx.fillStyle = 'rgba(217,150,120,0.95)';
      ctx.fillText(String((job ? d.name : d.title) || '').slice(0, 44), w / 2, 200, w - 40);
      ctx.fillStyle = 'rgba(230,236,255,0.5)';
      ctx.fillText(tr(job ? 'office.screen.done' : 'office.screen.idle'), w / 2, 232);
    } else {
      ctx.fillStyle = '#12151f';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#1e2333';
      ctx.fillRect(0, 0, w, 36);
      for (let i = 0; i < 3; i++) {
        ctx.fillStyle = ['#ff5f57', '#febc2e', '#28c840'][i];
        ctx.beginPath();
        ctx.arc(18 + i * 18, 18, 6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#dbe2f5';
      ctx.font = `bold 18px ${SANS}`;
      ctx.fillText(String((job ? d.name : d.title) || d.project || '').slice(0, 46), 76, 24, w - 90);
      // Now, big enough to read from the next desk.
      const act = d.activity;
      const mcp = L.mcpOf(act);
      if (mcp) {
        // Out on an MCP server: whose it is fills the screen, and lights up.
        const beat = st.calm ? 0.2 : 0.16 + 0.08 * Math.sin(t * 4);
        ctx.fillStyle = `hsla(${mcp.hue}, 62%, 50%, ${beat})`;
        ctx.fillRect(0, 36, w, 104);
        drawBadge(ctx, mcp, 18, 50, 76);
        ctx.fillStyle = '#ffffff';
        ctx.font = `bold 30px ${SANS}`;
        ctx.fillText(mcp.name, 110, 84, w - 190);
        ctx.fillStyle = mcpColor(mcp, 78);
        ctx.font = `19px ${MONO}`;
        ctx.fillText(mcp.tool || verb('calling'), 110, 114, w - 126);
        ctx.font = `bold 16px ${SANS}`;
        ctx.textAlign = 'right';
        ctx.fillText('MCP', w - 16, 62);
        ctx.textAlign = 'left';
      }
      ctx.fillStyle = '#ff9d78';
      ctx.font = `bold 23px ${MONO}`;
      const dots = '.'.repeat(1 + (Math.floor(t * 2) % 3));
      if (!mcp) ctx.fillText('▸ ' + (act ? verb(act.verb) : tr('mc.busy')) + (st.calm ? '' : dots), 16, 74);
      ctx.fillStyle = '#e8edf8';
      ctx.font = `19px ${MONO}`;
      if (!mcp) ctx.fillText(String((act && act.target) || d.detail || '').slice(0, 42), 16, 102, w - 32);
      ctx.font = `17px ${MONO}`;
      const past = (d.recent || []).slice(act ? 1 : 0, mcp ? 5 : 6);
      past.forEach((r, i) => {
        const y = (mcp ? 166 : 138) + i * 25;
        ctx.globalAlpha = 1 - i * 0.14;
        ctx.fillStyle = VERB_COLOR[Math.floor(L.hash(r.verb) * VERB_COLOR.length)];
        ctx.fillText('✓ ' + verb(r.verb), 16, y, 150);
        ctx.fillStyle = '#8f9ab5';
        ctx.fillText(String(r.target || '').slice(0, 34), 172, y, w - 184);
      });
      ctx.globalAlpha = 1;
      if (d.tasks && d.tasks.total) {
        ctx.fillStyle = '#1e2333';
        ctx.fillRect(0, h - 40, w, 40);
        ctx.fillStyle = '#4ee08f';
        ctx.fillRect(0, h - 5, (w * d.tasks.done) / d.tasks.total, 5);
        ctx.font = `16px ${SANS}`;
        ctx.fillText(`${d.tasks.done}/${d.tasks.total}`, 16, h - 15);
        ctx.fillStyle = '#c9d1e8';
        ctx.fillText(String(d.tasks.doing || '').slice(0, 52), 70, h - 15, w - 84);
      }
    }
    tex.needsUpdate = true;
  }

  // ---- whiteboard + sign -------------------------------------------------------
  // The whiteboard is written with what is really going on: who needs you, and
  // the task each person has in hand. Opening it (B) shows every card.
  function drawWhiteboard() {
    if (!room.whiteboard || !st.scene || !st.layout) return;
    const need = [];
    const doing = [];
    let todo = 0;
    let done = 0;
    for (const s0 of st.layout.stations) {
      const d = s0.data;
      if (L.poseFor(s0.kind, d) === 'waiting') need.push([nameOf(s0.key), askLine(d) || d.title || d.name || '']);
      if (!d.tasks) continue;
      done += d.tasks.done;
      todo += d.tasks.total - d.tasks.done;
      if (d.tasks.doing) doing.push([nameOf(s0.key), d.tasks.doing]);
    }
    const sig = JSON.stringify([need, doing, todo, done, new Date().toDateString()]);
    if (sig === room.whiteboard.sig) return;
    room.whiteboard.sig = sig;
    const tex = room.whiteboard.tex;
    const ctx = tex.image.getContext('2d');
    const w = tex.image.width;
    const h = tex.image.height;
    const hand = '"Marker Felt", "Segoe Print", "Comic Sans MS", cursive';
    ctx.fillStyle = '#f7f8fa';
    ctx.fillRect(0, 0, w, h);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#22262e';
    ctx.font = `bold 30px ${hand}`;
    ctx.fillText(tr('office.board'), 22, 42);
    ctx.textAlign = 'right';
    ctx.font = `20px ${hand}`;
    ctx.fillStyle = '#2f6fb5';
    ctx.fillText(new Date().toLocaleDateString(), w - 22, 40);
    ctx.textAlign = 'left';
    const row = (x, y, cw, [who, what], color) => {
      ctx.fillStyle = color;
      ctx.fillRect(x, y - 19, cw, 46);
      ctx.fillStyle = '#22262e';
      ctx.font = `bold 16px ${hand}`;
      ctx.fillText(who, x + 9, y, cw - 18);
      ctx.font = `15px ${hand}`;
      ctx.fillText(String(what).length > 38 ? String(what).slice(0, 37) + '…' : what, x + 9, y + 19, cw - 18);
    };
    const cw = (w - 60) / 2;
    [[tr('mc.needYou'), need, '#ffd0c2', '#c93a1d'], [tr('office.doing'), doing, '#fff0a6', '#22262e']].forEach(([name, list, note, ink], i) => {
      const x = 20 + i * (cw + 20);
      ctx.fillStyle = ink;
      ctx.font = `bold 21px ${hand}`;
      ctx.fillText(`${name} (${list.length})`, x, 82);
      ctx.fillRect(x, 89, cw * 0.62, 2);
      list.slice(0, 4).forEach((r, k) => row(x, 120 + k * 54, cw, r, note));
      if (!list.length) {
        ctx.fillStyle = '#9aa0ab';
        ctx.font = `18px ${hand}`;
        ctx.fillText('—', x + 4, 122);
      }
    });
    ctx.fillStyle = '#1f7d49';
    ctx.font = `bold 20px ${hand}`;
    ctx.fillText(`${tr('office.todo')}: ${todo}   ·   ${tr('office.done')}: ${done}`, 22, h - 20);
    tex.needsUpdate = true;
  }

  // The plan's limits on the wall: the 5-hour session and the week, with when
  // each one renews — or runs out first, at this pace.
  function drawLimits() {
    if (!room.limits || !st.scene) return;
    const u = st.scene.usage || {};
    const sig = JSON.stringify([u, Math.floor(Date.now() / 60000)]);
    if (sig === room.limits.sig) return;
    room.limits.sig = sig;
    const tex = room.limits.tex;
    const ctx = tex.image.getContext('2d');
    const w = tex.image.width;
    const h = tex.image.height;
    ctx.fillStyle = '#0c111d';
    ctx.fillRect(0, 0, w, h);
    ctx.textAlign = 'center';
    [[tr('usage.session'), u.five], [tr('usage.week'), u.week]].forEach(([name, g], i) => {
      const x = w * (0.26 + i * 0.48);
      const y = 158;
      ctx.lineWidth = 24;
      ctx.lineCap = 'round';
      ctx.strokeStyle = '#222b40';
      ctx.beginPath();
      ctx.arc(x, y, 90, 0, Math.PI * 2);
      ctx.stroke();
      if (g && g.pct > 0) {
        ctx.strokeStyle = hex(L.ctxColor(g.pct));
        ctx.beginPath();
        ctx.arc(x, y, 90, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * g.pct) / 100);
        ctx.stroke();
      }
      ctx.fillStyle = '#f2f5fc';
      ctx.font = `bold 52px ${SANS}`;
      ctx.fillText(g ? g.pct + '%' : '—', x, y + 10);
      ctx.font = `22px ${SANS}`;
      ctx.fillStyle = '#aab4cc';
      if (g) ctx.fillText(tr('office.used', '').replace('%', '').trim(), x, y + 42);
      ctx.fillStyle = '#f2f5fc';
      ctx.font = `bold 25px ${SANS}`;
      ctx.fillText(name, x, 298, w / 2 - 20);
      ctx.font = `21px ${SANS}`;
      ctx.fillStyle = g && g.minutesLeft != null ? '#ffb547' : '#8f9ab5';
      ctx.fillText(limitNote(g), x, 330, w / 2 - 16);
    });
    tex.needsUpdate = true;
  }
  function limitNote(g) {
    if (!g) return '';
    if (g.minutesLeft != null) return tr('mc.runsOut', minutes(g.minutesLeft));
    const left = (Date.parse(g.resetsAt) - Date.now()) / 60000;
    return left > 0 ? tr('mc.resets', minutes(Math.round(left))) : '';
  }

  function drawSign() {
    if (!room.sign) return;
    const now = new Date();
    const friday = now.getDay() === 5 && now.getHours() >= 17;
    const text = (friday ? tr('office.egg.friday') : st.officeName || tr('office.sign')).toUpperCase().slice(0, 22);
    if (text === room.sign.text) return;
    room.sign.text = text;
    const c = room.sign.tex.image;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.font = 'bold 92px -apple-system, "SF Pro Display", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = '#ff6a3d';
    ctx.shadowBlur = 14;
    ctx.fillStyle = '#ff9d78';
    ctx.fillText(text, c.width / 2, c.height / 2 + 4);
    room.sign.tex.needsUpdate = true;
  }

  // ================================================================== FX =====
  // Confetti / sparks: one InstancedMesh pool; gravity, drag and spin in update.
  const FX_MAX = 240;
  let fx = null;
  function buildFx() {
    const geo = new THREE.RoundedBoxGeometry(0.06, 0.06, 0.012, 1, 0.006);
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4, metalness: 0.1, emissive: 0xffffff, emissiveIntensity: 0.35 });
    const im = new THREE.InstancedMesh(geo, mat, FX_MAX);
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    im.setColorAt(0, new THREE.Color(0xffffff));
    im.count = 0;
    im.frustumCulled = false;
    scene3.add(im);
    fx = { im, parts: [], m4: new THREE.Matrix4(), q: new THREE.Quaternion(), e: new THREE.Euler(), s: new THREE.Vector3() };
  }
  function burstAt(pos, color, n) {
    if (!fx || st.calm) return;
    for (let i = 0; i < n && fx.parts.length < FX_MAX; i++) {
      fx.parts.push({
        p: pos.clone(),
        v: new THREE.Vector3((Math.random() - 0.5) * 2.6, 2 + Math.random() * 2.4, (Math.random() - 0.5) * 2.6),
        r: new THREE.Vector3(Math.random() * 6, Math.random() * 6, Math.random() * 6),
        life: 0,
        max: 1.1 + Math.random() * 0.6,
        color: new THREE.Color(color).offsetHSL((Math.random() - 0.5) * 0.08, 0, (Math.random() - 0.5) * 0.15),
      });
    }
  }
  function updateFx(dt) {
    if (!fx) return;
    const { im, parts, m4, q, e } = fx;
    let n = 0;
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.life += dt;
      if (p.life >= p.max || p.p.y < 0.01) {
        parts.splice(i, 1);
        continue;
      }
      p.v.y -= 6.5 * dt;
      p.v.multiplyScalar(1 - 0.8 * dt);
      p.p.addScaledVector(p.v, dt);
      e.set(p.r.x * p.life, p.r.y * p.life, p.r.z * p.life);
      q.setFromEuler(e);
      const k = 1 - Math.pow(p.life / p.max, 3);
      m4.compose(p.p, q, fx.s.set(k, k, k));
      im.setMatrixAt(n, m4);
      im.setColorAt(n, p.color);
      n++;
    }
    im.count = n;
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
  }

  // Camera shake: an offset added for the render only, decaying fast.
  const shake = { amp: 0 };
  function kick(a) {
    if (!st.calm) shake.amp = Math.min(0.12, shake.amp + a);
  }

  // ========================================================== the scene =====
  function applyScene(next) {
    const prev = st.scene;
    st.scene = next;
    const lay = L.officeLayout(next, st.seats);
    st.layout = lay;
    st.campus = L.campus(next, lay, !!P && st.gameRoom && st.webgl);
    const guests = st.campus.stations;
    st.everyone = lay.stations.concat(guests);
    // Helpers draw from the same pool, so nobody shares a name with a desk.
    const helperKeys = [];
    for (const s0 of lay.stations) {
      if (s0.kind === 'session') for (const x of L.helperSeats(s0.data.agents)) helperKeys.push('agent:' + x.agent.id);
    }
    const given = {};
    for (const s0 of lay.stations) {
      const own = st.custom[s0.key] || (s0.data && s0.data.label);
      if (own) given[s0.key] = own;
    }
    st.names = L.assignNames(lay.stations.map((s) => s.key).concat(helperKeys), given);
    const faces = st.cast;
    st.cast = L.castFor(st.names, st.cast);
    if (guests.length) {
      // After Claude's people, whose names and faces must not change because
      // someone opened another tool.
      const theirs = guests.flatMap((s0) => [s0.key, ...L.helperSeats(s0.data.agents).map((x) => 'agent:' + x.agent.id)]);
      const ours = Object.keys(st.names);
      const named = { ...st.names };
      for (const s0 of guests) if (st.custom[s0.key]) named[s0.key] = st.custom[s0.key];
      st.names = L.assignNames(ours.concat(theirs), named);
      st.cast = L.castFor(st.names, { ...faces, ...st.cast });
    }
    if (!st.webgl || !scene3) return renderHud();
    const sig = JSON.stringify([st.campus.games, st.campus.wings]);
    if (Math.abs(lay.W - room.W) > 0.01 || Math.abs(lay.D - room.D) > 0.01 || sig !== room.sig) {
      const grown = room.sig && Math.abs(st.campus.W - room.all) > 0.01;
      room.sig = sig;
      room.all = st.campus.W;
      endActs();
      buildRoom(lay.W, lay.D);
      if (prev && grown && !st.focus) frameAll(false);
      drawSign();
    }
    const seen = new Set();
    for (const s0 of st.everyone) {
      seen.add(s0.key);
      const isNew = !stations.has(s0.key);
      const s = stations.get(s0.key) || createStation(s0);
      // Walks in; whoever was already at work when we first looked (at Claude's
      // sessions, at another squad, at a wider scope) is found seated.
      const news = s0.kind === 'guest' ? prev && prev.guests && prev.scoped === next.scoped : prev;
      if (isNew && news && !st.calm) s.arriving = true;
      if (!drag || drag.key !== s0.key) s.target.set(s0.x, 0, s0.z);
      s.rotY = s0.rotY;
      if (!s.placed) {
        s.group.position.copy(s.target);
        s.group.rotation.y = s0.rotY;
        s.placed = true;
      }
      s.data = s0.data;
      s.kind = s0.kind;
      s.squad = s0.squad || 'claude';
      // Nobody tells us how full another tool's context is, so no glass there.
      s.desk.hourglass.group.visible = s0.kind !== 'guest';
      const pose = L.poseFor(s0.kind, s0.data);
      if (pose !== s.pose) {
        s.pose = pose;
        s.screenAt = -1; // redraw now
      }
      syncHelpers(s);
      syncPets(s);
    }
    for (const [key, s] of stations) {
      if (!seen.has(key)) {
        burstAt(s.group.position.clone().setY(1.2), 0x8a93a6, 20);
        if (s.kind !== 'guest' || (prev && prev.scoped === next.scoped)) walkOut(s);
        stations.delete(key);
        disposeStation(s);
      }
    }
    drawWhiteboard();
    drawLimits();
    drawSign();
    if (st.focus && !stations.has(st.focus)) st.focus = null;
    for (const ev of L.diffEvents(prev, next)) onEvent(ev);
    // The first look at the other squads finds people already at work: no news.
    if (prev && prev.guests && next.guests) {
      const flat = (sc) => ({ sessions: sc.guests.flatMap((q) => q.sessions) });
      if (prev.scoped === next.scoped) for (const ev of L.diffEvents(flat(prev), flat(next))) onEvent(ev, 'guest:');
    }
    if (!prev) frameAll(true);
    renderSoon();
  }

  function entityData(key) {
    const s = key && stations.get(key);
    if (s) return s.data;
    if (!key || !st.scene) return null;
    const i = key.indexOf(':');
    const kind = key.slice(0, i);
    const id = key.slice(i + 1);
    if (kind === 'session') return st.scene.sessions.find((x) => x.id === id) || null;
    if (kind === 'job') return (st.scene.jobs || []).find((x) => x.short === id) || null;
    return null;
  }
  const nameOf = (key) => st.names[key] || '';

  function onEvent(ev, kind) {
    const key = ev.sid ? (kind || 'session:') + ev.sid : ev.job ? 'job:' + ev.job : '';
    const s = stations.get(key);
    const at = s ? s.group.position.clone().setY(1.4) : null;
    const who = nameOf(key) || ev.name;
    let text = '';
    let tone = 'info';
    switch (ev.kind) {
      case 'start':
        text = tr('office.ev.start', who, ev.name);
        tone = 'ok';
        if (at) burstAt(at, 0xffd166, 40);
        kick(0.03);
        break;
      case 'end':
        text = tr('office.ev.end', who);
        tone = 'mute';
        break;
      case 'waiting':
        text = tr('office.ev.waiting', who);
        tone = 'warn';
        if (at) burstAt(at, 0xffc24b, 26);
        kick(0.06);
        break;
      case 'idle':
        text = tr('office.ev.idle', who);
        tone = 'ok';
        if (at) burstAt(at, 0x4ee08f, 14);
        break;
      case 'agent':
        text = tr('office.ev.agent', who, ev.text);
        tone = 'agent';
        if (s) s.wants = Date.now(); // work enough to borrow someone (see the breaks)
        if (s && s.kind === 'session') {
          // The orchestrator goes over and says what it wants done.
          const h = s.helpers.get(ev.aid);
          if (h) {
            const p = spot(s, { x: h.group.position.x, z: h.group.position.z });
            const say = String(ev.detail || ev.text || '').slice(0, 90);
            sendTo(s, spot(s, { x: h.group.position.x, z: h.group.position.z + 0.85 }), {
              face: p, act: 'talk', stay: 4.5, onArrive: () => (s.say = { text: say, until: Date.now() + 4500 }),
            });
          }
        }
        break;
      case 'agentDone':
        text = tr('office.ev.agentDone', ev.text, who);
        tone = 'mute';
        break;
      case 'activity':
        if (s && ev.verb === 'calling') deliver(s, { verb: ev.verb, target: ev.text });
        return; // the screen shows it
      case 'tasks':
        if (s && s.kind === 'session') toBoard(s, ev.text || tr('office.say.tasks', ev.done, ev.total));
        return; // the board shows it; the feed does not need to
      case 'memory': {
        const file = String(ev.text || '');
        let known = null;
        for (const sh of st.memories || []) known = known || sh.items.find((i) => i.file.endsWith('/' + file) || i.file.endsWith('\\' + file));
        const name = known ? known.name : file.replace(/\.md$/, '').replace(/[-_]+/g, ' ');
        st.memoryUse[file] = { key, at: Date.now(), wrote: ev.verb === 'editing' };
        if (s) toShelf(s, (ev.verb === 'editing' ? '✎ ' : '📖 ') + name);
        text = tr(ev.verb === 'editing' ? 'office.ev.memoryWrite' : 'office.ev.memoryRead', who, name);
        if (ev.verb === 'editing') vscode.postMessage({ type: 'memories' }); // the shelf may have grown
        break;
      }
      case 'jobBlocked':
        text = tr('office.ev.jobBlocked', who);
        tone = 'warn';
        if (at) burstAt(at, 0xffc24b, 26);
        kick(0.06);
        break;
      case 'jobDone':
        text = tr('office.ev.jobDone', who);
        tone = 'ok';
        break;
      default:
        return;
    }
    st.feed.unshift({ at: Date.now(), text, tone, key });
    st.feed = st.feed.slice(0, 6);
  }

  // ================================================================ camera ===
  const fly = { active: false, target: new THREE.Vector3(), cam: new THREE.Vector3() };
  function flyTo(target, distance) {
    const dir = camera.position.clone().sub(controls.target).normalize();
    if (dir.y < 0.45) dir.y = 0.45;
    dir.normalize();
    fly.target.copy(target);
    fly.cam.copy(target).addScaledVector(dir, distance);
    fly.active = true;
  }
  function frameAll(instant) {
    if (!camera) return;
    const lay = st.layout || { W: 12, D: 10 };
    const c = st.campus;
    const wide = c && c.cx;
    const d = Math.max(wide ? c.W * 0.97 : lay.W, lay.D * 1.25) * 1.1 + 2.9;
    // Offices in a row are seen from nearer the front, or the last one hides the rest.
    const target = new THREE.Vector3(wide ? c.cx - 1.2 : 0.6, 0.6, 0);
    const cam = wide ? new THREE.Vector3(c.cx + d * 0.34, d * 0.6, d * 0.94) : new THREE.Vector3(d * 0.6, d * 0.62, d * 0.8);
    if (instant) {
      controls.target.copy(target);
      camera.position.copy(cam);
      fly.active = false;
    } else {
      fly.target.copy(target);
      fly.cam.copy(cam);
      fly.active = true;
    }
  }
  function focus(key, opts) {
    if (st.focus !== key) st.renaming = '';
    st.focus = key;
    if (key && !key.startsWith('job:')) askTalk(key.slice(key.indexOf(':') + 1));
    save();
    const s = key && stations.get(key);
    if (s && !(opts && opts.noFly)) {
      // Aim at the person, not the desk centre.
      const p = drawn(s).head.getWorldPosition(new THREE.Vector3());
      p.y = 1.0;
      flyTo(p, 8);
    }
    if (!key && !(opts && opts.noFly)) frameAll(false);
    renderHud();
  }
  function step(dir) {
    const order = L.focusOrder(st.scene);
    if (!order.length) return;
    const i = order.indexOf(st.focus);
    const n = i < 0 ? (dir > 0 ? 0 : order.length - 1) : (i + dir + order.length) % order.length;
    focus(order[n]);
  }
  function nextWaiting() {
    if (!st.scene) return;
    const keys = st.scene.sessions
      .filter((s) => s.waiting)
      .map((s) => 'session:' + s.id)
      .concat((st.scene.jobs || []).filter((j) => j.blocked).map((j) => 'job:' + j.short))
      .concat((st.scene.guests || []).flatMap((q) => q.sessions).filter((s) => s.waiting).map((s) => 'guest:' + s.id));
    if (!keys.length) return flash(tr('mc.noneWaiting'));
    const i = keys.indexOf(st.focus);
    focus(keys[(i + 1) % keys.length]);
  }

  // With the detail panel open, shift the projection so the focused desk sits in
  // the middle of what is left of the screen, not behind the panel.
  const offset = { cur: 0 };
  function updateOffset(dt) {
    const panel = hud.querySelector('.detail');
    const goal = panel && window.innerWidth > 720 ? (panel.offsetWidth + 14) / 2 : 0;
    const prev = offset.cur;
    const from = offset.cur < 0 ? 0 : offset.cur;
    offset.cur = Math.abs(goal - from) < 0.5 ? goal : damp(from, goal, 6, dt);
    if (prev === offset.cur) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (offset.cur > 0.5) camera.setViewOffset(w, h, offset.cur, 0, w, h);
    else camera.clearViewOffset();
  }

  // Cutaway: a wall between the camera and the room fades out, like a dollhouse.
  const wallWas = new Map(); // material -> how it was before its wall was cut away
  function updateWalls(dt) {
    for (const wall of room.walls) {
      const camSide = wall.userData.axis === 'x' ? camera.position.x - wall.userData.plane : camera.position.z - wall.userData.plane;
      const goal = camSide < 0.2 ? 0.08 : 1;
      const cur = wall.userData.opacity == null ? 1 : wall.userData.opacity;
      if (cur === goal) continue;
      const next = damp(cur, goal, 8, dt);
      const o = Math.abs(next - goal) < 0.005 ? goal : next;
      wall.userData.opacity = o;
      wall.traverse((m) => {
        if (!m.isMesh || m.material === LIB.mat.glass) return;
        // A shared material would fade every desk in the office too; the wall
        // takes its own copy the first time it is cut away.
        if (!room.ownSet.has(m.material)) m.material = own(m.material.clone());
        // The skies cross-fade on their own every frame; the wall only dims them.
        if (m === room.skyDay || m === room.skyNight) return void (m.material.opacity *= o);
        // Back to what each one was: the sign, for one, is see-through by nature.
        // Kept by material: the pieces of one wall share theirs.
        let was = wallWas.get(m.material);
        if (!was) wallWas.set(m.material, (was = { t: m.material.transparent, o: m.material.opacity, d: m.material.depthWrite }));
        m.material.transparent = o < 1 || was.t;
        m.material.opacity = was.o * o;
        m.material.depthWrite = o >= 1 && was.d;
      });
    }
  }

  // =============================================================== picking ===
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let downAt = null;

  // Arranging desks: in arrange mode a desk follows the pointer over the floor,
  // and dropping it on another one swaps the two. The order goes to the host,
  // which remembers it across windows and restarts.
  let drag = null;
  const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const floorHit = new THREE.Vector3();
  function moveDrag(x, y) {
    const s = stations.get(drag.key);
    if (!s) return endDrag(false);
    ndc.set((x / window.innerWidth) * 2 - 1, -(y / window.innerHeight) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    if (!ray.ray.intersectPlane(floorPlane, floorHit)) return;
    const lim = (v, half) => THREE.MathUtils.clamp(v, -half + 0.9, half - 0.9);
    s.target.set(lim(floorHit.x, room.W / 2), 0, lim(floorHit.z, room.D / 2));
    let best = 1.6;
    drag.over = null;
    for (const o of st.layout.stations) {
      const dist = Math.hypot(o.x - s.target.x, o.z - s.target.z);
      if (o.key !== drag.key && dist < best) {
        best = dist;
        drag.over = o.key;
      }
    }
  }
  function endDrag(commit) {
    if (!drag) return;
    const { key, over } = drag;
    drag = null;
    controls.enabled = true;
    if (commit && over) {
      st.seats = L.swapOrder(st.layout.stations.map((s) => s.key), key, over);
      vscode.postMessage({ type: 'arrange', seats: st.seats });
    }
    if (st.scene) applyScene(st.scene); // everyone walks to their place
  }
  function toggleArrange() {
    st.arrange = !st.arrange;
    if (!st.arrange) endDrag(false);
    if (st.arrange) flash(tr('office.arrangeHint'));
    renderHud();
  }
  // One sheet at a time over the office: questions, board, memories, new agent.
  function openPanel(name) {
    st.panel = st.panel === name ? '' : name;
    if (st.panel === 'board') vscode.postMessage({ type: 'board' });
    if (st.panel === 'memory') vscode.postMessage({ type: 'memories' });
    if (st.panel === 'hire') vscode.postMessage({ type: 'places' });
    if (st.panel === 'inbox') for (const s of waitingSessions()) askTalk(s.id);
    renderHud();
    const first = st.panel && hud.querySelector('.sheet [data-draft]');
    if (first && st.panel === 'hire') first.focus();
  }
  const waitingSessions = () => ((st.scene && st.scene.sessions) || []).filter((s) => s.waiting);
  // The conversation behind a desk, fetched when it is looked at and again when
  // the session moves.
  function askTalk(sid) {
    vscode.postMessage({ type: 'talk', sid });
  }
  function pickAt(x, y) {
    if (!camera) return null;
    ndc.set((x / window.innerWidth) * 2 - 1, -(y / window.innerHeight) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const targets = [];
    for (const s of stations.values()) {
      targets.push(s.hit);
      if (s.human) targets.push(s.human.hit);
      for (const h of s.helpers.values()) if (h.human) targets.push(h.human.hit);
    }
    if (room.door) targets.push(room.door.hit);
    if (room.limits) targets.push(room.limits.face);
    if (room.clock) targets.push(room.clock.face);
    if (room.lamp) targets.push(room.lamp);
    for (const s of stations.values()) for (const p of s.pets ? s.pets.values() : []) if (p.hit) targets.push(p.hit);
    if (room.whiteboard) targets.push(room.whiteboard.face);
    for (const u of room.shelves || []) if (u.group.visible) targets.push(u.hit);
    // What hangs on a wall that is cut away cannot be seen, so it takes no clicks.
    const hidden = (o) => {
      for (; o; o = o.parent) if (o.userData.opacity != null && o.userData.opacity < 0.5) return true;
      return false;
    };
    const hit = ray.intersectObjects(targets, false).find((h) => !hidden(h.object));
    return hit ? hit.object.userData.pick : null;
  }
  canvas.addEventListener('pointerdown', (ev) => {
    downAt = { x: ev.clientX, y: ev.clientY };
    if (!st.arrange || ev.button !== 0) return;
    const k = pickAt(ev.clientX, ev.clientY);
    if (!stations.has(k) || k.startsWith('guest:')) return;
    // This listener runs before OrbitControls' own, so the camera stays put.
    controls.enabled = false;
    drag = { key: k, over: null };
    try {
      canvas.setPointerCapture(ev.pointerId);
    } catch (e) {
      /* the pointer is already gone */
    }
  });
  canvas.addEventListener('pointercancel', () => {
    downAt = null;
    endDrag(false);
  });
  canvas.addEventListener('pointerup', (ev) => {
    if (!downAt) return;
    const moved = Math.hypot(ev.clientX - downAt.x, ev.clientY - downAt.y);
    downAt = null;
    if (drag) {
      endDrag(moved > 8);
      if (moved > 8) return;
    }
    if (moved > 8) return;
    const k = pickAt(ev.clientX, ev.clientY);
    if (k === BOARD) return openPanel('board');
    if (k === SHELF) return openPanel('memory');
    if (k === DOOR) return openPanel('hire');
    if (k === LIMITS) return vscode.postMessage({ type: 'openSidebar' });
    if (k === CLOCK) return pokeClock();
    if (k === LAMP) return toggleDay();
    if (k && k.startsWith('@pet:')) return strokePet(k.slice(5));
    const s = k && stations.get(k);
    if (s) burstAt(s.group.position.clone().setY(1.8), 0xff8a5c, 8);
    focus(k || null, k ? undefined : { noFly: !st.focus });
  });
  canvas.addEventListener('dblclick', (ev) => {
    const k = pickAt(ev.clientX, ev.clientY);
    if (stations.has(k)) primary(k);
  });
  let hoverPending = null;
  canvas.addEventListener('pointermove', (ev) => {
    if (drag) return moveDrag(ev.clientX, ev.clientY);
    hoverPending = { x: ev.clientX, y: ev.clientY };
  });
  canvas.addEventListener('pointerleave', () => {
    hoverPending = null;
    st.hover = null;
    canvas.style.cursor = '';
  });
  // Name chips move and are rewritten all the time, so press and release are
  // matched by whose chip it was, not by the element.
  let chipDown = null;
  const chipKey = (ev) => {
    const el = ev.target.closest && ev.target.closest('[data-key]');
    return el && el.getAttribute('data-key');
  };
  labels.addEventListener('pointerdown', (ev) => (chipDown = { key: chipKey(ev), x: ev.clientX, y: ev.clientY }));
  window.addEventListener('pointerup', (ev) => {
    const d = chipDown;
    chipDown = null;
    if (!d || !d.key || Math.hypot(ev.clientX - d.x, ev.clientY - d.y) > 8) return;
    if (d.key === DOOR) openPanel('hire');
    else focus(d.key);
  });

  // =============================================================== actions ===
  function sessionParams(s) {
    return {
      sid: s.id,
      cwd: s.cwd,
      kind: s.kind || '',
      alive: s.alive ? '1' : '',
      tmux: s.alive && s.tmux ? s.tmux : '',
      pid: s.pid || 0,
      workspace: s.isWorkspace ? '1' : '',
      name: s.title || s.id,
      bridge: s.remote || '',
    };
  }
  const send = (act, params) => vscode.postMessage({ type: 'act', act, params });
  function primary(key) {
    const d = entityData(key);
    if (!d) return;
    if (key.startsWith('guest:')) return vscode.postMessage({ type: 'guest', act: 'open', sid: d.id });
    if (key.startsWith('job:')) send('jobAction', { verb: 'attach', short: d.short });
    else send('resumeSession', sessionParams(d));
  }

  function toggleDay() {
    st.day = !st.day;
    save();
    kick(0.02);
    renderHud();
  }
  function toggleRotate() {
    st.autoRotate = !st.autoRotate;
    save();
    renderHud();
  }

  // ---- answering ------------------------------------------------------------------
  const failText = (reason) => {
    switch (reason) {
      case 'gone': return tr('office.fail.gone');
      case 'busy': return tr('office.fail.busy');
      case 'unreachable': return tr('office.fail.unreachable');
      case 'changed': return tr('office.fail.changed');
      case 'asking': return tr('office.fail.asking');
      case 'invalid': return tr('office.fail.invalid');
      case 'elsewhere': return tr('office.fail.elsewhere');
      case 'missing': return tr('office.fail.missing');
      case 'folder': return tr('office.fail.folder');
      case 'task': return tr('office.fail.task');
      default: return tr('office.fail.failed');
    }
  };
  const sayKey = (key) => 'say:' + key;
  function reply(sid, body, what) {
    if (st.sending[sid]) return;
    st.sending[sid] = Date.now();
    st.sent[sid] = what;
    vscode.postMessage({ type: 'reply', sid, ...body });
    renderHud();
    // The host always answers; this only covers a webview that lost the message.
    setTimeout(() => {
      if (st.sending[sid]) onReplied({ sid, ok: false, reason: 'failed' });
    }, 60000); // another tool may have to be started first
  }
  function onReplied(m) {
    const what = st.sent[m.sid] || {};
    delete st.sending[m.sid];
    if (m.ok) {
      for (const k of what.drafts || []) delete st.drafts[k];
      flash(m.note === 'pasted' ? tr('office.guest.pasted') : tr('office.sent', nameOf('session:' + m.sid) || nameOf('guest:' + m.sid)));
    } else {
      delete st.sent[m.sid];
      flash(failText(m.reason));
      askTalk(m.sid);
    }
    renderHud();
  }
  const pickKey = (ask, i) => ask.id + ':' + i;
  function sendAnswers(s) {
    const ask = s.ask;
    const text = (st.drafts['ask:' + s.id] || '').trim();
    const lone = ask.questions.length === 1 && !ask.questions[0].multi;
    const answers = ask.questions.map((q, i) => (lone && text ? { picks: [], text } : { picks: st.picks[pickKey(ask, i)] || [] }));
    if (answers.some((a) => !a.text && !a.picks.length)) return flash(tr('office.answerAll'));
    reply(s.id, { askId: ask.id, answers }, { ask: ask.id, drafts: ['ask:' + s.id] });
  }
  function submitDraft(id) {
    const text = (st.drafts[id] || '').trim();
    if (id.startsWith('ask:')) {
      const s = entityData('session:' + id.slice(4)) || entityData('guest:' + id.slice(4));
      if (s && s.ask && text) sendAnswers(s);
    } else if (id.startsWith('menu:')) {
      const sid = id.slice(5);
      const menu = st.talk[sid] && st.talk[sid].menu;
      const o = menu && menu.options.find((x) => x.text);
      if (o && text) reply(sid, { menu, n: o.n, text }, { drafts: [id] });
    } else if (id.startsWith('say:')) {
      const key = id.slice(4);
      if (text) reply(key.slice(key.indexOf(':') + 1), { text }, { drafts: [id] });
    } else if (id === 'rename') {
      const key = st.renaming;
      st.renaming = '';
      if (!key) return;
      if (text) st.custom[key] = text.slice(0, 24);
      else delete st.custom[key];
      vscode.postMessage({ type: 'rename', key, name: text });
      if (st.scene) applyScene(st.scene);
      renderHud();
    } else if (id.startsWith('hire')) {
      vscode.postMessage({ type: 'hire', name: st.drafts['hire.name'] || '', task: st.drafts['hire.task'] || '', cwd: st.drafts['hire.cwd'] || st.places[0] || '', perm: st.drafts['hire.perm'] || '', crew: st.drafts['hire.crew'] || 'claude' });
    }
  }

  hud.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-do]');
    if (!b || b.disabled) return;
    const what = b.getAttribute('data-do');
    const key = b.getAttribute('data-key') || st.focus;
    const n = Number(b.getAttribute('data-n'));
    switch (what) {
      case 'focus':
        st.panel = '';
        return focus(key);
      case 'overview':
      case 'close':
        return focus(null);
      case 'daynight':
        return toggleDay();
      case 'panel':
        return openPanel(b.getAttribute('data-panel'));
      case 'arrange':
        return toggleArrange();
      case 'scope':
        return vscode.postMessage({ type: 'scope' });
      case 'send':
        return submitDraft(b.getAttribute('data-id'));
      case 'memory':
        return vscode.postMessage({ type: 'openMemory', file: b.getAttribute('data-file') });
      case 'rename':
        st.renaming = key;
        st.drafts.rename = nameOf(key);
        renderHud();
        {
          const el = hud.querySelector('[data-draft="rename"]');
          if (el) el.select();
        }
        return;
    }
    const d = entityData(key);
    if (!d) return;
    if (what === 'open') return primary(key);
    if (what === 'pets') {
      st.petsOpen = !st.petsOpen;
      return renderHud();
    }
    if (what === 'pet') {
      const coat = b.getAttribute('data-coat');
      const mine = st.pets[key] || [];
      st.pets[key] = mine.includes(coat) ? mine.filter((c) => c !== coat) : mine.concat(coat);
      vscode.postMessage({ type: 'pets', key, coats: st.pets[key] });
      const s = stations.get(key);
      if (s) syncPets(s);
      return renderHud();
    }
    // Dismissing ends the real session. The host asks to confirm, natively.
    if (what === 'fire') {
      if (key.startsWith('guest:')) return vscode.postMessage({ type: 'guest', act: 'fire', sid: d.id, name: nameOf(key) });
      if (key.startsWith('job:')) return send('jobAction', { verb: d.done ? 'rm' : 'stop', short: d.short });
      return send('killSession', { ...sessionParams(d), name: nameOf(key) + (d.title ? ' · ' + d.title : '') });
    }
    if (what === 'pick' && d.ask) {
      const i = Number(b.getAttribute('data-q'));
      const q = d.ask.questions[i];
      const k = pickKey(d.ask, i);
      const cur = st.picks[k] || [];
      if (q.multi) st.picks[k] = cur.includes(n) ? cur.filter((x) => x !== n) : cur.concat(n);
      else st.picks[k] = [n];
      // One simple question: choosing is answering.
      if (d.ask.questions.length === 1 && !q.multi) {
        delete st.drafts['ask:' + d.id];
        return sendAnswers(d);
      }
      return renderHud();
    }
    if (what === 'answers' && d.ask) return sendAnswers(d);
    if (what === 'menu') {
      const menu = st.talk[d.id] && st.talk[d.id].menu;
      if (menu) reply(d.id, { menu, n }, {});
    }
  });

  // Typing. The HUD is redrawn from strings, so what is typed lives in st.drafts.
  let composing = false;
  let typedAt = 0;
  hud.addEventListener('compositionstart', () => (composing = true));
  hud.addEventListener('compositionend', () => (composing = false));
  hud.addEventListener('input', (ev) => {
    const id = ev.target.getAttribute && ev.target.getAttribute('data-draft');
    if (!id) return;
    typedAt = Date.now();
    st.drafts[id] = ev.target.value;
    grow(ev.target);
    if (id === 'find' || id === 'hire.crew') renderHud();
  });
  function grow(el) {
    if (el.tagName !== 'TEXTAREA') return;
    el.style.height = 'auto';
    el.style.height = Math.min(150, el.scrollHeight + 2) + 'px';
  }

  window.addEventListener('keydown', (ev) => {
    const field = ev.target && ev.target.getAttribute && ev.target.getAttribute('data-draft');
    if (field) {
      if (ev.key === 'Escape') {
        if (ev.isComposing || composing) return; // it only cancels the accent
        const sheetField = st.panel && !st.renaming;
        st.renaming = '';
        ev.target.blur();
        if (sheetField) openPanel(st.panel); // closes it; what was typed is kept
        else renderHud();
      } else if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing && !composing && !['hire.cwd', 'hire.perm', 'hire.crew'].includes(field)) {
        ev.preventDefault();
        submitDraft(field);
      }
      return; // a letter typed here is a letter, not a shortcut
    }
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (codeKey(ev.key)) return ev.preventDefault();
    const onButton = ev.target && ev.target.closest && ev.target.closest('button');
    const k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
    if (k === 'Escape') {
      if (st.panel) openPanel(st.panel);
      else if (st.arrange) toggleArrange();
      else focus(null);
      return;
    }
    // Inside a sheet, Tab and the arrows belong to the sheet.
    if (st.panel && (k === 'Tab' || k.startsWith('Arrow') || k === 'Enter' || k === ' ')) return;
    if (k === 'ArrowRight' || k === 'ArrowDown') step(1);
    else if (k === 'ArrowLeft' || k === 'ArrowUp') step(-1);
    else if (k === 'Enter' && st.focus && !onButton) {
      const el = hud.querySelector('.detail [data-draft]');
      if (el) el.focus();
      else primary(st.focus);
    } else if (k === 'q') openPanel('inbox');
    else if (k === 'b') openPanel('board');
    else if (k === 'm') openPanel('memory');
    else if (k === 'c') openPanel('hire');
    else if (k === 'o') toggleArrange();
    else if (k === 'w') nextWaiting();
    else if (k === 'n') toggleDay();
    else if (k === ' ' && !onButton) toggleRotate();
    else if (k === 'f') frameAll(false);
    else if (k === 'g') toggleTuning();
    else return;
    ev.preventDefault();
  });

  // =================================================================== HUD ===
  let flashMsg = '';
  let flashTimer = null;
  function flash(msg) {
    flashMsg = msg;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      flashMsg = '';
      renderSoon();
    }, 2200);
    renderHud();
  }
  function makeLabel(cls) {
    const el = document.createElement('div');
    el.className = 'lbl ' + (cls || '');
    labels.appendChild(el);
    return el;
  }

  function gaugeSvg(pct, color) {
    const r = 15;
    const c = 2 * Math.PI * r;
    const off = c * (1 - Math.max(0, Math.min(100, pct)) / 100);
    return (
      `<svg viewBox="0 0 40 40" class="ring"><circle cx="20" cy="20" r="${r}" class="trk"/>` +
      `<circle cx="20" cy="20" r="${r}" class="val" style="stroke:${color};stroke-dasharray:${c.toFixed(1)};stroke-dashoffset:${off.toFixed(1)}"/></svg>`
    );
  }
  function gauge(label, g) {
    if (!g) return '';
    const color = hex(L.ctxColor(g.pct));
    const sub = limitNote(g);
    return `<div class="gauge">${gaugeSvg(g.pct, color)}<div class="gv"><b>${esc(tr('office.used', g.pct))}</b><span>${esc(label)}</span>${sub ? `<em>${esc(sub)}</em>` : ''}</div></div>`;
  }
  const meter = (pct, color, label) =>
    `<div class="meter"><div class="mt"><span>${esc(label)}</span><b>${pct}%</b></div>` +
    `<div class="bar"><i style="width:${Math.max(0, Math.min(100, pct))}%;background:${color}"></i></div></div>`;

  // What a waiting session wants, in a line.
  function askTitle(d) {
    if (d.ask && d.ask.tool === 'ExitPlanMode') return tr('office.ask.plan');
    if (d.ask) return tr('office.ask.question');
    if (/permission/i.test(d.waitingFor || '')) return tr('office.ask.permission');
    return tr('status.waiting');
  }
  function askLine(d) {
    if (d.question) return d.question;
    if (d.needs) return d.needs;
    if (d.ask && d.ask.plan) return d.ask.plan.split('\n').find((l) => l.trim()) || '';
    if (/permission/i.test(d.waitingFor || '') && d.activity) return `${verb(d.activity.verb)} ${d.activity.target}`;
    return '';
  }

  // Claude writes markdown; this renders the little of it a chat needs. Escaped
  // first, so nothing in a message can become markup of its own.
  function rich(text) {
    return esc(text)
      .replace(/&#96;/g, '`') // harmless in text, and the marks below need it
      .replace(/```[^\n]*\n([\s\S]*?)(?:```|$)/g, (_, c) => `<pre>${c.trimEnd()}</pre>`)
      .replace(/\s*(<pre>|<\/pre>)\s*/g, '$1')
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
      .replace(/^#{1,4} (.+)$/gm, '<b>$1</b>');
  }

  // Claude Code's own dialogs are always in English. What is shown is translated
  // where the wording is known; what is sent back is the original.
  function menuText(label) {
    if (/^yes$/i.test(label)) return tr('office.menu.yes');
    if (/^no$/i.test(label)) return tr('office.menu.no');
    if (/^yes, and (switch to|use) auto mode/i.test(label)) return tr('office.menu.auto');
    if (/^yes, manually approve edits/i.test(label)) return tr('office.menu.manual');
    const m = /^yes, and (?:always allow|don.t ask again for) (.+)$/i.exec(label);
    return m ? tr('office.menu.always', m[1]) : label;
  }
  const menuBody = (body) =>
    body.split('\n').map((l) => {
      if (/^do you want to proceed\?$|^would you like to proceed\?$/i.test(l)) return tr('office.menu.proceed');
      if (/^bash command$/i.test(l)) return tr('office.menu.bash');
      if (/^here is claude.s plan:$/i.test(l)) return tr('office.menu.plan');
      return l;
    }).join('\n');
  function permText(mode) {
    switch (mode) {
      case 'default': case 'manual': return tr('office.perm.ask');
      case 'acceptEdits': return tr('office.perm.edits');
      case 'plan': return tr('office.perm.plan');
      case 'auto': return tr('office.perm.auto');
      case 'bypassPermissions': return tr('office.perm.bypass');
      default: return '';
    }
  }

  function field(id, placeholder, opts) {
    const o = opts || {};
    const busy = o.sid && st.sending[o.sid];
    return (
      `<div class="say"><textarea rows="${o.rows || 1}" data-draft="${esc(id)}" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}"></textarea>` +
      `<button class="go" data-do="send" data-id="${esc(id)}" ${busy ? 'disabled' : ''} aria-label="${esc(tr('office.send'))}" title="${esc(tr('office.send'))} (↵)">↑</button></div>`
    );
  }

  // The question itself, answerable: the same block in the panel and the inbox.
  function askHtml(key, d) {
    if (key.startsWith('guest:') && !(st.talk[d.id] && st.talk[d.id].channel)) {
      let g = `<div class="ask"><b class="kind">${esc(askTitle(d))}</b>`;
      for (const q of (d.ask && d.ask.questions) || []) {
        g += `<p class="q">${esc(q.question)}</p><ul class="seen">${q.options.map((o) => `<li>${esc(o.label)}</li>`).join('')}</ul>`;
      }
      if (!d.ask && d.activity) g += `<p class="q">${esc(verb(d.activity.verb))} ${esc(d.activity.target)}</p>`;
      return g + `<p class="hintline">${esc(tr('office.guest.answer', d.tool))}</p><button class="pri" ${attrs({ do: 'open', key })}>${esc(tr('office.openToAnswer'))}</button></div>`;
    }
    if (key.startsWith('job:')) {
      return (
        `<div class="ask"><p class="q">${esc(d.needs || d.detail)}</p>` +
        (d.suggestedReply ? `<p class="hintline">${esc(tr('mc.suggested'))}: “${esc(d.suggestedReply)}”</p>` : '') +
        `<button class="pri" ${attrs({ do: 'open', key })}>${esc(tr('office.openToAnswer'))}</button></div>`
      );
    }
    const talk = st.talk[d.id];
    const busy = !!st.sending[d.id];
    const off = busy ? 'disabled' : '';
    let h = `<div class="ask"><b class="kind">${esc(askTitle(d))}</b>`;
    const sent = st.sent[d.id];
    if (!busy && sent && sent.ask && d.ask && sent.ask === d.ask.id) {
      return h + `<p class="q">${esc(tr('office.delivered'))}</p></div>`;
    }
    const unreachable = talk && !talk.channel;
    if (d.ask && d.ask.questions.length) {
      const many = d.ask.questions.length > 1;
      let confirm = many;
      d.ask.questions.forEach((q, i) => {
        const on = st.picks[pickKey(d.ask, i)] || [];
        if (q.multi) confirm = true;
        h += `<p class="q">${esc(q.question)}${q.multi ? ` <small>${esc(tr('office.pickMany'))}</small>` : ''}</p><div class="opts">`;
        q.options.forEach((o, n) => {
          h +=
            `<button ${attrs({ do: 'pick', key })} data-q="${i}" data-n="${n}" aria-pressed="${on.includes(n)}" class="${on.includes(n) ? 'on' : ''}" ${unreachable ? 'disabled' : off}>` +
            `<i>${n + 1}</i><span><b>${esc(o.label)}</b>${o.description ? `<em>${esc(o.description)}</em>` : ''}</span></button>`;
        });
        h += `</div>`;
      });
      if (!unreachable) {
        if (confirm) h += `<button class="pri" ${attrs({ do: 'answers', key })} ${off}>${esc(tr('office.sendAnswers'))}</button>`;
        else h += field('ask:' + d.id, tr('office.otherAnswer'), { sid: d.id });
      }
    } else if (talk && talk.menu) {
      // A permission or a plan, read off the session's own screen.
      h += `<pre class="scr">${esc(menuBody(talk.menu.body))}</pre><div class="opts">`;
      for (const o of talk.menu.options) {
        if (o.text) continue;
        h += `<button ${attrs({ do: 'menu', key })} data-n="${o.n}" ${off}><i>${o.n}</i><span><b>${esc(menuText(o.label))}</b></span></button>`;
      }
      h += `</div>`;
      if (talk.menu.options.some((o) => o.text)) h += field('menu:' + d.id, tr('office.tellChange'), { sid: d.id });
    } else {
      if (d.ask && d.ask.plan) h += `<div class="plan">${rich(d.ask.plan)}</div>`;
      else h += `<p class="q">${esc(askLine(d) || d.title)}</p>`;
      if (talk) h += `<button class="pri" ${attrs({ do: 'open', key })}>${esc(tr('office.openToAnswer'))}</button>`;
      return h + `</div>`;
    }
    if (unreachable) {
      h += `<p class="hintline">${esc(tr('office.unreachable'))}</p><button class="pri" ${attrs({ do: 'open', key })}>${esc(tr('office.openToAnswer'))}</button>`;
    }
    return h + `</div>`;
  }

  function turnsHtml(turns, name) {
    let h = '';
    for (const x of turns) {
      if (x.who === 'ask') {
        for (const qa of x.qa) {
          if (x.done) h += `<div class="turn qa"><span>${esc(qa.q)}</span><b>${esc(qa.a || '—')}</b></div>`;
        }
      } else h += `<div class="turn ${x.who}"><em>${esc(x.who === 'you' ? tr('office.you') : name)}</em><div>${rich(x.text)}</div></div>`;
    }
    return h;
  }

  function head(key, stateColor, stateText, sub) {
    const name =
      st.renaming === key
        ? `<input data-draft="rename" maxlength="24" aria-label="${esc(tr('office.rename'))}">`
        : `<button class="name" ${attrs({ do: 'rename', key })} title="${esc(tr('office.rename'))}">${esc(nameOf(key))} <small>✎</small></button>`;
    return (
      `<div class="dh"><div class="dt"><b>${name}<i style="--c:${stateColor}">● ${esc(stateText)}</i></b><span>${sub}</span></div>` +
      `<button class="x" data-do="close" title="Esc" aria-label="${esc(tr('mc.close'))}">✕</button></div>`
    );
  }

  function sessionDetail(key, s) {
    const talk = st.talk[s.id];
    let h = head(key, hex(L.statusColor(s.status)), tr('status.' + s.status), esc(s.title || s.project) + (s.title ? ' · ' + esc(s.project) : '') + (s.tool ? ' · ' + esc(s.tool) : ''));
    if (s.window) h += meter(s.pct, hex(L.ctxColor(s.pct)), tr('mc.context', kfmt(s.tokens), kfmt(s.window)));
    if (s.tasks) h += meter(Math.round((s.tasks.done / s.tasks.total) * 100), '#5b6172', (s.tasks.doing || tr('office.board')) + ` · ${s.tasks.done}/${s.tasks.total}`);
    if (s.status === 'busy' && s.activity) h += `<div class="act"><span class="v">${esc(verb(s.activity.verb))}</span> ${esc(s.activity.target)}</div>`;
    if (permText(s.permissionMode)) h += `<div class="perm">${esc(tr('office.hire.perm'))}: ${esc(permText(s.permissionMode))}</div>`;
    const running = s.agents.filter((a) => a.running);
    if (running.length) {
      h += `<ul class="agents">`;
      for (const a of running) {
        h +=
          `<li class="on" style="--d:${Math.max(0, a.depth - 1)}"><i></i><b>${esc(a.type)}</b>` +
          `<span>${esc(a.description || (a.activity ? verb(a.activity.verb) + ' ' + a.activity.target : ''))}</span></li>`;
      }
      h += `</ul>`;
    }
    h += `<div class="talk">${talk ? turnsHtml(talk.turns, nameOf(key)) || `<p class="hintline">${esc(tr('office.noTalk'))}</p>` : ''}</div>`;
    if (s.waiting) h += askHtml(key, s);
    else if (talk && talk.channel) h += field(sayKey(key), tr('office.sayTo', nameOf(key)), { sid: s.id });
    else if (talk) h += `<p class="hintline">${esc(key.startsWith('guest:') ? tr('office.guest.readonly', s.tool) : tr('office.unreachable'))}</p>`;
    if (talk && talk.channel === 'cursor' && !s.waiting) h += `<p class="hintline">${esc(tr('office.guest.pasteHint'))}</p>`;
    return h + footer(key, s.pid > 0 || key.startsWith('guest:'));
  }

  function footer(key, stoppable) {
    let h = `<div class="foot"><button class="link" ${attrs({ do: 'open', key })}>${esc(tr('office.openTalk'))}</button>`;
    if (realPeople()) h += `<button class="link" ${attrs({ do: 'pets', key })} aria-expanded="${st.petsOpen}">${esc(tr('office.pets'))}</button>`;
    if (stoppable) h += `<button class="link fire" ${attrs({ do: 'fire', key })}>${esc(tr('office.fire'))}</button>`;
    h += `</div>`;
    if (st.petsOpen && realPeople()) {
      const mine = st.pets[key] || [];
      h += `<div class="pets">`;
      for (const [coat, name] of [['fox', tr('office.pet.fox')], ['grey', tr('office.pet.grey')], ['snow', tr('office.pet.snow')]]) {
        h += `<button ${attrs({ do: 'pet', key, coat })} aria-pressed="${mine.includes(coat)}" class="${mine.includes(coat) ? 'on' : ''}">${mine.includes(coat) ? '✓' : '+'} ${esc(name)}</button>`;
      }
      h += `</div>`;
    }
    return h;
  }

  function jobDetail(key, j) {
    let h = head(key, hex(L.jobColor(j)), jobState(j.state), esc(j.name) + ' · ' + esc(tr('mc.background')));
    if (j.blocked) return h + askHtml(key, j) + footer(key, true);
    if (j.detail) h += `<div class="turn claude"><div>${rich(j.detail)}</div></div>`;
    return h + footer(key, true);
  }

  const sheet = (cls, title, body, extra) =>
    `<div class="sheet ${cls}" role="dialog" aria-label="${esc(title)}"><header><b>${esc(title)}</b>${extra || ''}` +
    `<button class="x" data-do="panel" data-panel="${esc(st.panel)}" title="Esc" aria-label="${esc(tr('mc.close'))}">✕</button></header>${body}</div>`;

  function needList() {
    return st.everyone.filter((s0) => L.poseFor(s0.kind, s0.data) === 'waiting');
  }
  // Everything that waits for an answer, answerable in one place.
  function inboxHtml() {
    const need = needList();
    let h = '<div class="list">';
    for (const s0 of need) {
      const d = s0.data;
      h += `<article><button class="who" ${attrs({ do: 'focus', key: s0.key })}><b>${esc(nameOf(s0.key))}</b><span>${esc(d.title || d.name || '')} · ${esc(d.project)}</span></button>${askHtml(s0.key, d)}</article>`;
    }
    if (!need.length) h += `<p class="none">${esc(tr('mc.noneWaiting'))}</p>`;
    return sheet('inbox', tr('office.inbox'), h + '</div>');
  }

  function boardHtml() {
    const b = st.board || { todo: [], doing: [], done: [], more: {} };
    const col = (cls, title, cards, more) => {
      let h = `<section class="c-${cls}"><h3><span>${esc(title)}</span><b>${cards.length + (more || 0)}</b></h3><div class="cards">`;
      for (const c of cards) {
        const key = c.key || 'session:' + c.sid;
        h += `<button ${attrs({ do: 'focus', key })}><span>${esc(c.subject)}</span><em>${esc(nameOf(key))} · ${esc(c.project)}</em></button>`;
      }
      if (more) h += `<p>${esc(tr('office.boardMore', more))}</p>`;
      return h + `</div></section>`;
    };
    return sheet(
      'board',
      tr('office.board'),
      `<div class="cols">` +
        col('todo', tr('office.todo'), b.todo, b.more.todo) +
        col('doing', tr('office.doing'), b.doing, b.more.doing) +
        col('done', tr('office.done'), b.done, b.more.done) +
        `</div>`
    );
  }

  function memoryHtml() {
    const q = (st.drafts.find || '').trim().toLowerCase();
    let h = '<div class="list">';
    let shown = 0;
    for (const s of st.memories || []) {
      const items = s.items.filter((i) => !q || (i.name + ' ' + i.description + ' ' + s.project).toLowerCase().includes(q));
      if (!items.length) continue;
      h += `<h3>${esc(s.project)} <b>${s.items.length + (s.more || 0)}</b></h3><div class="books">`;
      for (const i of items) {
        shown++;
        const use = st.memoryUse[i.file.split(/[\\/]/).pop()];
        const c = ['#9c3b2a', '#2f5a8a', '#3f7a4f', '#a87620', '#5b3f78'][Math.floor(L.hash(i.type || 'x') * 5)];
        h += `<button data-do="memory" data-file="${esc(i.file)}" style="--c:${c}"><b>${esc(i.name)}</b><span>${esc(i.description)}</span>${use ? `<em>${esc(tr(use.wrote ? 'office.memory.wrote' : 'office.memory.read', nameOf(use.key), ago(use.at)))}</em>` : ''}</button>`;
      }
      h += `</div>`;
      if (s.more && !q) h += `<p class="hintline">${esc(tr('office.boardMore', s.more))}</p>`;
    }
    if (st.memories && !shown) h += `<p class="none">${esc(tr('office.noMemories'))}</p>`;
    return sheet('memory', tr('office.memories'), h + '</div>', `<input data-draft="find" placeholder="${esc(tr('office.find'))}" aria-label="${esc(tr('office.find'))}">`);
  }

  function hireHtml() {
    const cur = st.drafts['hire.cwd'] || st.places[0] || '';
    const crew = st.drafts['hire.crew'] || 'claude';
    const local = crew === 'cursor'; // Cursor only opens chats in its own window's folder
    let h = '<div class="form">';
    if (st.crews.length > 1) {
      h += `<label>${esc(tr('office.hire.crew'))}<select data-draft="hire.crew">`;
      for (const c of st.crews) h += `<option value="${esc(c.id)}" ${c.id === crew ? 'selected' : ''}>${esc(c.name)}</option>`;
      h += `</select></label>`;
    }
    h += `<label>${esc(tr('office.hire.name'))}<input data-draft="hire.name" maxlength="24"></label>`;
    h += `<label>${esc(tr('office.hire.where'))}<select data-draft="hire.cwd">`;
    for (const p of local ? st.places.slice(0, 1) : st.places) h += `<option value="${esc(p)}" ${p === cur ? 'selected' : ''}>${esc(p.split(/[\\/]/).pop())} — ${esc(p)}</option>`;
    h += `</select></label>`;
    if (!local) h += `<label>${esc(tr('office.hire.perm'))}<select data-draft="hire.perm">`;
    if (!local) for (const [v, n] of [['', tr('office.perm.own')], ['manual', tr('office.perm.ask')], ['plan', tr('office.perm.plan')], ['acceptEdits', tr('office.perm.edits')]]) {
      h += `<option value="${v}" ${v === (st.drafts['hire.perm'] || '') ? 'selected' : ''}>${esc(n)}</option>`;
    }
    if (!local) h += `</select></label>`;
    h += `<label>${esc(tr('office.hire.task'))}<textarea data-draft="hire.task" rows="4"></textarea></label>`;
    h += `<p class="hintline">${esc(tr(crew === 'claude' ? 'office.hire.note' : local ? 'office.hire.noteCursor' : 'office.hire.noteOpencode'))}</p>`;
    h += `<button class="pri" data-do="send" data-id="hire" ${st.places.length ? '' : 'disabled'}>${esc(tr('office.hire.go'))}</button></div>`;
    return sheet('hire', tr('office.hire'), h);
  }

  // Sessions the project filter leaves out, whoever runs them.
  const hiddenCount = (sc) => (sc.scoped ? sc.totals.hidden + (sc.guests || []).reduce((n, q) => n + q.hidden, 0) : 0);

  let lastHud = '';
  let hudTimer = null;
  // Redraws nobody asked for (a poll, a reply arriving) wait while you type:
  // dictation and accents compose in place, and must not lose their field.
  // Likewise while a button is held down: replacing it between press and release
  // makes the browser drop the click.
  let pressing = 0;
  let presses = 0;
  hud.addEventListener('pointerdown', () => (pressing = ++presses), true);
  // Let go after the click has been delivered. Each release ends its own press
  // only: on a busy frame a late one would otherwise undo the press after it.
  const released = () => {
    const mine = pressing;
    setTimeout(() => {
      if (pressing === mine) pressing = 0;
    }, 0);
  };
  for (const e of ['pointerup', 'pointercancel']) window.addEventListener(e, released, true);
  // The window's own blur only: in the capture phase it would also hear every
  // element losing focus, which is what pressing a button causes.
  window.addEventListener('blur', (ev) => ev.target === window && released());
  window.addEventListener('pointermove', (ev) => pressing && !ev.buttons && released(), true); // released outside
  function renderSoon() {
    if (!composing && !pressing && Date.now() - typedAt > 700) return renderHud();
    clearTimeout(hudTimer);
    hudTimer = setTimeout(renderSoon, pressing ? 60 : 400);
  }
  function renderHud() {
    const sc = st.scene;
    const need = needList();
    let h = `<div class="left"><div class="card tl"><b class="ttl">${esc(tr('office.title', st.officeName || tr('office.defaultName')))}<span>.</span></b>`;
    const g5 = gauge(tr('usage.session'), sc && sc.usage && sc.usage.five);
    const g7 = gauge(tr('usage.week'), sc && sc.usage && sc.usage.week);
    if (g5 || g7) h += `<div class="gauges">${g5}${g7}</div>`;
    for (const q of (sc && sc.guests) || []) if (q.error) h += `<p class="hintline">${esc(tr('office.guest.unread', q.name))}</p>`;
    h += `</div>`;
    // What needs you comes first and stays until it is dealt with.
    if (need.length && !st.panel) {
      h += `<div class="needs"><b>${esc(tr('office.inbox'))}</b>`;
      for (const s0 of need.slice(0, 5)) {
        h += `<button class="${st.focus === s0.key ? 'on' : ''}" ${attrs({ do: 'focus', key: s0.key })}><b>${esc(nameOf(s0.key))}</b><span>${esc(askLine(s0.data) || askTitle(s0.data))}</span></button>`;
      }
      if (need.length > 1) h += `<button class="all" data-do="panel" data-panel="inbox">${esc(tr('office.answerAllBtn', need.length))}</button>`;
      h += `</div>`;
    }
    if (st.feed.length) {
      h += `<div class="feed">`;
      for (const f of st.feed) {
        h += `<div class="ev ${f.tone}" ${f.key ? attrs({ do: 'focus', key: f.key }) : ''}><i></i><span>${esc(f.text)}</span><em>${esc(ago(f.at))}</em></div>`;
      }
      h += `</div>`;
    }
    h += `</div>`;

    h += `<div class="tools">`;
    const tool = (act, key, icon, label, cls, extra) =>
      `<button ${act.includes(':') ? `data-do="panel" data-panel="${act.slice(6)}"` : `data-do="${act}"`} class="${cls || ''}" title="${esc(label)} (${key})" aria-label="${esc(label)}"><i>${icon}</i><span>${esc(label)}</span>${extra || ''}</button>`;
    if (st.focus) h += tool('overview', 'Esc', '⌂', tr('mc.overview'));
    h += tool('panel:inbox', 'Q', '?', tr('office.inbox'), st.panel === 'inbox' ? 'on' : need.length ? 'warn' : '', need.length ? ` <b>${need.length}</b>` : '');
    h += tool('panel:board', 'B', '▦', tr('office.boardBtn'), st.panel === 'board' ? 'on' : '');
    h += tool('panel:memory', 'M', '▤', tr('office.memories'), st.panel === 'memory' ? 'on' : '');
    h += tool('panel:hire', 'C', '+', tr('office.hire'), st.panel === 'hire' ? 'on' : '');
    h += tool('arrange', 'O', '✥', tr('office.arrange'), st.arrange ? 'on icon' : 'icon');
    if (sc) h += tool('scope', tr('office.scope.hint'), sc.scoped ? '◉' : '◎', tr(sc.scoped ? 'office.scope.one' : 'office.scope.all'), sc.scoped ? '' : 'on', hiddenCount(sc) ? ` <b>+${hiddenCount(sc)}</b>` : '');
    h += tool('daynight', 'N', st.day ? '☀' : '☾', tr(st.day ? 'office.day' : 'office.night'), 'hot icon');
    h += `</div>`;

    const d = entityData(st.focus);
    if (d && !st.panel) h += `<aside class="detail">${st.focus.startsWith('job:') ? jobDetail(st.focus, d) : sessionDetail(st.focus, d)}</aside>`;

    // The roster: everyone in the office, one chip each.
    if (st.everyone.length) {
      h += `<div class="roster">`;
      let squad = '';
      for (const s0 of st.everyone) {
        if ((s0.squad || '') !== squad) {
          squad = s0.squad;
          const q = sc.guests.find((x) => x.id === squad);
          h += `<span class="squad">${esc(q.name)}${q.more ? ` +${q.more}` : ''}</span>`;
        }
        const data = s0.data;
        const pose = L.poseFor(s0.kind, data);
        const dot = s0.kind === 'job' ? hex(L.jobColor(data)) : hex(L.statusColor(data.status));
        h +=
          `<button class="chip ${pose === 'waiting' ? 'warn' : ''} ${st.focus === s0.key ? 'on' : ''}" ${attrs({ do: 'focus', key: s0.key })} ` +
          `title="${esc((s0.kind === 'job' ? data.name : data.title) || '')}"><i style="--c:${dot}"></i>${esc(nameOf(s0.key))}</button>`;
      }
      h += `</div>`;
    }

    if (sc && !st.panel && !st.everyone.length) {
      h += `<div class="emptyst"><b>${esc(tr('office.empty'))}</b><button class="pri" data-do="panel" data-panel="hire">+ ${esc(tr('office.hire'))}</button>`;
      if (hiddenCount(sc)) h += `<span>${esc(tr('mc.hidden', hiddenCount(sc)))}</span>`;
      h += `</div>`;
    }
    if (!st.webgl) h += `<div class="emptyst"><b>${esc(tr('mc.noWebgl'))}</b><span>${esc(tr('mc.noWebglHint'))}</span></div>`;
    if (!sc) h += `<div class="emptyst"><b>${esc(tr('boot.loading'))}</b></div>`;
    if (st.panel === 'inbox') h += inboxHtml();
    else if (st.panel === 'board') h += boardHtml();
    else if (st.panel === 'memory') h += memoryHtml();
    else if (st.panel === 'hire') h += hireHtml();
    if (flashMsg) h += `<div class="flash" role="status">${esc(flashMsg)}</div>`;

    // Only touch the DOM when the HUD changed: a rewrite every tick would eat a
    // click that lands mid-rewrite and drop keyboard focus from its buttons.
    if (h === lastHud) return;
    const active = document.activeElement;
    const had = active && hud.contains(active) ? active : null;
    const draft = had && had.getAttribute('data-draft');
    const caret = draft && had.selectionStart != null ? [had.selectionStart, had.selectionEnd] : null;
    let sel = '';
    if (draft) sel = `[data-draft="${CSS.escape(draft)}"]`;
    else if (had) for (const a of ['do', 'key', 'panel', 'q', 'n', 'file', 'coat']) if (had.hasAttribute('data-' + a)) sel += `[data-${a}="${CSS.escape(had.getAttribute('data-' + a))}"]`;
    const SCROLL = '.talk, .detail, .cards, .list, .roster';
    const scrolls = [...hud.querySelectorAll(SCROLL)].map((el) => [el.className, el.scrollTop, el.scrollLeft, el.scrollHeight - el.scrollTop - el.clientHeight < 24]);
    const wasFor = hud.__for;
    lastHud = h;
    hud.innerHTML = h;
    hud.__for = st.focus + '|' + st.panel;
    for (const el of hud.querySelectorAll('[data-draft]')) {
      if (el.tagName !== 'SELECT') el.value = st.drafts[el.getAttribute('data-draft')] || '';
      grow(el);
    }
    // A conversation opens at its end and follows it, unless you scrolled up.
    hud.querySelectorAll(SCROLL).forEach((el, i) => {
      const o = scrolls[i];
      const same = o && o[0] === el.className && wasFor === hud.__for;
      if (el.className === 'talk' && (!same || o[3])) el.scrollTop = el.scrollHeight;
      else if (same) {
        el.scrollTop = o[1];
        el.scrollLeft = o[2];
      }
    });
    if (sel) {
      const back = hud.querySelector(sel);
      if (back) {
        back.focus({ preventScroll: true });
        if (caret && back.setSelectionRange) back.setSelectionRange(caret[0], caret[1]);
      }
    }
  }
  setInterval(() => {
    renderSoon();
    drawLimits();
  }, 5000);

  // ---- world labels -----------------------------------------------------------
  const proj = new THREE.Vector3();
  function placeLabel(el, pos, key, html) {
    proj.copy(pos).project(camera);
    if (proj.z > 1 || Math.abs(proj.x) > 1.15 || Math.abs(proj.y) > 1.15) {
      if (el.style.display !== 'none') el.style.display = 'none';
      return;
    }
    if (el.style.display === 'none') el.style.display = '';
    const x = ((proj.x + 1) / 2) * window.innerWidth;
    const y = ((1 - proj.y) / 2) * window.innerHeight;
    el.style.transform = `translate(-50%, -100%) translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    if (html != null && el.__html !== html) {
      el.__html = html;
      el.innerHTML = html;
    }
    if (key) {
      el.setAttribute('data-key', key);
      el.classList.toggle('focus', st.focus === key);
      el.classList.toggle('hover', st.hover === key);
    }
  }

  const vacantLabel = makeLabel('vacant');
  const ICON = { waiting: '✋', typing: '⌨', watching: '▤', idle: '☕' };
  function updateLabels() {
    if (courier && courier.h && !courier.over) {
      const c = courier;
      tmpV.copy(c.cap.position).setY(c.cap.position.y + 0.3);
      const speaks = c.say && c.say.until > Date.now();
      placeLabel(c.label, tmpV, c.s.key, `<b style="--c:${mcpColor(c.m)}">${esc(c.m.name)}<small>MCP</small></b>${speaks ? `<q>${esc(c.say.text)}</q>` : ''}`);
    } else if (courier) courier.label.style.display = 'none';
    if (room.door) {
      // Over the door, where new people come in.
      tmpV.set(room.W / 2 - DOOR_IN, 2.45, -room.D / 2);
      placeLabel(vacantLabel, tmpV, DOOR, `<b>+ ${esc(tr('office.vacant'))}</b>`);
    }
    const near = camera.position.distanceTo(controls.target) < 14;
    for (const s of stations.values()) {
      const d = s.data;
      const color = s.kind === 'job' ? L.jobColor(d) : L.statusColor(d.status);
      const more = s.kind !== 'job' ? d.agents.filter((a) => a.running).length - s.helpers.size : 0;
      const show = st.focus === s.key || st.hover === s.key;
      const sub = show
        ? `<i>${esc(s.kind === 'job' ? d.name : d.title || '')}</i>` +
          (s.kind !== 'job' && d.activity && s.pose !== 'idle' ? `<i class="v">${esc(verb(d.activity.verb))} ${esc(d.activity.target)}</i>` : '')
        : '';
      const html =
        `<b style="--c:${hex(color)}">${esc(nameOf(s.key))}<small>${ICON[s.pose] || ''}</small>` +
        `${s.kind === 'job' ? '<em>bg</em>' : ''}${more > 0 ? `<em>+${more}</em>` : ''}</b>` +
        (s.say && s.say.until > Date.now() ? `<q${s.say.play ? ' class="play"' : ''}>${esc(s.say.text)}</q>` : sub);
      s.label.classList.toggle('waiting', s.pose === 'waiting');
      drawn(s).head.getWorldPosition(tmpV);
      tmpV.y += s.human ? (s.human.state === 'seat' ? 0.36 : 0.45) : s.pose === 'waiting' ? 0.78 : 0.58;
      placeLabel(s.label, tmpV, s.key, html);
      for (const h of s.helpers.values()) {
        // From across the room the helpers' chips would cover the names that matter.
        const speaks = h.say && h.say.until !== Infinity && h.say.until > Date.now();
        if ((!near && !show && !speaks) || (h.leaving && !speaks)) {
          h.label.style.display = 'none';
          continue;
        }
        drawn(h).head.getWorldPosition(tmpV);
        tmpV.y += h.human ? 0.34 : 0.48;
        placeLabel(h.label, tmpV, s.key, `<b style="--c:#7fe3ff">${esc(h.name)}<small>${esc(h.agent.type)}</small></b>${speaks ? `<q>${esc(h.say.text)}</q>` : ''}`);
      }
    }
  }

  // ================================================================= logic ===
  function update(dt, t) {
    if (hoverPending) {
      const k = pickAt(hoverPending.x, hoverPending.y);
      hoverPending = null;
      if (k !== st.hover) {
        st.hover = k;
        canvas.style.cursor = k ? 'pointer' : '';
      }
    }

    // Camera: damped fly, then the orbit controls' own damping.
    controls.autoRotate = st.autoRotate && !st.calm && !st.focus && !fly.active;
    if (fly.active) {
      const lam = 3.2;
      controls.target.set(
        damp(controls.target.x, fly.target.x, lam, dt),
        damp(controls.target.y, fly.target.y, lam, dt),
        damp(controls.target.z, fly.target.z, lam, dt)
      );
      camera.position.set(
        damp(camera.position.x, fly.cam.x, lam, dt),
        damp(camera.position.y, fly.cam.y, lam, dt),
        damp(camera.position.z, fly.cam.z, lam, dt)
      );
      if (camera.position.distanceTo(fly.cam) < 0.02 && controls.target.distanceTo(fly.target) < 0.02) fly.active = false;
    }
    // Keep the pivot inside the office so panning cannot lose it.
    if (st.layout) {
      controls.target.x = THREE.MathUtils.clamp(controls.target.x, -st.layout.W / 2, st.campus ? st.campus.right : st.layout.W / 2);
      controls.target.z = THREE.MathUtils.clamp(controls.target.z, -st.layout.D / 2, st.layout.D / 2);
    }
    controls.target.y = THREE.MathUtils.clamp(controls.target.y, 0, 2.5);
    controls.update();
    updateOffset(dt);
    updateDayNight(dt);
    updateParty(dt, t);
    updateWalls(dt);

    if (room.clock) {
      const now = new Date();
      const m = now.getMinutes() + now.getSeconds() / 60;
      // Poked too often it runs wild for a moment, then lands on the right time.
      room.clock.spin = Math.max(0, room.clock.spin - dt / 5);
      const wild = room.clock.spin * room.clock.spin * Math.PI * 24;
      room.clock.min.rotation.z = -(m / 60) * Math.PI * 2 - wild;
      room.clock.hour.rotation.z = -(((now.getHours() % 12) + m / 60) / 12) * Math.PI * 2 - wild / 12;
    }
    if (room.dust && !st.calm) {
      const a = room.dust.geometry.attributes.position;
      for (let i = 0; i < a.count; i++) {
        let y = a.getY(i) + dt * 0.05;
        if (y > H - 0.2) y = 0.3;
        a.setY(i, y);
        a.setX(i, a.getX(i) + Math.sin(t * 0.3 + i) * dt * 0.03);
      }
      a.needsUpdate = true;
    }

    const night = 1 - sky.k;
    for (const s of stations.values()) {
      s.grow = Math.min(1, s.grow + dt * 1.8);
      // Back-out ease: a workstation pops in with a little overshoot.
      const gm = s.grow - 1;
      const ease = 1 + 2.70158 * gm * gm * gm + 1.70158 * gm * gm;
      s.group.scale.setScalar(Math.max(0.001, ease));
      s.group.position.x = damp(s.group.position.x, s.target.x, 5, dt);
      s.group.position.z = damp(s.group.position.z, s.target.z, 5, dt);
      s.group.position.y = damp(s.group.position.y, drag && drag.key === s.key ? 0.35 : 0, 10, dt);
      s.group.rotation.y = damp(s.group.rotation.y, s.rotY, 5, dt);

      if (s.human) updateHuman(s, dt, t);
      else animatePerson(s.person, s.pose, t, dt, s.seed);
      updatePets(s, dt);
      updateHourglass(s.desk.hourglass, s.data, s.pose === 'typing', dt);
      const waiting = s.pose === 'waiting';
      const idle = s.pose === 'idle';
      const kind = waiting ? 'ask' : 'zz';
      if (s.bubble.material.map !== bubbleTexture(kind)) s.bubble.material.map = bubbleTexture(kind);
      const bubbleGoal = waiting ? 1 : idle && !st.calm ? 0.55 : 0;
      s.bubble.material.opacity = damp(s.bubble.material.opacity, bubbleGoal, 6, dt);
      s.bubble.visible = s.bubble.material.opacity > 0.02;
      s.bubble.position.y = (waiting ? 2.4 : 1.95) + (st.calm ? 0 : Math.sin(t * 3 + s.seed) * 0.05);
      s.bubble.position.z = waiting ? 1.05 : 0.8;
      if (s.human) {
        s.bubble.position.x = waiting ? EXIT.x : 0;
        s.bubble.position.y = (waiting ? 2.5 : 1.95) + (st.calm ? 0 : Math.sin(t * 3 + s.seed) * 0.05);
        if (!waiting && s.human.trip) s.bubble.visible = false;
      }
      s.bubble.scale.setScalar(waiting ? 0.34 : 0.26);

      const focused = st.focus === s.key;
      const hovered = st.hover === s.key;
      const rm = s.ring.material;
      rm.opacity = damp(rm.opacity, focused || (drag && drag.over === s.key) ? 1 : hovered ? 0.5 : waiting ? 0.6 : 0, 8, dt);
      rm.emissiveIntensity = 0.55 + (focused && !st.calm ? Math.sin(t * 4) * 0.2 : 0);
      rm.color.setHex(waiting && !focused ? 0xffc24b : 0xff8a5c);
      rm.emissive.copy(rm.color);
      s.ring.visible = rm.opacity > 0.01;

      if (s.point) {
        s.point.intensity = (waiting ? 5 : 3.2) * night;
        s.point.color.setHex(waiting ? 0xffc24b : 0xffd29a);
      }
      s.desk.screenMat.emissiveIntensity = idle ? 0.6 : 1.25;
      // Screens: ~8 fps while working, 2 fps for the screensaver.
      if (s.screenAt < 0 || t - s.screenAt > (idle ? 0.5 : 0.12)) {
        s.screenAt = t;
        drawScreen(s, t);
      }

      for (const h of s.helpers.values()) {
        h.grow = Math.min(1, h.grow + dt * 2);
        h.group.scale.setScalar(Math.max(0.001, 1 - Math.pow(1 - h.grow, 3)));
        if (h.human) updateHelper(s, h, dt, t);
        else animatePerson(h.person, 'laptop', t, dt, h.seed);
        if (h.gone) {
          h.fade -= dt * 2;
          if (h.fade <= 0) {
            for (const [id, x] of s.helpers) if (x === h) s.helpers.delete(id);
            disposeHelper(s, h);
          }
        }
      }
    }
    updateActs(dt);
    updateCourier(dt, t);
    updateBenches(dt);
    updateLeavers(dt, t);
    updateDoor(dt);
    updateFx(dt);
    shake.amp = damp(shake.amp, 0, 6, dt);
  }

  // ================================================================== loop ===
  const shakeOff = new THREE.Vector3();
  function render(dt) {
    // Shake is applied for this frame only, so the controls never accumulate it.
    shakeOff.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(shake.amp);
    camera.position.add(shakeOff);
    if (composer) composer.render(dt);
    else renderer.render(scene3, camera);
    camera.position.sub(shakeOff);
  }

  function frame(now) {
    requestAnimationFrame(frame);
    if (document.hidden || !renderer) return;
    if (timer.update) timer.update(now);
    // Clamp: coming back from another tab must not teleport every animation.
    const dt = Math.min(0.05, timer.getDelta());
    const t = timer.getElapsed ? timer.getElapsed() : timer.getElapsedTime();
    update(dt, t);
    render(dt);
    updateLabels();
  }

  // ================================================================== boot ===
  window.addEventListener('message', (ev) => {
    const m = ev.data || {};
    if (m.type === 'init') {
      T = m.i18n || {};
      st.calm = !!m.reducedMotion || osReduced;
      st.seats = Array.isArray(m.seats) ? m.seats : [];
      st.pets = m.pets && typeof m.pets === 'object' ? m.pets : {};
      st.custom = m.names && typeof m.names === 'object' ? m.names : {};
      st.gameRoom = m.gameRoom !== false;
      st.lang = m.lang || 'en';
      st.officeName = typeof m.officeName === 'string' ? m.officeName.slice(0, 40) : '';
      const q = m.quality === 'low' ? 'low' : 'high';
      if (q !== st.quality && renderer) {
        st.quality = q;
        setupComposer();
        resize();
        if (room.group) buildRoom(room.W, room.D);
      }
      st.quality = q;
      if (room.sign) room.sign.text = '';
      drawSign();
      if (room.whiteboard) room.whiteboard.sig = '';
      drawWhiteboard();
      buildTuning(); // after the strings arrive: its labels are translated
      renderHud();
      vscode.postMessage({ type: 'memories' }); // how full the shelf is
    } else if (m.type === 'board' && m.board) {
      st.board = m.board;
      if (st.panel === 'board') renderSoon();
    } else if (m.type === 'talk') {
      st.talk[m.sid] = { turns: m.turns || [], channel: m.channel || '', menu: m.menu || null };
      renderSoon();
    } else if (m.type === 'replied') {
      onReplied(m);
    } else if (m.type === 'memories') {
      st.memories = m.shelves || [];
      fillShelf();
      renderSoon();
    } else if (m.type === 'names') {
      st.custom = m.names || {};
      if (st.scene) applyScene(st.scene);
    } else if (m.type === 'places') {
      st.places = m.places || [];
      st.crews = m.crews || [];
      renderHud();
    } else if (m.type === 'hired') {
      if (m.ok) {
        for (const k of ['hire.name', 'hire.task']) delete st.drafts[k];
        st.panel = '';
      }
      flash(m.ok ? tr('office.hired') : failText(m.reason));
    } else if (m.type === 'scene' && m.scene) {
      const before = st.scene;
      applyScene(m.scene);
      if (st.panel === 'board') vscode.postMessage({ type: 'board' });
      // Re-read a conversation only when it moved.
      for (const s of m.scene.sessions) {
        const p = before && before.sessions.find((x) => x.id === s.id);
        const watched = st.focus === 'session:' + s.id || (st.panel === 'inbox' && s.waiting);
        const moved = !p || p.lastActivityAt !== s.lastActivityAt || p.status !== s.status || p.waitingFor !== s.waitingFor;
        if (watched && (moved || !st.talk[s.id])) askTalk(s.id);
        if (!s.waiting) delete st.sent[s.id];
      }
      for (const s of (m.scene.guests || []).flatMap((q) => q.sessions)) {
        const old = (before && before.guests ? before.guests.flatMap((q) => q.sessions) : []).find((x) => x.id === s.id);
        if (st.focus === 'guest:' + s.id && (!old || old.lastActivityAt !== s.lastActivityAt || !st.talk[s.id])) askTalk(s.id);
      }
    }
  });

  if (!THREE || !L || !initRenderer()) {
    st.webgl = false;
  } else {
    buildLibrary();
    buildFx();
    buildRoom(12, 10);
    frameAll(true);
    requestAnimationFrame(frame);
  }
  renderHud();
  vscode.postMessage({ type: 'ready' });
})();
