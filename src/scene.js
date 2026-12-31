// Mission Control's scene graph: the live sessions and their subagent trees,
// reduced to exactly what the 3D view draws and nothing it does not.
//
// Pure — no fs, no vscode. The host already did the expensive part (registry,
// transcripts, subagent dirs) in collectLive(); this only reshapes that result,
// so the scene can be tested without a webview and the payload sent every tick
// stays small: no transcript paths, no prompt history beyond the last one, no
// task item lists.

const STATUS = new Set(['busy', 'waiting', 'idle', 'shell']);

const str = (v, max) => {
  const s = v == null ? '' : String(v);
  return max && s.length > max ? s.slice(0, max - 1) + '…' : s;
};
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

function pctOf(tokens, window) {
  const w = num(window);
  if (!w) return 0;
  return Math.max(0, Math.min(100, Math.round((num(tokens) / w) * 100)));
}

function activityOf(a) {
  if (!a || typeof a !== 'object') return null;
  const verb = str(a.verb, 24);
  if (!verb) return null;
  return { verb, target: str(a.target, 80) };
}

function agentNode(a) {
  return {
    id: str(a.id, 80),
    parentId: str(a.parentId, 80),
    depth: Math.max(0, Math.min(8, num(a.depth))),
    type: str(a.agentType || 'agent', 40),
    description: str(a.description, 120),
    running: !!a.running,
    tokens: num(a.tokens),
    model: str(a.model, 40),
    activity: activityOf(a.activity),
    startedAt: num(a.startedAt),
    lastActivityAt: num(a.lastActivityAt),
  };
}

// The question on the table, whole: the office answers it, so it needs every
// option. Only a waiting session carries one.
function askNode(a) {
  if (!a || typeof a !== 'object') return null;
  return {
    id: str(a.id, 80),
    tool: str(a.tool, 40),
    plan: str(a.plan, 6000),
    questions: Array.isArray(a.questions) ? a.questions : [],
  };
}

// The last memory this session took from the shelf, or put on it. MEMORY.md is
// the index, not a memory.
function memoryNode(recent) {
  const m = (Array.isArray(recent) ? recent : []).find((r) => r && r.memory && r.target !== 'MEMORY.md');
  return m ? { file: str(m.target, 120), verb: str(m.verb, 24), at: num(m.at) } : null;
}

function sessionNode(s, group) {
  const status = s.waiting ? 'waiting' : STATUS.has(s.status) ? s.status : 'idle';
  const tasks = s.tasks && num(s.tasks.total)
    ? { total: num(s.tasks.total), done: num(s.tasks.done), doing: str(s.tasks.doing, 80) }
    : null;
  return {
    id: str(s.sessionId, 80),
    title: str(s.title || s.name || s.slug, 80),
    project: str(s.project, 60),
    group: str(group, 60),
    isWorkspace: !!s.isWorkspace,
    status,
    alive: s.alive !== false,
    waiting: !!s.waiting,
    question: str(s.question, 200),
    ask: s.waiting ? askNode(s.ask) : null,
    waitingFor: str(s.waitingFor, 60),
    label: s.named ? str(s.name, 24) : '',
    memory: memoryNode(s.recent),
    recent: (Array.isArray(s.recent) ? s.recent : []).slice(0, 8).map(activityOf).filter(Boolean),
    activity: activityOf(s.activity),
    model: str(s.model, 40),
    effort: str(s.effort, 16),
    mode: str(s.mode, 24),
    permissionMode: str(s.permissionMode, 24),
    tokens: num(s.tokens),
    window: num(s.window),
    pct: pctOf(s.tokens, s.window),
    tasks,
    branch: str(s.branch, 60),
    worktree: s.worktree && s.worktree.branch ? str(s.worktree.branch, 60) : '',
    remote: str(s.bridgeSessionId, 80),
    tmux: str(s.tmux, 120),
    kind: str(s.kind, 24),
    cwd: str(s.cwd),
    pid: num(s.pid),
    contested: !!s.contested,
    startedAt: num(s.startedAt),
    lastActivityAt: num(s.lastActivityAt || s.updatedAt),
    lastPrompt: str(s.lastPrompt, 160),
    job: s.job && s.job.short ? { short: str(s.job.short, 64), state: str(s.job.state, 24) } : null,
    agents: (Array.isArray(s.agents) ? s.agents : []).slice(0, 64).map(agentNode),
  };
}

// The other squads (src/guests.js), drawn with the same people and desks. null
// until they have been looked for once: "not yet" is not "nobody there".
function guestSquad(q) {
  return {
    id: str(q.id, 24),
    name: str(q.name, 40),
    error: !!q.error,
    more: num(q.more),
    hidden: num(q.hidden),
    sessions: (Array.isArray(q.sessions) ? q.sessions : [])
      .filter((s) => s && s.sessionId)
      .map((s) => ({ ...sessionNode(s, q.name), cwd: '', tool: str(s.tool, 40) })),
  };
}

// usage: the raw /usage payload (five_hour / seven_day); burn: metrics.burnRate
// output per window. Either may be null — the HUD then just leaves the gauge out.
function gauge(win, burn, now) {
  if (!win || win.utilization == null) return null;
  // Renewed since it was read: that percentage belongs to the previous window.
  if (Date.parse(win.resets_at) <= now) return null;
  return {
    pct: Math.max(0, Math.min(100, Math.round(num(win.utilization)))),
    resetsAt: str(win.resets_at, 40),
    minutesLeft: burn && burn.minutesLeft != null ? Math.round(num(burn.minutesLeft)) : null,
  };
}

function jobNode(j) {
  return {
    short: str(j.short, 64),
    name: str(j.name, 120),
    project: str(j.project, 60),
    state: str(j.state, 24),
    blocked: !!j.blocked,
    done: !!j.done,
    detail: str(j.detail, 200),
    needs: str(j.needs, 400),
    suggestedReply: str(j.suggestedReply, 300),
    tokens: num(j.tokens),
    updatedAt: num(j.updatedAt),
  };
}

function build(live, usage, burn, now, guests, scoped) {
  live = live || {};
  const sessions = [];
  for (const g of Array.isArray(live.groups) ? live.groups : []) {
    for (const s of Array.isArray(g.sessions) ? g.sessions : []) {
      if (s && s.sessionId) sessions.push(sessionNode(s, g.name));
    }
  }
  const agentsRunning = sessions.reduce((n, s) => n + s.agents.filter((a) => a.running).length, 0);
  const u = usage || {};
  const b = burn || {};
  return {
    at: num(now) || Date.now(),
    sessions,
    scoped: !!scoped, // only this window's project is shown
    guests: Array.isArray(guests) ? guests.map(guestSquad) : null,
    jobs: (Array.isArray(live.jobs) ? live.jobs : []).slice(0, 24).map(jobNode),
    totals: {
      sessions: sessions.length,
      waiting: sessions.filter((s) => s.waiting).length,
      busy: sessions.filter((s) => s.status === 'busy').length,
      agents: agentsRunning,
      hidden: num(live.hidden),
      tokens: sessions.reduce((n, s) => n + s.tokens, 0),
      blocked: num(live.blocked),
    },
    usage: { five: gauge(u.five_hour, b.five, num(now) || Date.now()), week: gauge(u.seven_day, b.week, num(now) || Date.now()) },
  };
}

// The whiteboard, opened: every task of every live session, by column. Sent only
// when the board is on screen — the per-tick scene stays free of task lists.
const BOARD_MAX = 60;
function board(live) {
  const out = { todo: [], doing: [], done: [], more: { todo: 0, doing: 0, done: 0 } };
  for (const g of live && Array.isArray(live.groups) ? live.groups : []) {
    for (const s of Array.isArray(g.sessions) ? g.sessions : []) {
      const items = s && s.sessionId && s.tasks && Array.isArray(s.tasks.items) ? s.tasks.items : [];
      for (const i of items) {
        const col = i.status === 'completed' ? 'done' : i.status === 'in_progress' ? 'doing' : 'todo';
        if (out[col].length >= BOARD_MAX) out.more[col]++;
        else out[col].push({ sid: str(s.sessionId, 80), project: str(s.project, 60), subject: str(i.subject, 160) });
      }
    }
  }
  return out;
}

// Desk arrangement: only well-formed station keys, no duplicates. Keys absent
// from this window (another project's sessions) keep their old relative place.
const SEAT_RE = /^(session|job|guest):[A-Za-z0-9_-]{1,80}$/;
function mergeSeats(next, prev) {
  const clean = (l) => (Array.isArray(l) ? l : []).filter((k) => typeof k === 'string' && SEAT_RE.test(k));
  return [...new Set([...clean(next), ...clean(prev)])].slice(0, 200);
}

// Names given to people in the office, by station key. An empty name removes it.
const NAMES_MAX = 200;
function mergeNames(prev, key, name) {
  const out = {};
  const old = prev && typeof prev === 'object' ? Object.entries(prev) : [];
  for (const [k, v] of old) if (SEAT_RE.test(k) && typeof v === 'string' && v) out[k] = v.slice(0, 24);
  if (typeof key === 'string' && SEAT_RE.test(key)) {
    const n = String(name == null ? '' : name).replace(/\s+/g, ' ').trim().slice(0, 24);
    delete out[key];
    if (n) out[key] = n;
  }
  return Object.fromEntries(Object.entries(out).slice(-NAMES_MAX));
}

// Pets, by the station key of whoever adopted them: one of each coat at most.
const COATS = ['fox', 'grey', 'snow'];
function mergePets(prev, key, coats) {
  const out = {};
  const clean = (l) => COATS.filter((c) => Array.isArray(l) && l.includes(c));
  for (const [k, v] of prev && typeof prev === 'object' ? Object.entries(prev) : []) {
    if (SEAT_RE.test(k) && clean(v).length) out[k] = clean(v);
  }
  if (typeof key === 'string' && SEAT_RE.test(key)) {
    delete out[key];
    if (clean(coats).length) out[key] = clean(coats);
  }
  return Object.fromEntries(Object.entries(out).slice(-NAMES_MAX));
}

// The webview may only ask Mission Control's host for these, and each one is
// forwarded to the sidebar's handler, which already validates its arguments.
const ACTIONS = new Set(['resumeSession', 'jobAction', 'killSession']);

module.exports = { build, board, mergeSeats, mergeNames, mergePets, sessionNode, agentNode, jobNode, pctOf, ACTIONS };
