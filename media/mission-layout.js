/* Claude Control — Mission Control: the pure half.
   Where everything sits, what colour it is, and which events a new scene
   represents compared with the last one. No DOM, no three.js — so it loads as a
   classic script in the webview (window.CCMission) and as a CommonJS module
   under `node --test`. */
(function (root) {
  // Stable [0, 1) from a string: an id must land in the same spot, at the same
  // orbital phase, every tick — or the scene reshuffles on every poll.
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

  // Projects as star systems: the open workspace at the centre, every other
  // project on a ring around it; inside a project, its sessions on a small ring.
  // Sorted by id inside each group so a new session does not reorder the rest.
  function layout(scene) {
    const sessions = (scene && scene.sessions) || [];
    const jobs = (scene && scene.jobs) || [];
    const byGroup = new Map();
    for (const s of sessions) {
      const g = s.group || s.project || '';
      if (!byGroup.has(g)) byGroup.set(g, { name: g, isWorkspace: false, sessions: [] });
      const e = byGroup.get(g);
      e.sessions.push(s);
      if (s.isWorkspace) e.isWorkspace = true;
    }
    const groups = [...byGroup.values()];
    groups.sort((a, b) => (b.isWorkspace - a.isWorkspace) || a.name.localeCompare(b.name));
    const center = groups.length && groups[0].isWorkspace ? groups[0] : null;
    const ring = center ? groups.slice(1) : groups;
    // The ring has to clear the centre system and keep neighbours apart: no
    // closer than the centre's radius plus the widest ring system, and with
    // enough circumference that adjacent systems do not touch.
    const sysR = (g) => (g.sessions.length <= 1 ? 0 : 2.3 + 0.5 * g.sessions.length) + 1.6;
    const widest = ring.reduce((m, g) => Math.max(m, sysR(g)), 0);
    const clearCentre = center ? sysR(center) + widest + 2.5 : 0;
    const clearSides = ring.length > 1 ? (widest + 1.2) / Math.sin(Math.PI / ring.length) : 0;
    const R = ring.length <= 1 && !center ? 0 : Math.max(8, clearCentre, clearSides);
    const pos = Object.create(null);
    const out = [];
    const place = (g, gx, gz) => {
      g.sessions.sort((a, b) => String(a.id).localeCompare(String(b.id)));
      const m = g.sessions.length;
      const r = m <= 1 ? 0 : 2.3 + 0.5 * m;
      g.sessions.forEach((s, i) => {
        const a = (i / Math.max(1, m)) * Math.PI * 2 + hash(g.name) * Math.PI;
        pos[s.id] = { x: gx + Math.cos(a) * r, y: 0, z: gz + Math.sin(a) * r };
      });
      out.push({ name: g.name, isWorkspace: g.isWorkspace, x: gx, z: gz, radius: r + 1.6, count: m });
    };
    if (center) place(center, 0, 0);
    ring.forEach((g, i) => {
      const a = (i / Math.max(1, ring.length)) * Math.PI * 2 - Math.PI / 2;
      place(g, Math.cos(a) * R, Math.sin(a) * R);
    });
    // Background sessions ride an outer orbit — further out than anything live,
    // and raised, so they read as satellites rather than another project.
    let extent = 0;
    for (const g of out) extent = Math.max(extent, Math.hypot(g.x, g.z) + g.radius);
    const jr = Math.max(7, extent + 4.5);
    const jpos = Object.create(null);
    const sortedJobs = jobs.slice().sort((a, b) => String(a.short).localeCompare(String(b.short)));
    sortedJobs.forEach((j, i) => {
      const a = (i / Math.max(1, sortedJobs.length)) * Math.PI * 2 + 0.4;
      jpos[j.short] = { x: Math.cos(a) * jr, y: 1.6, z: Math.sin(a) * jr };
    });
    return { sessions: pos, groups: out, jobs: jpos, extent: Math.max(extent, sortedJobs.length ? jr : 0) };
  }

  // One subagent's orbit around its parent. Running agents orbit close and fast;
  // finished ones drift further out and slow down, so the eye goes to the work.
  function agentOrbit(a, index, total) {
    const h = hash(a.id);
    const nested = a.depth > 0;
    // Outside the context (1.32) and task (1.5) rings, so neither hides them.
    const base = nested ? 0.45 : a.running ? 2.0 : 2.55;
    return {
      radius: base + (nested ? 0.08 * (index % 3) : 0.16 * (index % 4)),
      speed: (a.running ? 0.9 : 0.12) * (h > 0.5 ? 1 : -1) * (nested ? 1.6 : 1),
      phase: h * Math.PI * 2 + (index / Math.max(1, total)) * Math.PI * 2,
      tilt: (h - 0.5) * 0.9,
      size: nested ? 0.09 : a.running ? 0.19 : 0.1,
    };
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
      .concat(((scene && scene.jobs) || []).map((j) => 'job:' + j.short));
  }

  const api = { hash, statusColor, ctxColor, jobColor, layout, agentOrbit, visibleAgents, diffEvents, focusOrder, STATUS_COLOR };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CCMission = api;
})(typeof window !== 'undefined' ? window : this);
