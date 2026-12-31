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
    names: Object.create(null),
    focus: saved.focus || null, // station key: 'session:<id>' | 'job:<short>'
    hover: null,
    day: typeof saved.day === 'boolean' ? saved.day : hour >= 6 && hour < 18,
    autoRotate: !!saved.autoRotate,
    calm: false,
    quality: 'high',
    officeName: '',
    seats: [], // hand-made desk order, station keys
    arrange: false,
    boardOpen: false,
    board: null,
    feed: [],
    webgl: true,
  };
  const BOARD = '@board'; // what picking the whiteboard returns
  const save = () => vscode.setState({ focus: st.focus, day: st.day, autoRotate: st.autoRotate });
  const osReduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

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
    room.W = W;
    room.D = D;
    const g = new THREE.Group();
    room.group = g;

    // Diorama base: a floor slab on a dark plinth with a clay trim line.
    const fw = LIB.floorWood;
    fw.map.repeat.set(W / 4, D / 4);
    fw.bump.repeat.set(W / 4, D / 4);
    fw.normal.repeat.set(W / 4, D / 4);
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
    const span = W / 2 - 0.6 - deskStart;
    const winCount = Math.max(2, Math.floor(span / 2.6));
    const xs = [];
    for (let i = 0; i < winCount; i++) xs.push(deskStart + (span * (i + 0.5)) / winCount);
    const addWall = (x0, x1, y0, y1) => {
      if (x1 - x0 < 0.01 || y1 - y0 < 0.01) return;
      const m = mesh(own(new THREE.BoxGeometry(x1 - x0, y1 - y0, t)), bm);
      m.position.set((x0 + x1) / 2, (y0 + y1) / 2, -D / 2 - t / 2);
      back.add(m);
    };
    addWall(-W / 2 - t, W / 2, 0, sill);
    addWall(-W / 2 - t, W / 2, top, H);
    let cursor = -W / 2 - t;
    for (const x of xs) {
      addWall(cursor, x - winW / 2, sill, top);
      cursor = x + winW / 2;
    }
    addWall(cursor, W / 2, sill, top);
    const frameMat = own(new THREE.MeshStandardMaterial({ color: 0x2a2e36, roughness: 0.45, metalness: 0.5 }));
    const ledgeMat = own(new THREE.MeshStandardMaterial({ color: 0xf2ede4, roughness: 0.5 }));
    for (const x of xs) {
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
      back.add(fr);
    }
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
    const skyR = W / 2 - 0.02;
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
    left.add(bookshelf(-W / 2 + 0.25, -D / 2 + 4.4));
    g.add(left);
    room.walls.push(left);

    // The neon sign over the windows: the office's name, lit at night.
    const signTex = own(canvasTex(1024, 160, () => {}));
    const signMat = own(
      new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: signTex, emissiveIntensity: 0.4, transparent: true, roughness: 0.5 })
    );
    const sign = new THREE.Mesh(own(new THREE.PlaneGeometry(4.2, 0.66)), signMat);
    sign.position.set((deskStart + W / 2) / 2, 2.95, -D / 2 + 0.02);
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
    room.clock = { hour: hourHand, min: minHand };

    // Lounge and plants.
    g.add(lounge(-W / 2 + 2.1, D / 2 - 2.6));
    for (const [cx, cz, cs] of [[-W / 2 + 0.55, D / 2 - 0.55, 1], [W / 2 - 0.55, -D / 2 + 0.6, 0.9], [-W / 2 + 0.55, -D / 2 + 0.6, 0.75]]) {
      g.add(contact(cs, cs, cx, cz, 0.6));
    }
    g.add(contact(0.9, 1.9, -W / 2 + 0.3, -D / 2 + 4.4, 0.6));
    g.add(plant(-W / 2 + 0.55, D / 2 - 0.55, 1.3, 31, own));
    g.add(plant(W / 2 - 0.55, -D / 2 + 0.6, 1.1, 47, own));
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

    scene3.add(g);
    fitShadowCamera(W, D);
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

  function bookshelf(x, z) {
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
    const r = rng(77);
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
    books.count = i;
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
    const sofa = new THREE.Group();
    const sm = LIB.mat.sofa;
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
    const pillow = mesh(rbox(0.42, 0.36, 0.12, 0.08), std(0xe2a23b, 0.95, 0));
    pillow.position.set(-0.7, 0.72, 0.15);
    pillow.rotation.z = 0.2;
    sofa.add(seat, backr, armL, armR, c1, c2, pillow);
    sofa.position.set(0, 0, 0.9);
    g.add(contact(3.1, 1.6, 0, 0.9, 0.6), contact(1.6, 1.0, 0, -0.35, 0.35), contact(0.7, 0.7, 1.4, 1.0, 0.5));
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
    table.position.set(0, 0, -0.35);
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
    const half = Math.max(W, D) * 0.62 + 2;
    const c = sun.shadow.camera;
    c.left = -half;
    c.right = half;
    c.top = half;
    c.bottom = -half;
    c.near = 1;
    c.far = 60;
    c.updateProjectionMatrix();
    sun.position.set(W * 0.18, 11, -D / 2 - 9);
    sun.target.position.set(0, 0, D * 0.05);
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
      gui.close(); // collapsed by default: a title bar until you open it
    }
  }
  function toggleTuning() {
    if (!gui) return buildTuning();
    gui.show(gui._hidden);
  }

  // 0 = night, 1 = day; eased so the toggle is a dusk, not a light switch.
  const sky = { k: st.day ? 1 : 0 };
  const C = {
    bgNight: new THREE.Color(0x0b1020),
    bgDay: new THREE.Color(0x8fa6bd),
    moon: new THREE.Color(0x9db4ff),
    sun: new THREE.Color(0xfff0d8),
  };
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
    c.width = 320;
    c.height = 200;
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = maxAniso || 4;
    return { c, ctx: c.getContext('2d'), tex: t };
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
    return { group: g, screen: scr, screenMat };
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
    chair.position.set(0, 0, 0.72);
    group.add(chair, contact(2.3, 1.4, 0, 0, 0.5), contact(1.1, 1.1, 0, 0.72, 0.55));
    const look = L.lookFor(s0.key);
    const person = buildPerson(look, 1);
    const seat = new THREE.Group();
    seat.position.set(0, 0, 0.72);
    seat.add(person.root);
    group.add(seat);
    // Selection ring on the floor, under the chair.
    const ringMat = new THREE.MeshStandardMaterial({ color: 0xff8a5c, emissive: 0xff8a5c, emissiveIntensity: 0, transparent: true, opacity: 0, roughness: 0.4, depthWrite: false });
    const ring = new THREE.Mesh(cached(geoCache, 'selring', () => new THREE.RingGeometry(0.62, 0.72, 48)), ringMat);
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
      key: s0.key, kind: s0.kind, group, desk, person, ring, hit, bubble, point, owned,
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
    return s;
  }

  function disposeStation(s) {
    scene3.remove(s.group);
    for (const h of s.helpers.values()) disposeHelper(s, h);
    s.helpers.clear();
    s.desk.screen.tex.dispose();
    s.desk.screenMat.dispose();
    s.ring.material.dispose();
    s.bubble.material.dispose();
    if (s.point) s.point.dispose();
    for (const x of s.owned) x.dispose();
    s.label.remove();
  }

  function syncHelpers(s) {
    if (s.kind !== 'session') return;
    const seats = L.helperSeats(s.data.agents);
    const keep = new Set(seats.map((x) => x.agent.id));
    for (const [id, h] of s.helpers) {
      if (!keep.has(id)) {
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
        person.root.position.y = 0.02;
        const laptop = new THREE.Group();
        const lb = mesh(rbox(0.32, 0.018, 0.22, 0.008), LIB.mat.metal);
        const ls = new THREE.Mesh(
          rbox(0.32, 0.2, 0.012, 0.006),
          cached(matCache, 'laptopscreen', () => new THREE.MeshStandardMaterial({ color: 0x05080a, emissive: 0x7fe3ff, emissiveIntensity: 0.9, roughness: 0.2 }))
        );
        ls.position.set(0, 0.1, -0.1);
        ls.rotation.x = 0.25;
        laptop.add(lb, ls);
        laptop.position.set(0, 0.7, -0.3);
        person.root.add(laptop);
        g.add(person.root);
        g.position.set(seat.x, 0, seat.z);
        g.rotation.y = seat.rotY;
        g.scale.setScalar(0.001);
        s.group.add(g);
        h = {
          group: g, person, grow: 0, agent,
          label: makeLabel('helper'),
          seed: L.hash(agent.id) * 10,
        };
        s.helpers.set(agent.id, h);
        burstAt(s.group.position.clone().setY(1.2), 0x7fe3ff, 18);
      }
      h.agent = agent;
    });
  }

  function disposeHelper(s, h) {
    s.group.remove(h.group);
    h.label.remove();
  }

  // ---- monitor screens ------------------------------------------------------
  // Drawn into a canvas a few times a second while something is happening. What
  // is on screen matches what the session is doing.
  function drawScreen(s, t) {
    const { ctx, c, tex } = s.desk.screen;
    const d = s.data;
    const w = c.width;
    const h = c.height;
    const state = s.pose;
    if (state === 'waiting') {
      const pulse = 0.75 + 0.25 * Math.sin(t * 5);
      ctx.fillStyle = `rgb(${(70 * pulse) | 0},${(44 * pulse) | 0},4)`;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#ffc24b';
      ctx.font = 'bold 90px -apple-system, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('?', w / 2, h / 2 - 12);
      ctx.font = 'bold 16px ui-monospace, Menlo, monospace';
      ctx.fillText(tr('status.waiting').toUpperCase(), w / 2, h - 28);
    } else if (state === 'idle') {
      const g = ctx.createLinearGradient(0, 0, w, h);
      g.addColorStop(0, '#0d1424');
      g.addColorStop(1, '#1b2340');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      const x = w / 2 + Math.sin(t * 0.4 + s.seed) * 90;
      const y = h / 2 + Math.cos(t * 0.3 + s.seed) * 40;
      ctx.fillStyle = '#d97757';
      ctx.beginPath();
      ctx.arc(x, y, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(230,236,255,0.6)';
      ctx.font = '13px ui-monospace, Menlo, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(new Date().toTimeString().slice(0, 5), 10, h - 12);
    } else {
      const term = state === 'watching';
      ctx.fillStyle = term ? '#05070a' : '#151924';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = term ? '#0f1a14' : '#1f2433';
      ctx.fillRect(0, 0, w, 20);
      for (let i = 0; i < 3; i++) {
        ctx.fillStyle = ['#ff5f57', '#febc2e', '#28c840'][i];
        ctx.beginPath();
        ctx.arc(10 + i * 12, 10, 4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#c9d1e8';
      ctx.font = '11px ui-monospace, Menlo, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      const act = d && d.activity ? `${verb(d.activity.verb)} ${d.activity.target}` : d && d.detail ? d.detail : '';
      ctx.fillText(String(act).slice(0, 38), 50, 14);
      s.scroll += 1;
      for (let i = 0; i < 14; i++) {
        const rr = rng((s.scroll + i) * 7919 + Math.floor(s.seed * 100));
        let x = 10 + Math.floor(rr() * 4) * 12;
        const y = 30 + i * 12;
        const parts = 1 + Math.floor(rr() * 4);
        for (let k = 0; k < parts && x < w - 20; k++) {
          const len = 14 + rr() * 60;
          ctx.fillStyle = term
            ? rr() > 0.8 ? '#7ee787' : '#3fb950'
            : ['#ff7b72', '#79c0ff', '#d2a8ff', '#a5d6ff', '#ffa657', '#7ee787', '#c9d1d9'][Math.floor(rr() * 7)];
          ctx.fillRect(x, y, len, 6);
          x += len + 6;
        }
      }
      if (Math.floor(t * 2) % 2) {
        ctx.fillStyle = term ? '#7ee787' : '#e6edf3';
        ctx.fillRect(10, 30 + 14 * 12, 7, 9);
      }
      if (d && d.tasks && d.tasks.total) {
        ctx.fillStyle = 'rgba(255,255,255,0.08)';
        ctx.fillRect(0, h - 4, w, 4);
        ctx.fillStyle = '#4ee08f';
        ctx.fillRect(0, h - 4, (w * d.tasks.done) / d.tasks.total, 4);
      }
    }
    tex.needsUpdate = true;
  }

  // ---- whiteboard + sign -------------------------------------------------------
  function drawWhiteboard() {
    if (!room.whiteboard || !st.scene) return;
    let todo = 0;
    let doing = 0;
    let done = 0;
    for (const s of st.scene.sessions) {
      if (!s.tasks) continue;
      done += s.tasks.done;
      const rest = s.tasks.total - s.tasks.done;
      if (s.tasks.doing) {
        doing++;
        todo += Math.max(0, rest - 1);
      } else todo += rest;
    }
    const waiting = st.scene.totals.waiting + (st.scene.totals.blocked || 0);
    const sig = [todo, doing, done, waiting, new Date().toDateString()].join(':');
    if (sig === room.whiteboard.sig) return;
    room.whiteboard.sig = sig;
    const tex = room.whiteboard.tex;
    const c = tex.image;
    const ctx = c.getContext('2d');
    const w = c.width;
    const h = c.height;
    ctx.fillStyle = '#f7f8fa';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#2a2d33';
    ctx.font = 'bold 30px -apple-system, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(tr('office.board'), 22, 42);
    ctx.font = '16px -apple-system, system-ui, sans-serif';
    ctx.fillStyle = '#6a6f7a';
    ctx.textAlign = 'right';
    ctx.fillText(new Date().toLocaleDateString(), w - 22, 40);
    ctx.textAlign = 'left';
    const cols = [
      [tr('office.todo'), todo, '#fff27a'],
      [tr('office.doing'), doing, '#ffb36b'],
      [tr('office.done'), done, '#9ff0b4'],
    ];
    const cw = (w - 40) / 3;
    cols.forEach(([name, count, color], i) => {
      const x = 20 + i * cw;
      if (i) {
        ctx.strokeStyle = '#c9ccd2';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x, 62);
        ctx.lineTo(x, h - 20);
        ctx.stroke();
      }
      ctx.fillStyle = '#3a3f4a';
      ctx.font = 'bold 18px -apple-system, system-ui, sans-serif';
      ctx.fillText(`${name} · ${count}`, x + 12, 86);
      for (let k = 0; k < Math.min(count, 9); k++) {
        ctx.save();
        ctx.translate(x + 38 + (k % 3) * 58, 128 + Math.floor(k / 3) * 70);
        ctx.rotate((((k * 37) % 9) - 4) * 0.02);
        ctx.fillStyle = color;
        ctx.shadowColor = 'rgba(0,0,0,0.18)';
        ctx.shadowBlur = 4;
        ctx.shadowOffsetY = 2;
        ctx.fillRect(-24, -26, 50, 52);
        ctx.shadowColor = 'transparent';
        ctx.strokeStyle = 'rgba(40,40,40,0.35)';
        ctx.lineWidth = 2;
        for (let l = 0; l < 3; l++) {
          ctx.beginPath();
          ctx.moveTo(-16, -12 + l * 11);
          ctx.lineTo(((k + l) * 13) % 18, -12 + l * 11);
          ctx.stroke();
        }
        ctx.restore();
      }
    });
    if (waiting) {
      ctx.fillStyle = '#d9482c';
      ctx.font = 'bold 20px -apple-system, system-ui, sans-serif';
      ctx.fillText('⚑ ' + tr('office.boardWaiting', waiting), 22, h - 24);
    }
    tex.needsUpdate = true;
  }

  function drawSign() {
    if (!room.sign) return;
    const text = (st.officeName || tr('office.sign')).toUpperCase().slice(0, 22);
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
    // Helpers draw from the same pool, so nobody shares a name with a desk.
    const helperKeys = [];
    for (const s0 of lay.stations) {
      if (s0.kind === 'session') for (const x of L.helperSeats(s0.data.agents)) helperKeys.push('agent:' + x.agent.id);
    }
    st.names = L.assignNames(lay.stations.map((s) => s.key).concat(helperKeys));
    if (!st.webgl || !scene3) return renderHud();
    if (Math.abs(lay.W - room.W) > 0.01 || Math.abs(lay.D - room.D) > 0.01) {
      buildRoom(lay.W, lay.D);
      drawSign();
    }
    const seen = new Set();
    for (const s0 of lay.stations) {
      seen.add(s0.key);
      const s = stations.get(s0.key) || createStation(s0);
      if (!drag || drag.key !== s0.key) s.target.set(s0.x, 0, s0.z);
      s.rotY = s0.rotY;
      if (!s.placed) {
        s.group.position.copy(s.target);
        s.group.rotation.y = s0.rotY;
        s.placed = true;
      }
      s.data = s0.data;
      s.kind = s0.kind;
      const pose = L.poseFor(s0.kind, s0.data);
      if (pose !== s.pose) {
        s.pose = pose;
        s.screenAt = -1; // redraw now
      }
      syncHelpers(s);
    }
    for (const [key, s] of stations) {
      if (!seen.has(key)) {
        burstAt(s.group.position.clone().setY(1.2), 0x8a93a6, 20);
        stations.delete(key);
        disposeStation(s);
      }
    }
    drawWhiteboard();
    if (st.focus && !stations.has(st.focus)) st.focus = null;
    for (const ev of L.diffEvents(prev, next)) onEvent(ev);
    if (!prev) frameAll(true);
    renderHud();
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

  function onEvent(ev) {
    const key = ev.sid ? 'session:' + ev.sid : ev.job ? 'job:' + ev.job : '';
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
      case 'activity':
        text = `${who} · ${verb(ev.verb)} ${ev.text || ''}`;
        break;
      case 'idle':
        text = tr('office.ev.idle', who);
        tone = 'ok';
        if (at) burstAt(at, 0x4ee08f, 14);
        break;
      case 'agent':
        text = tr('office.ev.agent', who, ev.text);
        tone = 'agent';
        break;
      case 'agentDone':
        text = tr('office.ev.agentDone', ev.text, who);
        tone = 'mute';
        break;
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
    st.feed.unshift({ at: Date.now(), text, tone, chatter: ev.kind === 'activity', key });
    // Tool activity changes every tick on a busy machine; left alone it would
    // push "waiting for you" off the feed within seconds.
    let chatter = 0;
    st.feed = st.feed.filter((f) => !f.chatter || ++chatter <= 3).slice(0, 7);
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
    const d = Math.max(lay.W, lay.D) * 1.22 + 3.5;
    const target = new THREE.Vector3(0.6, 0.6, 0);
    const cam = new THREE.Vector3(d * 0.6, d * 0.62, d * 0.8);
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
    st.focus = key;
    save();
    const s = key && stations.get(key);
    if (s && !(opts && opts.noFly)) {
      // Aim at the person, not the desk centre.
      const p = s.person.head.getWorldPosition(new THREE.Vector3());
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
      .concat((st.scene.jobs || []).filter((j) => j.blocked).map((j) => 'job:' + j.short));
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
        m.material.transparent = o < 1;
        m.material.opacity = o;
        m.material.depthWrite = o >= 1;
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
  function openBoard(open) {
    st.boardOpen = open;
    if (open) vscode.postMessage({ type: 'board' });
    renderHud();
  }
  function pickAt(x, y) {
    if (!camera) return null;
    ndc.set((x / window.innerWidth) * 2 - 1, -(y / window.innerHeight) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const targets = [];
    for (const s of stations.values()) targets.push(s.hit);
    if (room.whiteboard) targets.push(room.whiteboard.face);
    const hit = ray.intersectObjects(targets, false)[0];
    return hit ? hit.object.userData.pick : null;
  }
  canvas.addEventListener('pointerdown', (ev) => {
    downAt = { x: ev.clientX, y: ev.clientY };
    if (!st.arrange || ev.button !== 0) return;
    const k = pickAt(ev.clientX, ev.clientY);
    if (!stations.has(k)) return;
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
      endDrag(moved > 5);
      if (moved > 5) return;
    }
    if (moved > 5) return;
    const k = pickAt(ev.clientX, ev.clientY);
    if (k === BOARD) return openBoard(true);
    const s = k && stations.get(k);
    if (s) burstAt(s.group.position.clone().setY(1.8), 0xff8a5c, 8);
    focus(k || null, k ? undefined : { noFly: !st.focus });
  });
  canvas.addEventListener('dblclick', (ev) => {
    const k = pickAt(ev.clientX, ev.clientY);
    if (k) primary(k);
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
  labels.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-key]');
    if (el) focus(el.getAttribute('data-key'));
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

  hud.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-do]');
    if (!b) return;
    const what = b.getAttribute('data-do');
    const key = b.getAttribute('data-key') || st.focus;
    switch (what) {
      case 'focus':
        st.boardOpen = false;
        return focus(key);
      case 'overview':
      case 'close':
        return focus(null);
      case 'waiting':
        return nextWaiting();
      case 'rotate':
        return toggleRotate();
      case 'daynight':
        return toggleDay();
      case 'board':
        return openBoard(!st.boardOpen);
      case 'arrange':
        return toggleArrange();
      case 'sidebar':
        return vscode.postMessage({ type: 'openSidebar' });
    }
    const d = entityData(key);
    if (!d) return;
    if (key.startsWith('session:')) {
      const p = sessionParams(d);
      if (what === 'resume') send('resumeSession', p);
      else if (what === 'files') send('sessionFiles', p);
      else if (what === 'transcript') send('openTranscript', p);
      else if (what === 'menu') send('sessionMenu', p);
    } else if (what === 'attach' || what === 'logs') send('jobAction', { verb: what, short: d.short });
    else if (what === 'menu') send('jobMenu', { short: d.short });
  });

  window.addEventListener('keydown', (ev) => {
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    const onButton = ev.target && ev.target.closest && ev.target.closest('button');
    const k = ev.key;
    if (k === 'ArrowRight' || k === 'ArrowDown' || (k === 'Tab' && !ev.shiftKey)) {
      step(1);
      ev.preventDefault();
    } else if (k === 'ArrowLeft' || k === 'ArrowUp' || (k === 'Tab' && ev.shiftKey)) {
      step(-1);
      ev.preventDefault();
    } else if (k === 'Enter' && st.focus && !onButton) {
      primary(st.focus);
    } else if (k === 'Escape') {
      if (st.boardOpen) openBoard(false);
      else if (st.arrange) toggleArrange();
      else focus(null);
    } else if (k === 'b' || k === 'B') {
      openBoard(!st.boardOpen);
    } else if (k === 'o' || k === 'O') {
      toggleArrange();
    } else if (k === 'w' || k === 'W') {
      nextWaiting();
    } else if (k === 'n' || k === 'N') {
      toggleDay();
    } else if (k === ' ' && !onButton) {
      toggleRotate();
      ev.preventDefault();
    } else if (k === 'f' || k === 'F') {
      frameAll(false);
    } else if (k === 'g' || k === 'G') {
      toggleTuning();
    }
  });

  // =================================================================== HUD ===
  let flashMsg = '';
  let flashTimer = null;
  function flash(msg) {
    flashMsg = msg;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      flashMsg = '';
      renderHud();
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
    let sub = '';
    if (g.minutesLeft != null) sub = tr('mc.runsOut', minutes(g.minutesLeft));
    else if (g.resetsAt) {
      const left = (Date.parse(g.resetsAt) - Date.now()) / 60000;
      if (left > 0) sub = tr('mc.resets', minutes(Math.round(left)));
    }
    return `<div class="gauge">${gaugeSvg(g.pct, color)}<div class="gv"><b>${g.pct}%</b><span>${esc(label)}</span>${sub ? `<em>${esc(sub)}</em>` : ''}</div></div>`;
  }
  const badge = (text, cls) => (text ? `<span class="bdg ${cls || ''}">${esc(text)}</span>` : '');
  const meter = (pct, color, label) =>
    `<div class="meter"><div class="mt"><span>${esc(label)}</span><b>${pct}%</b></div>` +
    `<div class="bar"><i style="width:${Math.max(0, Math.min(100, pct))}%;background:${color}"></i></div></div>`;

  function head(key, stateColor, stateText, title, sub) {
    return (
      `<div class="dh"><span class="avatar" style="--c:${hex(L.lookFor(key).shirt)}">${esc((nameOf(key) || '?').slice(0, 1))}</span><div class="dt">` +
      `<b>${esc(nameOf(key))} <i style="--c:${stateColor}">● ${esc(stateText)}</i></b>` +
      `<span class="ttl">${esc(title)}</span><span>${sub}</span></div>` +
      `<button class="x" data-do="close" title="Esc" aria-label="${esc(tr('mc.close'))}">✕</button></div>`
    );
  }

  function sessionDetail(key, s) {
    let h = head(
      key,
      hex(L.statusColor(s.status)),
      tr('status.' + s.status),
      s.title || tr('live.untitled'),
      esc(s.project) + (s.branch ? ' · ' + esc(s.branch) : '') + (s.worktree ? ' · ⑂ ' + esc(s.worktree) : '')
    );
    h += `<div class="bdgs">${badge(s.model, 'model')}${badge(s.effort, 'effort')}`;
    if (s.mode && s.mode !== 'normal') h += badge(s.mode, 'mode');
    if (s.permissionMode && s.permissionMode !== s.mode) h += badge(s.permissionMode, 'perm');
    if (s.remote) h += badge(tr('live.remote'), 'remote');
    if (s.tmux) h += badge('tmux', 'tmux');
    if (s.job) h += badge('bg', 'bg');
    h += `</div>`;
    if (s.waiting) h += `<div class="askbox"><b>${esc(tr('live.waitingYou'))}</b>${s.question ? `<p>${esc(s.question)}</p>` : ''}</div>`;
    if (s.window) h += meter(s.pct, hex(L.ctxColor(s.pct)), tr('mc.context', kfmt(s.tokens), kfmt(s.window)));
    if (s.tasks) {
      h += meter(Math.round((s.tasks.done / s.tasks.total) * 100), '#5b6172', tr('mc.tasks', s.tasks.done, s.tasks.total));
      if (s.tasks.doing) h += `<div class="doing">▸ ${esc(s.tasks.doing)}</div>`;
    }
    if (s.activity) h += `<div class="act"><span class="v">${esc(verb(s.activity.verb))}</span> ${esc(s.activity.target)}</div>`;
    if (s.lastPrompt) h += `<blockquote>${esc(s.lastPrompt)}</blockquote>`;
    const running = s.agents.filter((a) => a.running);
    if (s.agents.length) {
      h += `<div class="sub">${esc(tr('mc.agents', running.length, s.agents.length - running.length))}</div><ul class="agents">`;
      for (const a of running.concat(s.agents.filter((x) => !x.running).slice(0, 5))) {
        h +=
          `<li class="${a.running ? 'on' : ''}" style="--d:${a.depth}"><i></i><b>${esc(a.type)}</b>` +
          `<span>${esc(a.activity ? verb(a.activity.verb) + ' ' + a.activity.target : a.description)}</span>` +
          `<em>${a.tokens ? kfmt(a.tokens) : ''}</em></li>`;
      }
      h += `</ul>`;
    }
    const joinable = s.alive && s.tmux;
    const resumeLabel = tr((s.kind && s.kind !== 'interactive') || joinable ? 'act.attach' : 'act.resume');
    h += `<div class="acts"><button class="pri" data-do="resume">▶ ${esc(resumeLabel)}</button>`;
    h += `<button data-do="files">${esc(tr('act.files'))}</button>`;
    h += `<button data-do="transcript">${esc(tr('act.transcript'))}</button>`;
    h += `<button data-do="menu" aria-label="${esc(tr('mc.more'))}" title="${esc(tr('mc.more'))}">⋯</button></div>`;
    h += `<div class="meta">${esc(tr('mc.started', ago(s.startedAt)))} · ${esc(tr('mc.moved', ago(s.lastActivityAt)))}</div>`;
    return h;
  }

  function jobDetail(key, j) {
    let h = head(key, hex(L.jobColor(j)), jobState(j.state), j.name, esc(j.project) + ' · ' + esc(tr('mc.background')));
    h += `<div class="bdgs">${badge('bg', 'bg')}${j.tokens ? badge(kfmt(j.tokens) + ' tok', 'model') : ''}</div>`;
    if (j.blocked) {
      h += `<div class="askbox"><b>${esc(tr('live.waitingYou'))}</b><p>${esc(j.needs || j.detail)}</p>`;
      if (j.suggestedReply) h += `<div class="reply"><span>${esc(tr('mc.suggested'))}</span>${esc(j.suggestedReply)}</div>`;
      h += `</div>`;
    } else if (j.detail) h += `<div class="act">${esc(j.detail)}</div>`;
    h += `<div class="acts"><button class="pri" data-do="attach">▶ ${esc(tr('act.attach'))}</button>`;
    h += `<button data-do="logs">${esc(tr('act.jobLogs'))}</button>`;
    h += `<button data-do="menu" aria-label="${esc(tr('mc.more'))}" title="${esc(tr('mc.more'))}">⋯</button></div>`;
    h += `<div class="meta">${esc(tr('mc.moved', ago(j.updatedAt)))}</div>`;
    return h;
  }

  function boardHtml() {
    const b = st.board || { todo: [], doing: [], done: [], more: {} };
    const need = [];
    for (const s0 of (st.layout && st.layout.stations) || []) {
      if (L.poseFor(s0.kind, s0.data) !== 'waiting') continue;
      const d = s0.data;
      need.push({ key: s0.key, project: d.project, subject: d.question || d.needs || d.title || d.name });
    }
    const col = (cls, title, cards, more) => {
      let h = `<section class="c-${cls}"><h3><span>${esc(title)}</span><b>${cards.length + (more || 0)}</b></h3><div class="cards">`;
      for (const c of cards) {
        const key = c.key || 'session:' + c.sid;
        h += `<button ${attrs({ do: 'focus', key })}><span>${esc(c.subject)}</span><em>${esc(nameOf(key))} · ${esc(c.project)}</em></button>`;
      }
      if (more) h += `<p>${esc(tr('office.boardMore', more))}</p>`;
      return h + `</div></section>`;
    };
    return (
      `<div class="board" role="dialog" aria-label="${esc(tr('office.board'))}"><header><b>${esc(tr('office.board'))}</b>` +
      `<button class="x" data-do="board" title="Esc" aria-label="${esc(tr('mc.close'))}">✕</button></header><div class="cols">` +
      col('need', tr('mc.needYou'), need) +
      col('todo', tr('office.todo'), b.todo, b.more.todo) +
      col('doing', tr('office.doing'), b.doing, b.more.doing) +
      col('done', tr('office.done'), b.done, b.more.done) +
      `</div></div>`
    );
  }

  let lastHud = '';
  function renderHud() {
    const sc = st.scene;
    const tot = (sc && sc.totals) || { sessions: 0, waiting: 0, busy: 0, agents: 0, blocked: 0 };
    const need = tot.waiting + (tot.blocked || 0);
    let h = '';
    h += `<div class="card tl"><b class="ttl">${esc(tr('office.title', st.officeName || tr('office.defaultName')))}<span>.</span></b>`;
    h += `<p>${esc(tr('office.hint'))}</p>`;
    h += `<div class="stats">`;
    h += `<div class="stat"><b>${tot.sessions}</b><span>${esc(tr('mc.sessions'))}</span></div>`;
    h += `<div class="stat busy"><b>${tot.busy}</b><span>${esc(tr('mc.busy'))}</span></div>`;
    h += `<div class="stat agent"><b>${tot.agents}</b><span>${esc(tr('mc.agentsShort'))}</span></div>`;
    h += `<div class="stat ${need ? 'warn' : ''}"><b>${need}</b><span>${esc(tr('mc.needYou'))}</span></div>`;
    h += `</div>`;
    const g5 = gauge(tr('usage.session'), sc && sc.usage && sc.usage.five);
    const g7 = gauge(tr('usage.week'), sc && sc.usage && sc.usage.week);
    if (g5 || g7) h += `<div class="gauges">${g5}${g7}</div>`;
    h += `</div>`;

    h += `<div class="tools">`;
    const tool = (act, key, icon, label, cls, extra) =>
      `<button data-do="${act}" class="${cls || ''}" title="${esc(label)} (${key})" aria-label="${esc(label)}"><i>${icon}</i><span>${esc(label)}</span>${extra || ''}</button>`;
    h += tool('overview', 'Esc', '⌂', tr('mc.overview'), st.focus ? '' : 'on');
    h += tool('board', 'B', '▦', tr('office.boardBtn'), st.boardOpen ? 'on' : '');
    h += tool('arrange', 'O', '✥', tr('office.arrange'), st.arrange ? 'on' : '');
    h += tool('daynight', 'N', st.day ? '☀' : '☾', tr(st.day ? 'office.day' : 'office.night'), 'hot');
    h += tool('rotate', 'Space', '↻', tr('mc.rotate'), st.autoRotate && !st.calm ? 'on' : '');
    if (need) h += tool('waiting', 'W', '!', tr('mc.nextWaiting'), 'warn', ` <b>${need}</b>`);
    h += `<button data-do="sidebar" class="ghost">${esc(tr('mc.sidebar'))}</button>`;
    h += `</div>`;

    if (st.feed.length) {
      h += `<div class="feed">`;
      for (const f of st.feed) {
        h += `<div class="ev ${f.tone}" ${f.key ? attrs({ do: 'focus', key: f.key }) : ''}><i></i><span>${esc(f.text)}</span><em>${esc(ago(f.at))}</em></div>`;
      }
      h += `</div>`;
    }

    const d = entityData(st.focus);
    if (d) h += `<aside class="detail">${st.focus.startsWith('job:') ? jobDetail(st.focus, d) : sessionDetail(st.focus, d)}</aside>`;

    // The roster: everyone in the office, one chip each.
    if (st.layout && st.layout.stations.length) {
      h += `<div class="roster">`;
      for (const s0 of st.layout.stations) {
        const data = s0.data;
        const pose = L.poseFor(s0.kind, data);
        const dot = s0.kind === 'job' ? hex(L.jobColor(data)) : hex(L.statusColor(data.status));
        h +=
          `<button class="chip ${pose === 'waiting' ? 'warn' : ''} ${st.focus === s0.key ? 'on' : ''}" ${attrs({ do: 'focus', key: s0.key })} ` +
          `title="${esc((s0.kind === 'job' ? data.name : data.title) || '')}"><i style="--c:${dot}"></i>${esc(nameOf(s0.key))}` +
          (s0.kind === 'job' ? '<em>bg</em>' : '') +
          `</button>`;
      }
      h += `</div>`;
    }

    if (sc && !sc.sessions.length && !(sc.jobs || []).length) {
      h += `<div class="emptyst"><b>${esc(tr('office.empty'))}</b><span>${esc(tr('mc.emptyHint'))}</span>`;
      if (tot.hidden) h += `<span>${esc(tr('mc.hidden', tot.hidden))}</span>`;
      h += `</div>`;
    }
    if (!st.webgl) h += `<div class="emptyst"><b>${esc(tr('mc.noWebgl'))}</b><span>${esc(tr('mc.noWebglHint'))}</span></div>`;
    if (!sc) h += `<div class="emptyst"><b>${esc(tr('boot.loading'))}</b></div>`;
    h += `<div class="keys"><kbd>←</kbd><kbd>→</kbd> ${esc(tr('mc.k.select'))} · <kbd>↵</kbd> ${esc(tr('mc.k.resume'))} · <kbd>W</kbd> ${esc(tr('mc.k.waiting'))} · <kbd>N</kbd> ${esc(tr('office.k.daynight'))} · <kbd>G</kbd> ${esc(tr('office.k.tune'))} · <kbd>Esc</kbd> ${esc(tr('mc.k.overview'))}</div>`;
    if (st.boardOpen) h += boardHtml();
    if (flashMsg) h += `<div class="flash">${esc(flashMsg)}</div>`;

    // Only touch the DOM when the HUD changed: a rewrite every tick would eat a
    // click that lands mid-rewrite and drop keyboard focus from its buttons.
    if (h === lastHud) return;
    const active = document.activeElement;
    const activeDo = active && active.getAttribute && active.getAttribute('data-do');
    const activeKey = active && active.getAttribute && active.getAttribute('data-key');
    lastHud = h;
    const scrolls = [...hud.querySelectorAll('.board .cards')].map((el) => el.scrollTop);
    hud.innerHTML = h;
    if (scrolls.length) hud.querySelectorAll('.board .cards').forEach((el, i) => (el.scrollTop = scrolls[i] || 0));
    if (activeDo) {
      const sel = `[data-do="${CSS.escape(activeDo)}"]` + (activeKey ? `[data-key="${CSS.escape(activeKey)}"]` : '');
      const back = hud.querySelector(sel);
      if (back) back.focus({ preventScroll: true });
    }
  }
  setInterval(renderHud, 5000);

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

  const ICON = { waiting: '✋', typing: '⌨', watching: '▤', idle: '☕' };
  function updateLabels() {
    const near = camera.position.distanceTo(controls.target) < 14;
    for (const s of stations.values()) {
      const d = s.data;
      const color = s.kind === 'job' ? L.jobColor(d) : L.statusColor(d.status);
      const more = s.kind === 'session' ? d.agents.filter((a) => a.running).length - s.helpers.size : 0;
      const show = st.focus === s.key || st.hover === s.key;
      const sub = show
        ? `<i>${esc(s.kind === 'job' ? d.name : d.title || '')}</i>` +
          (s.kind === 'session' && d.activity ? `<i class="v">${esc(verb(d.activity.verb))} ${esc(d.activity.target)}</i>` : '')
        : '';
      const html =
        `<b style="--c:${hex(color)}">${esc(nameOf(s.key))}<small>${ICON[s.pose] || ''}</small>` +
        `${s.kind === 'job' ? '<em>bg</em>' : ''}${more > 0 ? `<em>+${more}</em>` : ''}</b>` + sub;
      s.label.classList.toggle('waiting', s.pose === 'waiting');
      s.person.head.getWorldPosition(tmpV);
      tmpV.y += s.pose === 'waiting' ? 0.78 : 0.58;
      placeLabel(s.label, tmpV, s.key, html);
      for (const h of s.helpers.values()) {
        // From across the room the helpers' chips would cover the names that matter.
        if (!near && !show) {
          h.label.style.display = 'none';
          continue;
        }
        h.person.head.getWorldPosition(tmpV);
        tmpV.y += 0.48;
        placeLabel(h.label, tmpV, s.key, `<b style="--c:#7fe3ff">${esc(nameOf('agent:' + h.agent.id))}<small>${esc(h.agent.type)}</small></b>`);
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
      controls.target.x = THREE.MathUtils.clamp(controls.target.x, -st.layout.W / 2, st.layout.W / 2);
      controls.target.z = THREE.MathUtils.clamp(controls.target.z, -st.layout.D / 2, st.layout.D / 2);
    }
    controls.target.y = THREE.MathUtils.clamp(controls.target.y, 0, 2.5);
    controls.update();
    updateOffset(dt);
    updateDayNight(dt);
    updateWalls(dt);

    if (room.clock) {
      const now = new Date();
      const m = now.getMinutes() + now.getSeconds() / 60;
      room.clock.min.rotation.z = -(m / 60) * Math.PI * 2;
      room.clock.hour.rotation.z = -(((now.getHours() % 12) + m / 60) / 12) * Math.PI * 2;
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

      animatePerson(s.person, s.pose, t, dt, s.seed);
      const waiting = s.pose === 'waiting';
      const idle = s.pose === 'idle';
      const kind = waiting ? 'ask' : 'zz';
      if (s.bubble.material.map !== bubbleTexture(kind)) s.bubble.material.map = bubbleTexture(kind);
      const bubbleGoal = waiting ? 1 : idle && !st.calm ? 0.55 : 0;
      s.bubble.material.opacity = damp(s.bubble.material.opacity, bubbleGoal, 6, dt);
      s.bubble.visible = s.bubble.material.opacity > 0.02;
      s.bubble.position.y = (waiting ? 2.4 : 1.95) + (st.calm ? 0 : Math.sin(t * 3 + s.seed) * 0.05);
      s.bubble.position.z = waiting ? 1.05 : 0.8;
      s.bubble.scale.setScalar(waiting ? 0.42 : 0.28);

      const focused = st.focus === s.key;
      const hovered = st.hover === s.key;
      const rm = s.ring.material;
      rm.opacity = damp(rm.opacity, focused || (drag && drag.over === s.key) ? 1 : hovered ? 0.5 : waiting ? 0.6 : 0, 8, dt);
      rm.emissiveIntensity = 1.5 + (focused && !st.calm ? Math.sin(t * 4) * 0.6 : 0);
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
        animatePerson(h.person, 'laptop', t, dt, h.seed);
      }
    }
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
    } else if (m.type === 'board' && m.board) {
      st.board = m.board;
      if (st.boardOpen) renderHud();
    } else if (m.type === 'scene' && m.scene) {
      applyScene(m.scene);
      if (st.boardOpen) vscode.postMessage({ type: 'board' });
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
