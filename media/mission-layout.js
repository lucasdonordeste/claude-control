/* Claude Control — Agent Office: the pure half.
   Where every desk sits, who sits at it (name, looks, pose), what colour a
   state is, and which events a new scene represents compared with the last. No DOM, no three.js — so it loads as a
   classic script in the webview (window.CCMission) and as a CommonJS module
   under `node --test`. */
(function (root) {
  // Stable [0, 1) from a string: an id must get the same desk, name and looks
  // every tick — or the office reshuffles on every poll.
  function hash(s) {
    let h = 2166136261;
    s = String(s || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return ((h >>> 0) % 100000) / 100000;
  }

  const STATUS_COLOR = {
    busy: 0xff8a5c, // clay, lit
    waiting: 0xffc24b, // amber — needs you
    idle: 0x6f86a8, // cool slate
    shell: 0x4fd6b8, // teal
  };
  const statusColor = (status) =>
    Object.prototype.hasOwnProperty.call(STATUS_COLOR, status) ? STATUS_COLOR[status] : STATUS_COLOR.idle;

  // Context gauge: green while there is room, amber as it fills, red near the
  // ceiling — the same thresholds as the sidebar meters.
  function ctxColor(pct) {
    if (pct >= 85) return 0xff5d5d;
    if (pct >= 60) return 0xffb547;
    return 0x4ee08f;
  }

  const JOB_COLOR = { blocked: 0xffc24b, working: 0x9d7bff, done: 0x5b6475 };
  const jobColor = (j) => (j.blocked ? JOB_COLOR.blocked : j.done ? JOB_COLOR.done : JOB_COLOR.working);

  // ---- the office ------------------------------------------------------------
  // Every session gets a workstation; desks come in facing pairs (monitors back
  // to back, people on the outside), like a real open-plan floor. The lounge —
  // sofa, rug, bookshelf — takes the strip along the left wall, the windows run
  // along the back wall. Sizes are in metres-ish scene units.
  const DESK_DX = 3.5; // centre to centre along a row: desk + a helper's table on each side
  const PAIR_DZ = 4.8; // centre to centre between facing pairs: two chairs and an aisle
  const LOUNGE_W = 4.2;

  function stationKey(kind, id) {
    return kind + ':' + id;
  }

  // Workspace sessions first, then by project, then by id — stable across polls,
  // and a project's people sit together.
  // `order` is the arrangement made by hand (a list of station keys): anyone in
  // it keeps that place, newcomers follow in the default order.
  function stationOrder(scene, order) {
    const sessions = ((scene && scene.sessions) || []).slice().sort(
      (a, b) =>
        (b.isWorkspace ? 1 : 0) - (a.isWorkspace ? 1 : 0) ||
        String(a.group || a.project || '').localeCompare(String(b.group || b.project || '')) ||
        String(a.id).localeCompare(String(b.id))
    );
    const jobs = ((scene && scene.jobs) || []).slice().sort((a, b) => String(a.short).localeCompare(String(b.short)));
    const all = sessions
      .map((s) => ({ key: stationKey('session', s.id), kind: 'session', data: s }))
      .concat(jobs.map((j) => ({ key: stationKey('job', j.short), kind: 'job', data: j })));
    if (!Array.isArray(order) || !order.length) return all;
    const at = new Map(order.map((k, i) => [k, i]));
    const rank = (o) => (at.has(o.key) ? at.get(o.key) : Infinity);
    // Infinity - Infinity is NaN, so compare instead of subtracting.
    return all.sort((a, b) => (rank(a) === rank(b) ? 0 : rank(a) < rank(b) ? -1 : 1));
  }

  function swapOrder(keys, a, b) {
    const out = keys.slice();
    const i = out.indexOf(a);
    const j = out.indexOf(b);
    if (i < 0 || j < 0) return out;
    out[i] = b;
    out[j] = a;
    return out;
  }

  function officeLayout(scene, arranged) {
    const order = stationOrder(scene, arranged);
    const n = order.length;
    // The room fits the team, and grows with it.
    const cols = Math.max(1, Math.min(5, Math.ceil(Math.sqrt(Math.max(1, n) * 1.3))));
    const rows = Math.max(1, Math.ceil(n / cols));
    const pairs = Math.ceil(rows / 2);
    const W = Math.max(11, LOUNGE_W + cols * DESK_DX + 1.2);
    const D = Math.max(8.6, 2.4 + pairs * PAIR_DZ + 1.2);
    const x0 = -W / 2 + LOUNGE_W + DESK_DX / 2;
    // The desk block is centred front-to-back, nudged toward the windows.
    const z0 = -((pairs - 1) * PAIR_DZ) / 2 - 0.5;
    const place = (i) => {
      const row = Math.floor(i / cols);
      const col = i % cols;
      const pair = Math.floor(row / 2);
      const zc = z0 + pair * PAIR_DZ;
      // Row A sits in front with its back to the default camera; row B behind,
      // facing it. rotY rotates the station's local frame, in which the person
      // sits at +z looking toward the monitor at -z.
      const front = row % 2 === 0;
      return {
        x: x0 + col * DESK_DX,
        z: front ? zc + 0.55 : zc - 0.55,
        rotY: front ? 0 : Math.PI,
      };
    };
    const stations = order.map((o, i) => ({ key: o.key, kind: o.kind, data: o.data, ...place(i) }));
    return {
      W,
      D,
      cols,
      rows,
      stations,
      lounge: { x: -W / 2 + LOUNGE_W / 2, z: D / 4 },
      extent: Math.hypot(W, D) / 2,
    };
  }

  // Everything beside Claude's office, on the same floor and just as deep: the
  // game room, then one office for each other squad. Claude's own room stays
  // where it always was, centred on the origin.
  const GAMES_W = 5.6;
  const MIN_WING = 5;
  function campus(scene, main, games) {
    let x = main.W / 2;
    const out = { games: null, wings: [], stations: [] };
    if (games) {
      out.games = { x: x + GAMES_W / 2, W: GAMES_W };
      x += GAMES_W;
    }
    const pairs = Math.max(1, Math.floor((main.D - 3.6) / PAIR_DZ));
    const z0 = -((pairs - 1) * PAIR_DZ) / 2 - 0.5;
    for (const q of (scene && scene.guests) || []) {
      const people = (q.sessions || []).slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
      if (!people.length) continue;
      const cols = Math.ceil(people.length / (pairs * 2));
      const W = Math.max(MIN_WING, cols * DESK_DX + 1);
      const cx = x + W / 2;
      people.forEach((d, i) => {
        const row = Math.floor(i / cols);
        const front = row % 2 === 0;
        const zc = z0 + Math.floor(row / 2) * PAIR_DZ;
        out.stations.push({
          key: stationKey('guest', d.id), kind: 'guest', data: d, squad: q.id,
          x: cx + ((i % cols) - (cols - 1) / 2) * DESK_DX,
          z: front ? zc + 0.55 : zc - 0.55,
          rotY: front ? 0 : Math.PI,
        });
      });
      out.wings.push({ id: q.id, name: q.name, x: cx, W });
      x += W;
    }
    out.W = x + main.W / 2;
    out.cx = (x - main.W / 2) / 2;
    out.right = x;
    return out;
  }

  // Where a session's running subagents sit, in the station's local frame: each at
  // a small table of their own, either side of the desk. Past two, the rest are a
  // count on the label — a crowd around one desk reads as noise.
  const HELPER_SEATS = [
    { x: 1.32, z: 0.5, rotY: 0 },
    { x: -1.32, z: 0.5, rotY: 0 },
  ];
  function helperSeats(agents) {
    const running = (agents || []).filter((a) => a.running).slice(0, HELPER_SEATS.length);
    return running.map((a, i) => ({ agent: a, seat: HELPER_SEATS[i] }));
  }

  // People's names: stable per id, unique within the office. A session title is
  // a sentence; a name is what you can shout across the room.
  const NAMES = [
    'Joe', 'Vera', 'Téo', 'Mia', 'Otto', 'Luna', 'Beto', 'Nina', 'Caio', 'Lara', 'Davi', 'Iris',
    'Ravi', 'Bia', 'Gael', 'Zoe', 'Enzo', 'Lia', 'Rui', 'Duda', 'Ivo', 'Ana', 'Leo', 'Maya',
    'Tito', 'Cléo', 'Noah', 'Sol', 'Hugo', 'Alba', 'Vini', 'Kira',
  ];
  // `given`: names chosen by hand or with --name; nobody else gets one of those.
  function assignNames(keys, given) {
    const mine = given || {};
    const used = new Set(keys.map((k) => mine[k]).filter(Boolean));
    const out = Object.create(null);
    for (const k of keys.slice().sort()) {
      if (mine[k]) {
        out[k] = mine[k];
        continue;
      }
      let i = Math.floor(hash(k) * NAMES.length);
      let name = NAMES[i];
      let tries = 0;
      while (used.has(name) && tries < NAMES.length) {
        i = (i + 1) % NAMES.length;
        name = NAMES[i];
        tries++;
      }
      if (used.has(name)) name = NAMES[i] + ' ' + (tries + 1);
      used.add(name);
      out[k] = name;
    }
    return out;
  }

  // Which of the ten characters plays each person. The name picks the half of the
  // cast, the id the character, and nobody is doubled until everyone is in.
  const CAST = { f: [0, 1, 2, 3, 4], m: [5, 6, 7, 8, 9] };
  const NAMES_F = new Set([
    'Vera', 'Mia', 'Luna', 'Nina', 'Lara', 'Iris', 'Bia', 'Zoe', 'Lia', 'Duda', 'Ana', 'Maya', 'Cléo', 'Sol', 'Alba', 'Kira',
  ]);
  function castFor(names, prev) {
    const out = Object.create(null);
    const count = new Array(10).fill(0);
    const keys = Object.keys(names).sort();
    for (const k of keys) {
      // Whoever is already in the room keeps their body.
      if (prev && prev[k] != null) count[(out[k] = prev[k])]++;
    }
    for (const k of keys) {
      if (out[k] != null) continue;
      const pool = NAMES_F.has(names[k]) ? CAST.f : NAMES.includes(names[k]) ? CAST.m : hash(k) < 0.5 ? CAST.f : CAST.m;
      const start = Math.floor(hash(k + ':cast') * pool.length);
      let best = pool[start];
      for (let i = 0; i < pool.length; i++) {
        const c = pool[(start + i) % pool.length];
        if (count[c] < count[best]) best = c;
      }
      out[k] = best;
      count[best]++;
    }
    return out;
  }

  // Walking: A* over a coarse floor grid around the furniture, then the corners
  // the walker does not need are pulled out. `blocks` are { x, z, w, d } rects.
  const CELL = 0.3;
  const BODY = 0.24;
  function findPath(W, D, blocks, from, to) {
    const nx = Math.max(2, Math.floor((W - 0.5) / CELL));
    const nz = Math.max(2, Math.floor((D - 0.5) / CELL));
    const px = (i) => (i - (nx - 1) / 2) * CELL;
    const pz = (j) => (j - (nz - 1) / 2) * CELL;
    const hit = (x, z) =>
      blocks.some((b) => Math.abs(x - b.x) < b.w / 2 + BODY && Math.abs(z - b.z) < b.d / 2 + BODY);
    const free = new Uint8Array(nx * nz);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) free[j * nx + i] = hit(px(i), pz(j)) ? 0 : 1;
    const nearest = (p) => {
      let best = -1;
      let bd = Infinity;
      for (let k = 0; k < free.length; k++) {
        if (!free[k]) continue;
        const d = Math.hypot(px(k % nx) - p.x, pz(Math.floor(k / nx)) - p.z);
        if (d < bd) {
          bd = d;
          best = k;
        }
      }
      return best;
    };
    const a = nearest(from);
    const b = nearest(to);
    if (a < 0 || b < 0) return [];
    const g = new Float32Array(free.length).fill(Infinity);
    const came = new Int32Array(free.length).fill(-1);
    const h = (k) => Math.hypot((k % nx) - (b % nx), Math.floor(k / nx) - Math.floor(b / nx));
    const open = [a];
    const closed = new Uint8Array(free.length);
    g[a] = 0;
    while (open.length) {
      let oi = 0;
      for (let i = 1; i < open.length; i++) if (g[open[i]] + h(open[i]) < g[open[oi]] + h(open[oi])) oi = i;
      const k = open.splice(oi, 1)[0];
      if (k === b) break;
      if (closed[k]) continue;
      closed[k] = 1;
      const x = k % nx;
      const z = Math.floor(k / nx);
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const X = x + dx;
          const Z = z + dz;
          if ((!dx && !dz) || X < 0 || Z < 0 || X >= nx || Z >= nz) continue;
          const n = Z * nx + X;
          // No cutting a corner diagonally between two pieces of furniture.
          if (!free[n] || !free[z * nx + X] || !free[Z * nx + x]) continue;
          const c = g[k] + Math.hypot(dx, dz);
          if (c < g[n]) {
            g[n] = c;
            came[n] = k;
            open.push(n);
          }
        }
      }
    }
    if (a !== b && came[b] < 0) return [];
    const cells = [];
    for (let k = b; k >= 0; k = came[k]) cells.unshift({ x: px(k % nx), z: pz(Math.floor(k / nx)) });
    const clear = (p, q) => {
      const n = Math.ceil(Math.hypot(q.x - p.x, q.z - p.z) / 0.12);
      for (let i = 0; i <= n; i++) if (hit(p.x + ((q.x - p.x) * i) / n, p.z + ((q.z - p.z) * i) / n)) return false;
      return true;
    };
    const out = [cells[0]];
    for (let i = 0; i < cells.length - 1; ) {
      let j = cells.length - 1;
      while (j > i + 1 && !clear(cells[i], cells[j])) j--;
      out.push(cells[j]);
      i = j;
    }
    return out;
  }

  // How a person looks, from their id: skin, hair, shirt, hairstyle, and whether
  // they wear glasses or headphones. Deterministic, so nobody changes clothes on
  // a poll.
  const SKIN = [0xf1c7a5, 0xe0ac86, 0xc68a62, 0x9b6a45, 0x6f4a31, 0xf6d6bd];
  const HAIR = [0x2a1d15, 0x4a2f1e, 0x7a4b28, 0xc8963e, 0xe5d1a0, 0x1b1b1f, 0x9c3b2a, 0x6b6f78];
  const SHIRT = [0x3d6fd8, 0xd8573d, 0x3fae7c, 0x8a5cd8, 0xe2a23b, 0x2f9fb8, 0xd84f8a, 0x5d6b7a, 0xf0f0f0, 0x23395b];
  function lookFor(key) {
    const h = (salt) => hash(key + ':' + salt);
    const pick = (list, salt) => list[Math.floor(h(salt) * list.length) % list.length];
    return {
      skin: pick(SKIN, 'skin'),
      hair: pick(HAIR, 'hair'),
      shirt: pick(SHIRT, 'shirt'),
      pants: h('pants') > 0.5 ? 0x2b3140 : 0x4a3b2f,
      style: Math.floor(h('style') * 4), // 0 short, 1 bun, 2 long, 3 cap
      glasses: h('glasses') > 0.68,
      headphones: h('phones') > 0.75,
    };
  }

  // The MCP server behind a tool call, for the screens and the courier: a name to
  // read, up to two letters for its badge, and a colour that is always the same.
  // No logos: those belong to their owners, and nothing here goes online.
  function mcpOf(activity) {
    if (!activity || activity.verb !== 'calling') return null;
    const [raw, ...tool] = String(activity.target || '').split(' · ');
    // plugin_firebase_firebase, claude_ai_Claude_Docs, plugin_claude-platform_docs
    const words = raw.replace(/^(plugin|claude_ai|user|project)[_-]/i, '').split(/[_\s-]+/).filter(Boolean);
    const seen = words.filter((w, i) => w.toLowerCase() !== (words[i - 1] || '').toLowerCase());
    if (!seen.length) return null;
    const name = seen.map((w) => w[0].toUpperCase() + w.slice(1)).join(' ').slice(0, 24);
    const badge = (seen.length > 1 ? seen[0][0] + seen[1][0] : seen[0].slice(0, 2)).toUpperCase();
    return { id: raw, name, badge, hue: Math.floor(hash(name.toLowerCase()) * 360), tool: tool.join(' · ') };
  }

  // What a person is doing, from their session's state — drives the pose.
  function poseFor(kind, d) {
    if (!d) return 'idle';
    if (kind === 'job') return d.blocked ? 'waiting' : d.done ? 'idle' : 'typing';
    if (d.waiting || d.status === 'waiting') return 'waiting';
    if (d.status === 'busy') return 'typing';
    if (d.status === 'shell') return 'watching';
    return 'idle';
  }

  // Which finished agents are still worth drawing: all running ones, plus the
  // most recent finished — a long session can have hundreds.
  function visibleAgents(agents, maxDone) {
    const list = agents || [];
    const running = list.filter((a) => a.running);
    const done = list
      .filter((a) => !a.running)
      .sort((x, y) => (y.lastActivityAt || 0) - (x.lastActivityAt || 0))
      .slice(0, maxDone == null ? 10 : maxDone);
    const keep = new Set(running.concat(done).map((a) => a.id));
    return list.filter((a) => keep.has(a.id));
  }

  // What happened between two scenes, as a feed. Pure, so the feed and its
  // wording can be tested without a renderer.
  function diffEvents(prev, next) {
    const ev = [];
    if (!prev || !next) return ev;
    const before = new Map((prev.sessions || []).map((s) => [s.id, s]));
    const after = new Map((next.sessions || []).map((s) => [s.id, s]));
    for (const [id, s] of after) {
      const p = before.get(id);
      const name = s.title || s.project || id.slice(0, 8);
      if (!p) {
        ev.push({ kind: 'start', sid: id, name });
        continue;
      }
      if (s.waiting && !p.waiting) ev.push({ kind: 'waiting', sid: id, name, text: s.question });
      if (s.activity && (s.lastActivityAt || 0) > (p.lastActivityAt || 0)) {
        const pa = p.activity || {};
        if (pa.verb !== s.activity.verb || pa.target !== s.activity.target) {
          ev.push({ kind: 'activity', sid: id, name, verb: s.activity.verb, text: s.activity.target });
        }
      }
      const m = s.memory;
      if (m && (!p.memory || p.memory.at !== m.at || p.memory.file !== m.file)) {
        ev.push({ kind: 'memory', sid: id, name, verb: m.verb, text: m.file });
      } else if (s.tasks && (!p.tasks || p.tasks.total !== s.tasks.total || p.tasks.done !== s.tasks.done || p.tasks.doing !== s.tasks.doing)) {
        ev.push({ kind: 'tasks', sid: id, name, text: s.tasks.doing, done: s.tasks.done, total: s.tasks.total });
      }
      if (p.status === 'busy' && s.status === 'idle') ev.push({ kind: 'idle', sid: id, name });
      const pAgents = new Map((p.agents || []).map((a) => [a.id, a]));
      for (const a of s.agents || []) {
        const pa = pAgents.get(a.id);
        if (!pa && a.running) ev.push({ kind: 'agent', sid: id, aid: a.id, name, text: a.type, detail: a.description });
        else if (pa && pa.running && !a.running) ev.push({ kind: 'agentDone', sid: id, aid: a.id, name, text: a.type });
      }
    }
    for (const [id, p] of before) {
      if (!after.has(id)) ev.push({ kind: 'end', sid: id, name: p.title || p.project || id.slice(0, 8) });
    }
    const pj = new Map((prev.jobs || []).map((j) => [j.short, j]));
    for (const j of next.jobs || []) {
      const was = pj.get(j.short);
      if (j.blocked && (!was || !was.blocked)) ev.push({ kind: 'jobBlocked', job: j.short, name: j.name, text: j.needs });
      else if (j.done && was && !was.done) ev.push({ kind: 'jobDone', job: j.short, name: j.name, text: j.detail });
    }
    return ev;
  }

  // The order the arrow keys walk: what needs you, then what is working, then
  // the rest — the same priority as the sidebar's cards.
  function focusOrder(scene) {
    const rank = { waiting: 0, busy: 1, shell: 2, idle: 3 };
    return ((scene && scene.sessions) || [])
      .slice()
      .sort(
        (a, b) =>
          (rank[a.status] == null ? 4 : rank[a.status]) - (rank[b.status] == null ? 4 : rank[b.status]) ||
          String(a.id).localeCompare(String(b.id))
      )
      .map((s) => 'session:' + s.id)
      .concat(((scene && scene.jobs) || []).map((j) => 'job:' + j.short))
      .concat(((scene && scene.guests) || []).flatMap((q) => q.sessions.map((s) => 'guest:' + s.id)));
  }

  const api = {
    hash, statusColor, ctxColor, jobColor, visibleAgents, diffEvents, focusOrder, STATUS_COLOR,
    castFor, findPath, officeLayout, campus, mcpOf, stationOrder, swapOrder, helperSeats, assignNames, lookFor, poseFor, NAMES, HELPER_SEATS,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CCMission = api;
})(typeof window !== 'undefined' ? window : this);
