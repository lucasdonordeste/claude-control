/* Claude Control — Mission Control: the 3D view.
   Every live session is a glowing core, its subagents orbit it, background
   sessions ride an outer ring, and the HUD around the canvas says what each one
   is doing and lets you act on it. The host pushes a scene every live tick;
   this file only draws it. Loaded after vendor/three.min.js (window.THREE) and
   mission-layout.js (window.CCMission). */
(function () {
  const vscode = acquireVsCodeApi();
  const THREE = window.THREE;
  const L = window.CCMission;
  const hud = document.getElementById('hud');
  const labels = document.getElementById('labels');
  const canvas = document.getElementById('scene');

  // ---- i18n + escaping -------------------------------------------------------
  let T = {};
  function tr(key, ...args) {
    let s = T[key] != null ? T[key] : key;
    if (args.length) s = s.replace(/\{(\d+)\}/g, (m, i) => (args[i] == null ? m : String(args[i])));
    return s;
  }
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
    const h = Math.floor(m / 60);
    return h + 'h' + String(m % 60).padStart(2, '0');
  }
  const hex = (c) => '#' + c.toString(16).padStart(6, '0');
  const verb = (v) => (T['activity.' + v] != null ? tr('activity.' + v) : v);
  const jobState = (v) => (T['job.state.' + v] != null ? tr('job.state.' + v) : v);

  // ---- state -----------------------------------------------------------------
  const saved = vscode.getState() || {};
  const st = {
    scene: null,
    layout: null,
    focus: saved.focus || null, // 'session:<id>' | 'job:<short>' | null
    hover: null,
    autoRotate: saved.autoRotate !== false,
    calm: false,
    quality: 'high',
    feed: [],
    webgl: true,
  };
  const save = () => vscode.setState({ focus: st.focus, autoRotate: st.autoRotate });
  const osReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---- renderer --------------------------------------------------------------
  let renderer, scene3, camera, controls, composer, bloom, clock;
  let glowTex, starField, radar, sweep;
  const world = { sessions: new Map(), jobs: new Map(), groups: new Map(), dying: [], particles: [] };

  const elapsed = () => (clock.getElapsed ? clock.getElapsed() : clock.getElapsedTime());

  function makeGlowTexture() {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grd.addColorStop(0, 'rgba(255,255,255,1)');
    grd.addColorStop(0.18, 'rgba(255,255,255,0.75)');
    grd.addColorStop(0.45, 'rgba(255,255,255,0.18)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 128, 128);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  function glowSprite(color, scale, opacity) {
    const m = new THREE.SpriteMaterial({
      map: glowTex,
      color,
      transparent: true,
      opacity: opacity == null ? 0.85 : opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const s = new THREE.Sprite(m);
    s.scale.setScalar(scale);
    return s;
  }

  function initRenderer() {
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    } catch (e) {
      st.webgl = false;
      return false;
    }
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    scene3 = new THREE.Scene();
    scene3.background = new THREE.Color(0x04060c);
    scene3.fog = new THREE.FogExp2(0x04060c, 0.014);
    camera = new THREE.PerspectiveCamera(48, 1, 0.1, 600);
    camera.position.set(0, 13, 21);
    controls = new THREE.OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.minDistance = 3.5;
    controls.maxDistance = 140;
    controls.maxPolarAngle = Math.PI * 0.47;
    controls.autoRotateSpeed = 0.35;
    controls.addEventListener('start', () => {
      fly.active = false;
    });
    // Timer replaced Clock in r18x; it only advances when update() is called,
    // which the frame loop does once per frame.
    clock = THREE.Timer ? new THREE.Timer() : new THREE.Clock();
    if (clock.connect) clock.connect(document);
    glowTex = makeGlowTexture();

    scene3.add(new THREE.AmbientLight(0x8090c0, 0.55));
    const key = new THREE.DirectionalLight(0xffffff, 1.1);
    key.position.set(6, 12, 8);
    scene3.add(key);
    scene3.add(new THREE.HemisphereLight(0x6a7cff, 0x1a0f08, 0.45));

    buildStars();
    buildRadar();
    setupComposer();
    resize();
    return true;
  }

  function setupComposer() {
    composer = null;
    bloom = null;
    if (st.quality === 'low') return;
    try {
      composer = new THREE.EffectComposer(renderer);
      composer.addPass(new THREE.RenderPass(scene3, camera));
      bloom = new THREE.UnrealBloomPass(new THREE.Vector2(256, 256), 0.72, 0.5, 0.22);
      composer.addPass(bloom);
      composer.addPass(new THREE.OutputPass());
    } catch (e) {
      composer = null; // no float render targets — plain rendering still works
    }
  }

  function buildStars() {
    const n = 2200;
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const r = 90 + Math.random() * 160;
      const th = Math.random() * Math.PI * 2;
      const ph = Math.acos(2 * Math.random() - 1);
      pos[i * 3] = r * Math.sin(ph) * Math.cos(th);
      pos[i * 3 + 1] = Math.abs(r * Math.cos(ph)) * 0.8 - 10;
      pos[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
      const warm = Math.random();
      col[i * 3] = 0.7 + warm * 0.3;
      col[i * 3 + 1] = 0.75 + warm * 0.15;
      col[i * 3 + 2] = 1 - warm * 0.25;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const m = new THREE.PointsMaterial({
      size: 2.2,
      map: glowTex,
      alphaTest: 0.01,
      sizeAttenuation: true,
      vertexColors: true,
      transparent: true,
      opacity: 0.75,
      depthWrite: false,
      fog: false,
    });
    starField = new THREE.Points(g, m);
    scene3.add(starField);
  }

  function circle(radius, segments, color, opacity) {
    const pts = [];
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(a) * radius, 0, Math.sin(a) * radius));
    }
    const g = new THREE.BufferGeometry().setFromPoints(pts);
    return new THREE.LineLoop(
      g,
      new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false })
    );
  }

  // The floor: a radar scope — concentric range rings, spokes and a sweep.
  function buildRadar() {
    radar = new THREE.Group();
    radar.position.y = -1.6;
    for (let r = 4; r <= 48; r += 4) radar.add(circle(r, 160, 0x4a6fa5, r % 12 === 0 ? 0.22 : 0.09));
    const spokes = [];
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      spokes.push(new THREE.Vector3(Math.cos(a) * 2, 0, Math.sin(a) * 2));
      spokes.push(new THREE.Vector3(Math.cos(a) * 48, 0, Math.sin(a) * 48));
    }
    radar.add(
      new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints(spokes),
        new THREE.LineBasicMaterial({ color: 0x4a6fa5, transparent: true, opacity: 0.07, depthWrite: false })
      )
    );
    sweep = new THREE.Mesh(
      new THREE.RingGeometry(0.5, 48, 64, 1, 0, 0.55),
      new THREE.MeshBasicMaterial({
        color: 0x3fa9ff,
        transparent: true,
        opacity: 0.025,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    sweep.rotation.x = -Math.PI / 2;
    radar.add(sweep);
    scene3.add(radar);
  }

  // With the detail panel open the focused node should sit in the middle of what
  // is left of the screen, not behind the panel: shift the projection by half
  // the panel's width, eased so the frame slides rather than jumps.
  const offset = { cur: 0, goal: 0 };
  function updateOffset(dt) {
    const panel = hud.querySelector('.detail');
    offset.goal = panel && window.innerWidth > 720 ? (panel.offsetWidth + 14) / 2 : 0;
    if (Math.abs(offset.goal - offset.cur) < 0.5) {
      if (offset.cur === offset.goal) return;
      offset.cur = offset.goal;
    } else {
      offset.cur += (offset.goal - offset.cur) * Math.min(1, dt * 6);
    }
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (offset.cur) camera.setViewOffset(w, h, offset.cur, 0, w, h);
    else camera.clearViewOffset();
  }

  function resize() {
    if (!renderer) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    offset.cur = -1; // force the view offset to be re-applied at the new size
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, st.quality === 'low' ? 1 : 2));
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
    if (composer) {
      composer.setPixelRatio(renderer.getPixelRatio());
      composer.setSize(w, h);
    }
  }
  window.addEventListener('resize', resize);

  // ---- entities ---------------------------------------------------------------
  function arcMesh(radius, tube, pct, color, opacity) {
    const arc = Math.max(0.001, Math.min(1, pct)) * Math.PI * 2;
    const m = new THREE.Mesh(
      new THREE.TorusGeometry(radius, tube, 8, 128, arc),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: opacity == null ? 1 : opacity, depthWrite: false })
    );
    m.rotation.x = Math.PI / 2;
    return m;
  }

  function replaceArc(e, key, radius, tube, pct, color, opacity) {
    const old = e[key];
    const sig = pct.toFixed(3) + ':' + color;
    if (old && old.userData.sig === sig) return;
    if (old) {
      e.group.remove(old);
      old.geometry.dispose();
      old.material.dispose();
    }
    if (pct <= 0) {
      e[key] = null;
      return;
    }
    const m = arcMesh(radius, tube, pct, color, opacity);
    m.userData.sig = sig;
    e.group.add(m);
    e[key] = m;
  }

  function makeLabel(cls) {
    const el = document.createElement('div');
    el.className = 'lbl ' + (cls || '');
    labels.appendChild(el);
    return el;
  }

  function createSession(s) {
    const color = L.statusColor(s.status);
    const group = new THREE.Group();
    const core = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.6, 1),
      new THREE.MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity: 0.9,
        roughness: 0.35,
        metalness: 0.25,
        flatShading: true,
      })
    );
    core.userData.pick = 'session:' + s.id;
    const shell = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.92, 1),
      new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.16, depthWrite: false })
    );
    const glow = glowSprite(color, 3.6, 0.7);
    const track = arcMesh(1.32, 0.018, 1, 0xffffff, 0.08);
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.06, 0.32, 14, 20, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0xffc24b,
        transparent: true,
        opacity: 0.35,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    beam.position.y = 7.4;
    beam.visible = false;
    const shock = new THREE.Mesh(
      new THREE.RingGeometry(0.92, 1, 64),
      new THREE.MeshBasicMaterial({
        color: 0xffc24b,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    shock.rotation.x = -Math.PI / 2;
    shock.position.y = -1.55;
    group.add(core, shell, glow, track, beam, shock);
    group.scale.setScalar(0.001);
    scene3.add(group);
    const e = {
      kind: 'session',
      id: s.id,
      group,
      core,
      shell,
      glow,
      beam,
      shock,
      ctxArc: null,
      taskArc: null,
      agents: new Map(),
      label: makeLabel('s'),
      target: new THREE.Vector3(),
      born: elapsed(),
      grow: 0,
      data: s,
      sig: '',
    };
    world.sessions.set(s.id, e);
    return e;
  }

  function updateSession(e, s, p) {
    e.data = s;
    e.target.set(p.x, p.y, p.z);
    const color = L.statusColor(s.status);
    e.core.material.color.setHex(color);
    e.core.material.emissive.setHex(color);
    e.core.material.emissiveIntensity = s.status === 'idle' ? 0.35 : s.waiting ? 1.3 : 0.95;
    e.shell.material.color.setHex(color);
    e.glow.material.color.setHex(color);
    e.glow.material.opacity = s.status === 'idle' ? 0.32 : 0.75;
    e.beam.visible = s.waiting;
    replaceArc(e, 'ctxArc', 1.32, 0.045, (s.pct || 0) / 100, L.ctxColor(s.pct || 0), 0.95);
    const tp = s.tasks && s.tasks.total ? s.tasks.done / s.tasks.total : 0;
    replaceArc(e, 'taskArc', 1.5, 0.022, tp, 0xe8ecff, 0.65);
    syncAgents(e, s);
    const sig = [s.title, s.status, s.activity && s.activity.verb, s.activity && s.activity.target, s.pct].join('|');
    if (sig !== e.sig) {
      e.sig = sig;
      const act = s.waiting
        ? `<span class="ask">● ${esc(tr('status.waiting'))}</span>`
        : s.activity
          ? `<span class="v">${esc(verb(s.activity.verb))}</span> ${esc(s.activity.target)}`
          : `<span class="m">${esc(tr('status.' + s.status))}</span>`;
      e.label.innerHTML =
        `<b style="--c:${hex(color)}">${esc(s.title || tr('live.untitled'))}</b>` + `<i>${act}</i>`;
      e.label.classList.toggle('waiting', !!s.waiting);
    }
  }

  function syncAgents(e, s) {
    const keep = L.visibleAgents(s.agents, st.calm ? 4 : 10);
    const ids = new Set(keep.map((a) => a.id));
    for (const [id, a] of e.agents) {
      if (!ids.has(id)) {
        disposeAgent(e, a);
        e.agents.delete(id);
      }
    }
    keep.forEach((a, i) => {
      let ae = e.agents.get(a.id);
      const color = a.running ? 0x7fe3ff : 0x58627a;
      if (!ae) {
        const orbit = L.agentOrbit(a, i, keep.length);
        const mesh = new THREE.Mesh(
          new THREE.SphereGeometry(orbit.size, 16, 12),
          new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 1, roughness: 0.4 })
        );
        const glow = glowSprite(color, orbit.size * 9, a.running ? 0.8 : 0.25);
        const lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
        const link = new THREE.Line(
          lineGeo,
          new THREE.LineBasicMaterial({
            color: 0x7fe3ff,
            transparent: true,
            opacity: 0.3,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          })
        );
        const packet = glowSprite(0xbff4ff, 0.35, 0.9);
        scene3.add(mesh, glow, link, packet);
        ae = { mesh, glow, link, packet, orbit, data: a, pos: new THREE.Vector3(), label: null, scale: 0 };
        e.agents.set(a.id, ae);
      }
      ae.data = a;
      ae.mesh.material.color.setHex(color);
      ae.mesh.material.emissive.setHex(color);
      ae.glow.material.color.setHex(color);
      ae.glow.material.opacity = a.running ? 0.8 : 0.22;
      ae.link.visible = a.running;
      ae.packet.visible = a.running && !st.calm;
      const target = L.agentOrbit(a, i, keep.length);
      ae.orbit.radius = target.radius;
      ae.orbit.speed = target.speed;
    });
  }

  function disposeAgent(e, ae) {
    for (const o of [ae.mesh, ae.glow, ae.link, ae.packet]) {
      scene3.remove(o);
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    }
    if (ae.label) ae.label.remove();
  }

  function createJob(j) {
    const color = L.jobColor(j);
    const group = new THREE.Group();
    const core = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.42, 0),
      new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.9, flatShading: true, roughness: 0.3 })
    );
    core.userData.pick = 'job:' + j.short;
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.7, 0.015, 6, 64),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.5, depthWrite: false })
    );
    ring.rotation.x = Math.PI / 2.4;
    const glow = glowSprite(color, 2.4, 0.6);
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.04, 0.2, 10, 16, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0xffc24b,
        transparent: true,
        opacity: 0.3,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    beam.position.y = 5.3;
    group.add(core, ring, glow, beam);
    group.scale.setScalar(0.001);
    scene3.add(group);
    const e = {
      kind: 'job',
      id: j.short,
      group,
      core,
      ring,
      glow,
      beam,
      label: makeLabel('j'),
      target: new THREE.Vector3(),
      grow: 0,
      data: j,
      sig: '',
    };
    world.jobs.set(j.short, e);
    return e;
  }

  function updateJob(e, j, p) {
    e.data = j;
    e.target.set(p.x, p.y, p.z);
    const color = L.jobColor(j);
    e.core.material.color.setHex(color);
    e.core.material.emissive.setHex(color);
    e.core.material.emissiveIntensity = j.done ? 0.25 : 0.9;
    e.ring.material.color.setHex(color);
    e.glow.material.color.setHex(color);
    e.glow.material.opacity = j.done ? 0.18 : 0.6;
    e.beam.visible = j.blocked;
    const sig = [j.name, j.state, j.detail].join('|');
    if (sig !== e.sig) {
      e.sig = sig;
      e.label.innerHTML =
        `<b style="--c:${hex(color)}">${esc(j.name)}</b>` +
        `<i>${j.blocked ? `<span class="ask">● ${esc(tr('job.state.blocked'))}</span>` : esc(jobState(j.state))}</i>`;
      e.label.classList.toggle('waiting', !!j.blocked);
      e.label.classList.toggle('done', !!j.done);
    }
  }

  function retire(e) {
    e.dying = true;
    e.label.remove();
    world.dying.push(e);
  }

  function disposeGroup(g) {
    g.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
    scene3.remove(g);
  }

  function syncGroups(lay) {
    const names = new Set(lay.groups.map((g) => g.name));
    for (const [name, ge] of world.groups) {
      if (!names.has(name)) {
        disposeGroup(ge.mesh);
        ge.label.remove();
        world.groups.delete(name);
      }
    }
    for (const g of lay.groups) {
      let ge = world.groups.get(g.name);
      const sig = g.radius.toFixed(2) + ':' + g.isWorkspace;
      if (ge && ge.sig !== sig) {
        disposeGroup(ge.mesh);
        ge.label.remove();
        world.groups.delete(g.name);
        ge = null;
      }
      if (!ge) {
        const mesh = new THREE.Group();
        const col = g.isWorkspace ? 0xff8a5c : 0x4a6fa5;
        const disc = circle(Math.max(1.8, g.radius), 128, col, g.isWorkspace ? 0.5 : 0.28);
        const fill = new THREE.Mesh(
          new THREE.RingGeometry(0.01, Math.max(1.8, g.radius), 64),
          new THREE.MeshBasicMaterial({
            color: col,
            transparent: true,
            opacity: g.isWorkspace ? 0.05 : 0.025,
            side: THREE.DoubleSide,
            depthWrite: false,
          })
        );
        fill.rotation.x = -Math.PI / 2;
        mesh.add(disc, fill);
        mesh.position.set(g.x, -1.55, g.z);
        scene3.add(mesh);
        const label = makeLabel('g' + (g.isWorkspace ? ' ws' : ''));
        label.textContent = g.name + (g.isWorkspace ? ' · ' + tr('live.thisProject') : '');
        ge = { mesh, label, sig, anchor: new THREE.Vector3(g.x, -1.5, g.z + Math.max(1.8, g.radius)) };
        world.groups.set(g.name, ge);
      }
    }
  }

  // ---- particles ----------------------------------------------------------------
  const MAX_PARTICLES = 260;
  function burst(at, color, count, speed) {
    if (st.calm || !scene3) return;
    for (let i = 0; i < count; i++) {
      if (world.particles.length >= MAX_PARTICLES) break;
      const s = glowSprite(color, 0.28 + Math.random() * 0.25, 1);
      s.position.copy(at);
      const v = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.8 - 0.2, Math.random() - 0.5)
        .normalize()
        .multiplyScalar((speed || 3) * (0.5 + Math.random()));
      scene3.add(s);
      world.particles.push({ s, v, life: 0, max: 0.8 + Math.random() * 0.6 });
    }
  }

  // ---- applying a scene ---------------------------------------------------------
  function applyScene(next) {
    const prev = st.scene;
    st.scene = next;
    const lay = L.layout(next);
    st.layout = lay;
    if (st.webgl && scene3) {
      syncGroups(lay);
      const seen = new Set();
      for (const s of next.sessions) {
        seen.add(s.id);
        const e = world.sessions.get(s.id) || createSession(s);
        const p = lay.sessions[s.id] || { x: 0, y: 0, z: 0 };
        if (!e.placed) {
          e.group.position.set(p.x, p.y, p.z);
          e.placed = true;
        }
        updateSession(e, s, p);
      }
      for (const [id, e] of world.sessions) {
        if (!seen.has(id)) {
          for (const ae of e.agents.values()) disposeAgent(e, ae);
          e.agents.clear();
          world.sessions.delete(id);
          retire(e);
        }
      }
      const jseen = new Set();
      for (const j of next.jobs || []) {
        jseen.add(j.short);
        const e = world.jobs.get(j.short) || createJob(j);
        const p = lay.jobs[j.short] || { x: 0, y: 1.6, z: 0 };
        if (!e.placed) {
          e.group.position.set(p.x, p.y, p.z);
          e.placed = true;
        }
        updateJob(e, j, p);
      }
      for (const [id, e] of world.jobs) {
        if (!jseen.has(id)) {
          world.jobs.delete(id);
          retire(e);
        }
      }
    }
    // A focus that no longer exists falls back to the overview.
    if (st.focus && !entityData(st.focus)) st.focus = null;
    const events = L.diffEvents(prev, next);
    for (const ev of events) onEvent(ev);
    if (!prev) frameAll(true);
    renderHud();
  }

  function entityData(key) {
    if (!key || !st.scene) return null;
    const [kind, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
    if (kind === 'session') return st.scene.sessions.find((s) => s.id === id) || null;
    if (kind === 'job') return (st.scene.jobs || []).find((j) => j.short === id) || null;
    return null;
  }
  function entityOf(key) {
    if (!key) return null;
    const i = key.indexOf(':');
    const kind = key.slice(0, i);
    const id = key.slice(i + 1);
    return kind === 'session' ? world.sessions.get(id) : kind === 'job' ? world.jobs.get(id) : null;
  }

  function onEvent(ev) {
    const e = ev.sid ? world.sessions.get(ev.sid) : ev.job ? world.jobs.get(ev.job) : null;
    const at = e ? e.group.position.clone() : null;
    let text = '';
    let tone = 'info';
    switch (ev.kind) {
      case 'start':
        text = tr('mc.ev.start', ev.name);
        tone = 'ok';
        if (at) burst(at, 0xffffff, 26, 5);
        break;
      case 'end':
        text = tr('mc.ev.end', ev.name);
        tone = 'mute';
        break;
      case 'waiting':
        text = tr('mc.ev.waiting', ev.name);
        tone = 'warn';
        if (at) burst(at, 0xffc24b, 34, 6);
        break;
      case 'activity':
        text = `${ev.name} · ${verb(ev.verb)} ${ev.text || ''}`;
        if (at) burst(at, L.statusColor('busy'), 7, 2.2);
        break;
      case 'idle':
        text = tr('mc.ev.idle', ev.name);
        tone = 'ok';
        break;
      case 'agent':
        text = tr('mc.ev.agent', ev.name, ev.text);
        tone = 'agent';
        if (at) burst(at, 0x7fe3ff, 14, 3.5);
        break;
      case 'agentDone':
        text = tr('mc.ev.agentDone', ev.text, ev.name);
        tone = 'mute';
        break;
      case 'jobBlocked':
        text = tr('mc.ev.jobBlocked', ev.name);
        tone = 'warn';
        if (at) burst(at, 0xffc24b, 30, 5);
        break;
      case 'jobDone':
        text = tr('mc.ev.jobDone', ev.name);
        tone = 'ok';
        break;
      default:
        return;
    }
    st.feed.unshift({
      at: Date.now(),
      text,
      tone,
      chatter: ev.kind === 'activity',
      key: ev.sid ? 'session:' + ev.sid : ev.job ? 'job:' + ev.job : '',
    });
    // Tool activity changes every tick on a busy machine; left alone it would
    // push "waiting for you" and "agent returned" off the feed within seconds.
    // Keep the three latest of it and let everything else age out by itself.
    let chatter = 0;
    st.feed = st.feed.filter((f) => !f.chatter || ++chatter <= 3).slice(0, 8);
  }

  // ---- camera --------------------------------------------------------------------
  const fly = { active: false, target: null, cam: null };
  function flyTo(target, distance) {
    if (!camera) return;
    const dir = camera.position.clone().sub(controls.target).normalize();
    if (dir.y < 0.35) dir.y = 0.35;
    dir.normalize();
    fly.target = target.clone();
    fly.cam = target.clone().add(dir.multiplyScalar(distance));
    fly.active = true;
  }
  function frameAll(instant) {
    if (!camera) return;
    const ext = (st.layout && st.layout.extent) || 6;
    const d = Math.max(13, ext * 2.1);
    const t = new THREE.Vector3(0, 0, 0);
    if (instant) {
      controls.target.copy(t);
      camera.position.set(0, d * 0.62, d * 0.92);
      fly.active = false;
    } else {
      fly.target = t;
      fly.cam = new THREE.Vector3(0, d * 0.62, d * 0.92);
      fly.active = true;
    }
  }
  function focus(key, opts) {
    st.focus = key;
    save();
    const e = entityOf(key);
    if (e && !(opts && opts.noFly)) flyTo(e.target, e.kind === 'job' ? 9 : 12);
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

  // ---- picking ------------------------------------------------------------------
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let downAt = null;
  function pickAt(x, y) {
    if (!camera) return null;
    ndc.set((x / window.innerWidth) * 2 - 1, -(y / window.innerHeight) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const targets = [];
    for (const e of world.sessions.values()) targets.push(e.core);
    for (const e of world.jobs.values()) targets.push(e.core);
    const hit = ray.intersectObjects(targets, false)[0];
    if (hit) return hit.object.userData.pick;
    // Small targets are hard to hit; the label is a target too.
    return null;
  }
  canvas.addEventListener('pointerdown', (ev) => {
    downAt = { x: ev.clientX, y: ev.clientY };
  });
  canvas.addEventListener('pointerup', (ev) => {
    if (!downAt) return;
    const moved = Math.hypot(ev.clientX - downAt.x, ev.clientY - downAt.y);
    downAt = null;
    if (moved > 5) return;
    const k = pickAt(ev.clientX, ev.clientY);
    focus(k || null, k ? undefined : { noFly: !st.focus });
  });
  canvas.addEventListener('dblclick', (ev) => {
    const k = pickAt(ev.clientX, ev.clientY);
    if (k) primary(k);
  });
  let hoverPending = null;
  canvas.addEventListener('pointermove', (ev) => {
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

  // ---- actions ------------------------------------------------------------------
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
  function send(act, params) {
    vscode.postMessage({ type: 'act', act, params });
  }
  function primary(key) {
    const d = entityData(key);
    if (!d) return;
    if (key.startsWith('job:')) send('jobAction', { verb: 'attach', short: d.short });
    else send('resumeSession', sessionParams(d));
  }

  hud.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-do]');
    if (!b) return;
    const what = b.getAttribute('data-do');
    const key = b.getAttribute('data-key') || st.focus;
    const d = entityData(key);
    switch (what) {
      case 'focus':
        return focus(key);
      case 'overview':
        return focus(null);
      case 'waiting':
        return nextWaiting();
      case 'rotate':
        st.autoRotate = !st.autoRotate;
        save();
        return renderHud();
      case 'sidebar':
        return vscode.postMessage({ type: 'openSidebar' });
      case 'refresh':
        return vscode.postMessage({ type: 'refresh' });
      case 'close':
        return focus(null);
    }
    if (!d) return;
    if (key.startsWith('session:')) {
      const p = sessionParams(d);
      if (what === 'resume') send('resumeSession', p);
      else if (what === 'files') send('sessionFiles', p);
      else if (what === 'transcript') send('openTranscript', p);
      else if (what === 'menu') send('sessionMenu', p);
    } else {
      if (what === 'attach' || what === 'logs') send('jobAction', { verb: what, short: d.short });
      else if (what === 'menu') send('jobMenu', { short: d.short });
    }
  });

  window.addEventListener('keydown', (ev) => {
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    const k = ev.key;
    if (k === 'ArrowRight' || k === 'ArrowDown' || (k === 'Tab' && !ev.shiftKey)) {
      step(1);
      ev.preventDefault();
    } else if (k === 'ArrowLeft' || k === 'ArrowUp' || (k === 'Tab' && ev.shiftKey)) {
      step(-1);
      ev.preventDefault();
    } else if (k === 'Enter' && st.focus && !(ev.target && ev.target.closest && ev.target.closest('button'))) {
      primary(st.focus);
    } else if (k === 'Escape') {
      focus(null);
    } else if (k === 'w' || k === 'W') {
      nextWaiting();
    } else if (k === ' ' && !(ev.target && ev.target.closest && ev.target.closest('button'))) {
      st.autoRotate = !st.autoRotate;
      save();
      renderHud();
      ev.preventDefault();
    } else if (k === 'f' || k === 'F') {
      frameAll(false);
    } else if (k === 'r' || k === 'R') {
      vscode.postMessage({ type: 'refresh' });
    }
  });

  // ---- HUD ------------------------------------------------------------------------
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

  function gaugeSvg(pct, color) {
    const r = 17;
    const c = 2 * Math.PI * r;
    const off = c * (1 - Math.max(0, Math.min(100, pct)) / 100);
    return (
      `<svg viewBox="0 0 44 44" class="ring"><circle cx="22" cy="22" r="${r}" class="trk"/>` +
      `<circle cx="22" cy="22" r="${r}" class="val" style="stroke:${color};stroke-dasharray:${c.toFixed(1)};stroke-dashoffset:${off.toFixed(1)}"/></svg>`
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
    return (
      `<div class="gauge">${gaugeSvg(g.pct, color)}<div class="gv"><b>${g.pct}%</b>` +
      `<span>${esc(label)}</span>${sub ? `<em>${esc(sub)}</em>` : ''}</div></div>`
    );
  }

  function badge(text, cls) {
    return text ? `<span class="bdg ${cls || ''}">${esc(text)}</span>` : '';
  }
  function meter(pct, color, label) {
    return (
      `<div class="meter"><div class="mt"><span>${esc(label)}</span><b>${pct}%</b></div>` +
      `<div class="bar"><i style="width:${Math.max(0, Math.min(100, pct))}%;background:${color}"></i></div></div>`
    );
  }

  function sessionDetail(s) {
    const color = hex(L.statusColor(s.status));
    let h = `<div class="dh"><span class="led" style="--c:${color}"></span><div class="dt">`;
    h += `<b>${esc(s.title || tr('live.untitled'))}</b>`;
    h += `<span>${esc(s.project)}${s.branch ? ' · ' + esc(s.branch) : ''}${s.worktree ? ' · ⑂ ' + esc(s.worktree) : ''}</span>`;
    h += `</div><button class="x" data-do="close" title="Esc" aria-label="${esc(tr('mc.close'))}">✕</button></div>`;
    h += `<div class="bdgs">`;
    h += badge(tr('status.' + s.status), 'st');
    h += badge(s.model, 'model') + badge(s.effort, 'effort');
    if (s.mode && s.mode !== 'normal') h += badge(s.mode, 'mode');
    if (s.permissionMode && s.permissionMode !== s.mode) h += badge(s.permissionMode, 'perm');
    if (s.remote) h += badge(tr('live.remote'), 'remote');
    if (s.tmux) h += badge('tmux', 'tmux');
    if (s.job) h += badge('bg', 'bg');
    h += `</div>`;
    if (s.waiting) {
      h += `<div class="askbox"><b>${esc(tr('live.waitingYou'))}</b>${s.question ? `<p>${esc(s.question)}</p>` : ''}</div>`;
    }
    if (s.window) {
      h += meter(s.pct, hex(L.ctxColor(s.pct)), tr('mc.context', kfmt(s.tokens), kfmt(s.window)));
    }
    if (s.tasks) {
      const tp = Math.round((s.tasks.done / s.tasks.total) * 100);
      h += meter(tp, '#e8ecff', tr('mc.tasks', s.tasks.done, s.tasks.total));
      if (s.tasks.doing) h += `<div class="doing">▸ ${esc(s.tasks.doing)}</div>`;
    }
    if (s.activity) {
      h += `<div class="act"><span class="v">${esc(verb(s.activity.verb))}</span> ${esc(s.activity.target)}</div>`;
    }
    if (s.lastPrompt) h += `<blockquote>${esc(s.lastPrompt)}</blockquote>`;
    const running = s.agents.filter((a) => a.running);
    const done = s.agents.length - running.length;
    if (s.agents.length) {
      h += `<div class="sub">${esc(tr('mc.agents', running.length, done))}</div><ul class="agents">`;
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
    h += `<div class="acts">`;
    h += `<button class="pri" data-do="resume">▶ ${esc(resumeLabel)}</button>`;
    h += `<button data-do="files">${esc(tr('act.files'))}</button>`;
    h += `<button data-do="transcript">${esc(tr('act.transcript'))}</button>`;
    h += `<button data-do="menu" aria-label="${esc(tr('mc.more'))}" title="${esc(tr('mc.more'))}">⋯</button>`;
    h += `</div>`;
    h += `<div class="meta">${esc(tr('mc.started', ago(s.startedAt)))} · ${esc(tr('mc.moved', ago(s.lastActivityAt)))}</div>`;
    return h;
  }

  function jobDetail(j) {
    const color = hex(L.jobColor(j));
    let h = `<div class="dh"><span class="led" style="--c:${color}"></span><div class="dt">`;
    h += `<b>${esc(j.name)}</b><span>${esc(j.project)} · ${esc(tr('mc.background'))}</span></div>`;
    h += `<button class="x" data-do="close" aria-label="${esc(tr('mc.close'))}">✕</button></div>`;
    h += `<div class="bdgs">${badge(jobState(j.state), 'st')}${badge('bg', 'bg')}`;
    if (j.tokens) h += badge(kfmt(j.tokens) + ' tok', 'model');
    h += `</div>`;
    if (j.blocked) {
      h += `<div class="askbox"><b>${esc(tr('live.waitingYou'))}</b><p>${esc(j.needs || j.detail)}</p>`;
      if (j.suggestedReply) h += `<div class="reply"><span>${esc(tr('mc.suggested'))}</span>${esc(j.suggestedReply)}</div>`;
      h += `</div>`;
    } else if (j.detail) {
      h += `<div class="act">${esc(j.detail)}</div>`;
    }
    h += `<div class="acts"><button class="pri" data-do="attach">▶ ${esc(tr('act.attach'))}</button>`;
    h += `<button data-do="logs">${esc(tr('act.jobLogs'))}</button>`;
    h += `<button data-do="menu" aria-label="${esc(tr('mc.more'))}" title="${esc(tr('mc.more'))}">⋯</button></div>`;
    h += `<div class="meta">${esc(tr('mc.moved', ago(j.updatedAt)))}</div>`;
    return h;
  }

  let lastHud = '';
  function renderHud() {
    const sc = st.scene;
    const tot = (sc && sc.totals) || { sessions: 0, waiting: 0, busy: 0, agents: 0, blocked: 0, tokens: 0 };
    const need = tot.waiting + (tot.blocked || 0);
    let h = '';
    h += `<div class="tl"><div class="brand"><span class="logo"></span><div><b>${esc(tr('mc.title'))}</b>`;
    h += `<span>Claude Control</span></div></div>`;
    h += `<div class="stats">`;
    h += `<div class="stat"><b>${tot.sessions}</b><span>${esc(tr('mc.sessions'))}</span></div>`;
    h += `<div class="stat busy"><b>${tot.busy}</b><span>${esc(tr('mc.busy'))}</span></div>`;
    h += `<div class="stat agent"><b>${tot.agents}</b><span>${esc(tr('mc.agentsShort'))}</span></div>`;
    h += `<div class="stat ${need ? 'warn' : ''}"><b>${need}</b><span>${esc(tr('mc.needYou'))}</span></div>`;
    if (sc && sc.jobs && sc.jobs.length) {
      h += `<div class="stat bg"><b>${sc.jobs.length}</b><span>${esc(tr('mc.bgShort'))}</span></div>`;
    }
    h += `</div></div>`;

    h += `<div class="tr">${gauge(tr('usage.session'), sc && sc.usage && sc.usage.five)}${gauge(tr('usage.week'), sc && sc.usage && sc.usage.week)}</div>`;

    h += `<div class="tools">`;
    h += `<button data-do="overview" class="${st.focus ? '' : 'on'}" title="Esc / F">${esc(tr('mc.overview'))}</button>`;
    h += `<button data-do="waiting" class="${need ? 'warn' : ''}" title="W">${esc(tr('mc.nextWaiting'))}${need ? ` <b>${need}</b>` : ''}</button>`;
    h += `<button data-do="rotate" class="${st.autoRotate && !st.calm ? 'on' : ''}" title="Space">${esc(tr('mc.rotate'))}</button>`;
    h += `<button data-do="sidebar">${esc(tr('mc.sidebar'))}</button>`;
    h += `</div>`;

    if (st.feed.length) {
      h += `<div class="feed">`;
      for (const f of st.feed) {
        h += `<div class="ev ${f.tone}" ${f.key ? attrs({ do: 'focus', key: f.key }) : ''}><i></i><span>${esc(f.text)}</span><em>${esc(ago(f.at))}</em></div>`;
      }
      h += `</div>`;
    }

    const d = entityData(st.focus);
    if (d) {
      h += `<aside class="detail">${st.focus.startsWith('job:') ? jobDetail(d) : sessionDetail(d)}</aside>`;
    }

    if (sc && !sc.sessions.length && !(sc.jobs || []).length) {
      h += `<div class="emptyst"><div class="pulse"></div><b>${esc(tr('mc.empty'))}</b><span>${esc(tr('mc.emptyHint'))}</span>`;
      if (tot.hidden) h += `<span>${esc(tr('mc.hidden', tot.hidden))}</span>`;
      h += `</div>`;
    }
    if (!st.webgl) h += `<div class="emptyst"><b>${esc(tr('mc.noWebgl'))}</b><span>${esc(tr('mc.noWebglHint'))}</span></div>`;
    if (!sc) h += `<div class="emptyst"><div class="pulse"></div><b>${esc(tr('boot.loading'))}</b></div>`;

    h += `<div class="keys"><kbd>←</kbd><kbd>→</kbd> ${esc(tr('mc.k.select'))} · <kbd>↵</kbd> ${esc(tr('mc.k.resume'))} · <kbd>W</kbd> ${esc(tr('mc.k.waiting'))} · <kbd>Esc</kbd> ${esc(tr('mc.k.overview'))} · <kbd>␣</kbd> ${esc(tr('mc.k.rotate'))}</div>`;
    if (flashMsg) h += `<div class="flash">${esc(flashMsg)}</div>`;

    // Rewriting the HUD every tick would eat a click that lands mid-rewrite and
    // drop keyboard focus from its buttons; only touch it when it changed.
    if (h === lastHud) return;
    const active = document.activeElement;
    const activeDo = active && active.getAttribute && active.getAttribute('data-do');
    lastHud = h;
    hud.innerHTML = h;
    if (activeDo) {
      const back = hud.querySelector(`[data-do="${CSS.escape(activeDo)}"]`);
      if (back) back.focus({ preventScroll: true });
    }
  }
  // Relative times in the feed and detail age even when no scene arrives.
  setInterval(renderHud, 5000);

  // ---- frame loop -----------------------------------------------------------------
  const tmp = new THREE.Vector3();
  const proj = new THREE.Vector3();
  function placeLabel(el, pos, yOff, key) {
    proj.copy(pos);
    proj.y += yOff;
    proj.project(camera);
    if (proj.z > 1 || proj.x < -1.2 || proj.x > 1.2 || proj.y < -1.2 || proj.y > 1.2) {
      el.style.display = 'none';
      return;
    }
    el.style.display = '';
    const x = ((proj.x + 1) / 2) * window.innerWidth;
    const y = ((1 - proj.y) / 2) * window.innerHeight;
    el.style.transform = `translate(-50%, -100%) translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    const dist = camera.position.distanceTo(pos);
    el.style.opacity = String(Math.max(0.25, Math.min(1, 1.5 - dist / 55)));
    if (key) {
      el.setAttribute('data-key', key);
      el.classList.toggle('focus', st.focus === key);
      el.classList.toggle('hover', st.hover === key);
    }
  }

  function frame() {
    requestAnimationFrame(frame);
    if (document.hidden || !renderer) return;
    if (clock.update) clock.update();
    const dt = Math.min(0.05, clock.getDelta());
    const t = elapsed();
    const calm = st.calm;

    if (hoverPending) {
      const k = pickAt(hoverPending.x, hoverPending.y);
      hoverPending = null;
      if (k !== st.hover) {
        st.hover = k;
        canvas.style.cursor = k ? 'pointer' : '';
      }
    }

    controls.autoRotate = st.autoRotate && !calm && !st.focus && !fly.active;
    if (fly.active) {
      controls.target.lerp(fly.target, 0.075);
      camera.position.lerp(fly.cam, 0.075);
      if (camera.position.distanceTo(fly.cam) < 0.05 && controls.target.distanceTo(fly.target) < 0.05) fly.active = false;
    }
    controls.update();
    updateOffset(dt);

    if (sweep && !calm) sweep.rotation.z -= dt * 0.6;
    if (starField && !calm) starField.rotation.y += dt * 0.004;

    for (const e of world.sessions.values()) {
      const s = e.data;
      e.grow = Math.min(1, e.grow + dt * 1.6);
      const ease = 1 - Math.pow(1 - e.grow, 3);
      const key = 'session:' + e.id;
      const lift = st.focus === key ? 1.15 : st.hover === key ? 1.1 : 1;
      const breathe = s.status === 'busy' && !calm ? 1 + 0.05 * Math.sin(t * 4 + e.id.length) : 1;
      e.group.scale.setScalar(Math.max(0.001, ease * lift * breathe));
      e.group.position.lerp(e.target, 0.05);
      const spin = s.status === 'busy' ? 1.1 : s.waiting ? 0.6 : 0.18;
      if (!calm) {
        e.core.rotation.y += dt * spin;
        e.core.rotation.x += dt * spin * 0.4;
        e.shell.rotation.y -= dt * spin * 0.5;
        e.shell.rotation.z += dt * 0.1;
      }
      if (s.waiting) {
        const ph = (t * 0.7) % 1;
        e.shock.scale.setScalar(1 + ph * 4.5);
        e.shock.material.opacity = calm ? 0.25 : 0.55 * (1 - ph);
        e.glow.material.opacity = calm ? 0.8 : 0.55 + 0.35 * Math.sin(t * 5);
        e.beam.material.opacity = 0.22 + (calm ? 0 : 0.12 * Math.sin(t * 3));
      } else {
        e.shock.material.opacity = 0;
      }
      for (const ae of e.agents.values()) {
        const o = ae.orbit;
        const a = ae.data;
        const centre = e.group.position;
        const ang = o.phase + t * (calm ? o.speed * 0.25 : o.speed);
        ae.scale = Math.min(1, ae.scale + dt * 2);
        const r = o.radius * ease;
        ae.pos.set(
          centre.x + Math.cos(ang) * r,
          centre.y + Math.sin(ang) * r * o.tilt + (a.depth > 0 ? 0.35 : 0),
          centre.z + Math.sin(ang) * r
        );
        ae.mesh.position.copy(ae.pos);
        ae.mesh.scale.setScalar(ae.scale);
        ae.glow.position.copy(ae.pos);
        if (ae.link.visible) {
          const arr = ae.link.geometry.attributes.position.array;
          arr[0] = centre.x;
          arr[1] = centre.y;
          arr[2] = centre.z;
          arr[3] = ae.pos.x;
          arr[4] = ae.pos.y;
          arr[5] = ae.pos.z;
          ae.link.geometry.attributes.position.needsUpdate = true;
          ae.link.geometry.computeBoundingSphere();
        }
        if (ae.packet.visible) {
          const k = (t * 0.9 + o.phase) % 1;
          ae.packet.position.copy(centre).lerp(ae.pos, k);
          ae.packet.material.opacity = Math.sin(k * Math.PI);
        }
      }
      placeLabel(e.label, e.group.position, 1.55 * ease, key);
    }

    for (const e of world.jobs.values()) {
      const j = e.data;
      e.grow = Math.min(1, e.grow + dt * 1.4);
      const ease = 1 - Math.pow(1 - e.grow, 3);
      const key = 'job:' + e.id;
      const lift = st.focus === key ? 1.2 : st.hover === key ? 1.12 : 1;
      e.group.scale.setScalar(Math.max(0.001, ease * lift));
      e.group.position.lerp(e.target, 0.05);
      if (!calm) {
        e.core.rotation.y += dt * (j.done ? 0.15 : 0.9);
        e.ring.rotation.z += dt * (j.done ? 0.05 : 0.6);
        e.group.position.y = e.target.y + Math.sin(t * 0.8 + e.id.length) * 0.15;
      }
      if (j.blocked && !calm) e.glow.material.opacity = 0.45 + 0.35 * Math.sin(t * 5);
      placeLabel(e.label, e.group.position, 1.1 * ease, key);
    }

    for (const ge of world.groups.values()) placeLabel(ge.label, ge.anchor, 0, null);

    for (let i = world.dying.length - 1; i >= 0; i--) {
      const e = world.dying[i];
      e.grow -= dt * 2.2;
      if (e.grow <= 0) {
        disposeGroup(e.group);
        world.dying.splice(i, 1);
      } else {
        e.group.scale.setScalar(Math.max(0.001, e.grow));
        e.group.rotation.y += dt * 6;
      }
    }

    for (let i = world.particles.length - 1; i >= 0; i--) {
      const p = world.particles[i];
      p.life += dt;
      if (p.life >= p.max) {
        scene3.remove(p.s);
        p.s.material.dispose();
        world.particles.splice(i, 1);
        continue;
      }
      p.v.multiplyScalar(1 - dt * 1.8);
      p.s.position.add(tmp.copy(p.v).multiplyScalar(dt));
      p.s.material.opacity = 1 - p.life / p.max;
    }

    if (composer) composer.render(dt);
    else renderer.render(scene3, camera);
  }

  // ---- boot ---------------------------------------------------------------------
  window.addEventListener('message', (ev) => {
    const m = ev.data || {};
    if (m.type === 'init') {
      T = m.i18n || {};
      st.calm = !!m.reducedMotion || osReduced;
      const q = m.quality === 'low' ? 'low' : 'high';
      if (q !== st.quality) {
        st.quality = q;
        if (renderer) {
          setupComposer();
          resize();
        }
      }
      renderHud();
    } else if (m.type === 'scene' && m.scene) {
      applyScene(m.scene);
    }
  });

  if (!THREE || !L || !initRenderer()) {
    st.webgl = false;
  } else {
    requestAnimationFrame(frame);
  }
  renderHud();
  vscode.postMessage({ type: 'ready' });
})();
