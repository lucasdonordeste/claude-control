// Background sessions (`claude --bg`, the agent view) — ~/.claude/jobs/<short>/.
//
// Each job directory holds a state.json the daemon rewrites as the session
// moves, and often a timeline.jsonl of its state changes:
//
//   state.json    { state: "working" | "blocked" | "done" | …, tempo, detail,
//                   needs, suggestedReply, tokens, name, intent, sessionId,
//                   daemonShort, cwd, createdAt, updatedAt, bridgeSessionId,
//                   providerEnv: { … a credential … }, … }
//   timeline.jsonl {at, state, detail, text} per line
//
// A blocked job is a session that stopped to ask you something while nobody was
// watching it — the same "waiting for you" the Live tab exists to surface, for
// the sessions you are least likely to be looking at.
//
// Read by whitelist, never by spread: state.json carries the session's provider
// credential (`providerEnv`), and nothing here may ever put it in a webview
// message, a log or an error string.
const fs = require('fs');
const path = require('path');
const { CLAUDE_DIR } = require('./settings');

const JOBS_DIR = path.join(CLAUDE_DIR, 'jobs');
// What `claude attach|logs|stop|rm` accept as an id, as the daemon writes it.
const SHORT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{3,63}$/;
const BRIDGE_RE = /^(?:cse|session)_[A-Za-z0-9]{8,64}$/;
const MAX_JOBS = 40;
// A finished job stays in the list until `claude rm`; after a week it is
// history, not something to act on.
const DONE_HORIZON_MS = 7 * 24 * 3600 * 1000;
const TIMELINE_TAIL_BYTES = 16 * 1024;

const str = (v, max) => {
  const s = typeof v === 'string' ? v : '';
  return max && s.length > max ? s.slice(0, max - 1) + '…' : s;
};
const ms = (iso) => {
  const t = typeof iso === 'string' ? Date.parse(iso) : NaN;
  return isNaN(t) ? 0 : t;
};

// Pure: the panel's view of one state.json. Returns null for anything that is
// not a job we could act on.
function parseState(raw, short) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = SHORT_RE.test(String(short || '')) ? String(short) : '';
  if (!id) return null;
  const state = str(raw.state, 24) || 'unknown';
  const bridge = str(raw.bridgeSessionId, 80);
  return {
    short: id,
    name: str(raw.name, 120) || str(raw.intent, 120) || id,
    state,
    tempo: str(raw.tempo, 24),
    detail: str(raw.detail, 240),
    // What it is blocked on, and the answer it would expect — both written by
    // the model for the person, so they are shown, never executed.
    needs: str(raw.needs, 600),
    suggestedReply: str(raw.suggestedReply, 400),
    intent: str(raw.intent, 200),
    tokens: Number.isFinite(raw.tokens) ? raw.tokens : 0,
    sessionId: str(raw.sessionId, 80),
    cwd: str(raw.cwd, 1024),
    project: path.basename(str(raw.cwd, 1024)) || '',
    createdAt: ms(raw.createdAt),
    updatedAt: ms(raw.updatedAt),
    remote: BRIDGE_RE.test(bridge) ? bridge : '',
    blocked: state === 'blocked',
    done: state === 'done' || state === 'stopped' || state === 'failed',
  };
}

// Pure: the last few state changes, newest last.
function parseTimeline(text, limit) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    let j;
    try {
      j = JSON.parse(line);
    } catch (e) {
      continue; // the first line of a tail read is usually cut in half
    }
    if (!j || typeof j !== 'object') continue;
    out.push({ at: ms(j.at), state: str(j.state, 24), detail: str(j.detail, 200) });
  }
  return out.slice(-(limit || 5));
}

function readTail(file, maxBytes) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, maxBytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8');
  } catch (e) {
    return '';
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch (e) {
        /* already closed */
      }
    }
  }
}

const RANK = { blocked: 0, working: 1 };

// Every background job worth showing: blocked first (it needs you), then the
// ones working, then the recently finished. Never throws.
function listJobs(opts) {
  opts = opts || {};
  const dir = opts.dir || JOBS_DIR;
  const now = opts.now || Date.now();
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (e) {
    return [];
  }
  const jobs = [];
  for (const short of names) {
    if (!SHORT_RE.test(short)) continue;
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(path.join(dir, short, 'state.json'), 'utf8'));
    } catch (e) {
      continue;
    }
    const job = parseState(raw, short);
    raw = null; // drop the credential-bearing object as early as we can
    if (!job) continue;
    if (job.done && now - (job.updatedAt || 0) > DONE_HORIZON_MS) continue;
    // Opt-in: the live poll runs every few seconds and shows none of it.
    if (opts.timeline) job.timeline = parseTimeline(readTail(path.join(dir, short, 'timeline.jsonl'), TIMELINE_TAIL_BYTES), 5);
    jobs.push(job);
  }
  const rank = (j) => (j.done ? 3 : RANK[j.state] != null ? RANK[j.state] : 2);
  jobs.sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
  return jobs.slice(0, MAX_JOBS);
}

// The CLI line for one of the agent-view verbs. The id was shape-checked when it
// was read, and is checked again here because it crosses the webview boundary.
const VERBS = new Set(['attach', 'logs', 'stop', 'rm', 'respawn']);
function jobCommand(verb, short) {
  if (!VERBS.has(verb)) throw new Error('Not a background-session command: ' + verb);
  if (!SHORT_RE.test(String(short || ''))) throw new Error('Not a background session id');
  return `claude ${verb} ${short}`;
}

module.exports = { JOBS_DIR, SHORT_RE, listJobs, parseState, parseTimeline, jobCommand };
