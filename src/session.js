'use strict';

// Reads Claude Code session transcripts to surface what each session is doing.
//
// Claude Code stores one JSONL transcript per conversation under
//   ~/.claude/projects/<encoded-cwd>/<session-id>.jsonl
// Assistant turns carry `message.model` and `message.usage`; the running context
// size is the prompt size of the latest turn:
//   input_tokens + cache_read_input_tokens + cache_creation_input_tokens
//
// Interleaved with the conversation are single-purpose records that Claude Code
// appends as state changes, and which give us the session's human-readable state
// for free:
//   {"type":"ai-title","aiTitle":"…"}          — the generated session title
//   {"type":"permission-mode","permissionMode":"auto"|"plan"|"manual"|…}
//   {"type":"mode","mode":"normal"|"plan"|…}
//   {"type":"last-prompt","lastPrompt":"…"}    — what the user last asked
//
// Which sessions exist and whether they are running comes from src/registry.js;
// this module answers "what is inside session X".
const fs = require('fs');
const path = require('path');
const { CLAUDE_DIR, fileExists, readSettingsSafe } = require('./settings');
const registry = require('./registry');
const catalog = require('./catalog');

// Standard window; sessions that exceed it are on the 1M-token context.
const CONTEXT_WINDOW = 200000;
const LARGE_WINDOW = 1000000;
// Tail size for a transcript read. Large enough to hold several turns (so the
// pending-question and last-tool scans are reliable), small enough that
// re-reading it every few seconds stays cheap — an *active* session rewrites its
// transcript constantly, so this is the one read the mtime cache below cannot
// save us from. Under-reading only costs window auto-detection accuracy, which
// is persisted per model anyway.
const TAIL_BYTES = 256 * 1024;
const TAIL_MAX = 16 * 1024 * 1024;

// Tools whose whole purpose is to hand control back to the user. A `tool_use` of
// one of these with no matching `tool_result` means the session is blocked
// waiting for an answer — that is what powers "waiting for you".
const ASK_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);
// Claude Code writes these for interrupts and API errors: a real usage block, no
// real model, all-zero counts. Letting one become "the latest turn" makes the
// card announce the model as `<synthetic>` and blanks the context gauge —
// precisely when the user hit Esc and is looking at it.
const SYNTHETIC_MODELS = new Set(['<synthetic>', 'synthetic']);
// How many recent tool calls the expanded card shows.
const RECENT_TOOLS = 6;

// We can't read the window size directly, but a prompt only fits if the window
// is at least that big — so once a session has crossed 200k we know it's 1M.
function pickWindow(maxTokens) {
  return maxTokens > CONTEXT_WINDOW ? LARGE_WINDOW : CONTEXT_WINDOW;
}

// The `[1m]` marker in ~/.claude.json is unreliable (e.g. opus-4-8 is 1M with no
// suffix), so we learn each model's real window from observed usage: once a model
// is seen above 200k it must be 1M, and we remember that for its smaller sessions
// too. Persisted next to the usage history; failures are non-fatal.
const MODEL_WINDOWS_PATH = path.join(CLAUDE_DIR, 'cursor-claude-control', 'model-windows.json');
function readModelWindows() {
  try {
    const j = JSON.parse(fs.readFileSync(MODEL_WINDOWS_PATH, 'utf8'));
    // `|| {}` catches null but not a string or an array, either of which would
    // throw on the property write in recordModelWindow.
    if (!j || typeof j !== 'object' || Array.isArray(j)) return {};
    // Older builds recorded a `<synthetic>` key here; it can never be looked up
    // now, so drop it rather than carry it around.
    for (const k of Object.keys(j)) if (SYNTHETIC_MODELS.has(k)) delete j[k];
    return j;
  } catch (e) {
    return {};
  }
}
function recordModelWindow(modelId, observedMax) {
  if (!modelId || SYNTHETIC_MODELS.has(modelId)) return;
  const w = pickWindow(observedMax || 0);
  const cur = readModelWindows();
  if ((cur[modelId] || 0) < w) {
    cur[modelId] = w;
    try {
      fs.mkdirSync(path.dirname(MODEL_WINDOWS_PATH), { recursive: true });
      fs.writeFileSync(MODEL_WINDOWS_PATH, JSON.stringify(cur));
    } catch (e) {
      /* best-effort */
    }
  }
}
function oneMillionDisabled() {
  const env = readSettingsSafe().env || {};
  const v = env.CLAUDE_CODE_DISABLE_1M_CONTEXT || process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT;
  return !!v && v !== '0' && v !== 'false';
}

// Real window for a model. Claude Code's own catalog states it outright, so
// that wins; without one (older CLI, a gateway id it does not list) we fall
// back to the largest of this session's own usage and anything we've ever
// learned for that model (never below the 200k standard). Observed usage still
// counts above the catalog — a prompt that fit proves the window was that big.
function modelWindow(modelId, observedMax) {
  let listed = catalog.windowFor(catalog.readCatalog(), modelId);
  // CLAUDE_CODE_DISABLE_1M_CONTEXT holds every model to 200K, whatever it lists.
  if (listed > CONTEXT_WINDOW && oneMillionDisabled()) listed = CONTEXT_WINDOW;
  if (listed) return Math.max(listed, observedMax > listed ? LARGE_WINDOW : 0);
  return Math.max(pickWindow(observedMax || 0), readModelWindows()[modelId] || 0, CONTEXT_WINDOW);
}

// 'claude-opus-4-8' -> 'Opus 4.8'; 'claude-haiku-4-5-20251001' -> 'Haiku 4.5'.
function prettyModel(id) {
  if (!id || typeof id !== 'string') return '';
  const m = id.match(/(opus|sonnet|haiku|fable)-(\d+)-(\d+)/i);
  if (m) return m[1][0].toUpperCase() + m[1].slice(1).toLowerCase() + ' ' + m[2] + '.' + m[3];
  const single = id.match(/(opus|sonnet|haiku|fable)-(\d+)(?!\d)/i);
  if (single) return single[1][0].toUpperCase() + single[1].slice(1).toLowerCase() + ' ' + single[2];
  return id.replace(/^claude-/, '');
}

// Prompt tokens of a single turn = how much of the context window it fills.
function contextTokens(usage) {
  if (!usage) return 0;
  return (
    (usage.input_tokens || 0) +
    (usage.cache_read_input_tokens || 0) +
    (usage.cache_creation_input_tokens || 0)
  );
}

// Pure: turns a tool call into a short "what it's doing right now" descriptor.
// `verb` is an i18n key suffix (activity.<verb>) so the UI stays localized, and
// `target` is the concrete file/command, already shortened for a narrow sidebar.
function toolActivity(name, input) {
  const i = input || {};
  const base = (p) => (typeof p === 'string' ? p.split('/').filter(Boolean).pop() || p : '');
  // Commands and queries are frequently multi-line; the activity line is a
  // single row, so collapse whitespace before truncating or the tail of a
  // heredoc ends up rendered as the "current activity".
  const one = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
  // One of Claude's own memory files (~/.claude/projects/<project>/memory/x.md).
  const mem = (p) => (/[\\/]projects[\\/][^\\/]+[\\/]memory[\\/][^\\/]+\.md$/.test(String(p || '')) ? { memory: true } : {});
  switch (name) {
    case 'Edit':
    case 'Write':
    case 'NotebookEdit':
      return { verb: 'editing', target: base(i.file_path), ...mem(i.file_path) };
    case 'Read':
      return { verb: 'reading', target: base(i.file_path), ...mem(i.file_path) };
    case 'Bash':
      return { verb: 'running', target: one(i.command, 60) };
    case 'Grep':
      return { verb: 'searching', target: one(i.pattern, 40) };
    case 'Glob':
      return { verb: 'searching', target: one(i.pattern, 40) };
    case 'WebSearch':
      return { verb: 'browsing', target: one(i.query, 40) };
    case 'WebFetch':
      return { verb: 'browsing', target: one(i.url, 50) };
    case 'Agent':
    case 'Task':
      return { verb: 'delegating', target: one(i.description || i.subagent_type, 40) };
    case 'Workflow':
      return { verb: 'orchestrating', target: one(i.name, 40) };
    case 'AskUserQuestion':
    case 'ExitPlanMode':
      return { verb: 'asking', target: '' };
    default:
      if (typeof name === 'string' && name.startsWith('mcp__')) {
        return { verb: 'calling', target: name.split('__').slice(1).join(' · ').slice(0, 40) };
      }
      return { verb: 'working', target: typeof name === 'string' ? name : '' };
  }
}

// Pure: one backward pass over JSONL text, collecting everything the panel needs.
//
// Scanning backwards means the newest record of each kind wins and we can stop
// caring about the rest. It also makes the pending-question check trivial: a
// `tool_result` always follows its `tool_use` in file order, so going backwards
// we have already seen every result by the time we reach the call it answers.
//
// Returns { model, modelId, tier, tokens, window, … } or null when the tail has
// no assistant turn with usage (a brand-new or non-conversation transcript).
function latestSessionInfo(text) {
  if (!text) return null;
  const lines = text.split('\n');
  let latest = null;
  let maxTokens = 0;
  // Per model, because a tail can span a /model switch. Recording the whole
  // tail's peak against the newest turn's model teaches the wrong window — and
  // it is persisted, so one mixed session mislabels that model forever.
  const maxByModel = Object.create(null);
  let aiTitle = '';
  let permissionMode = '';
  let mode = '';
  let lastPrompt = '';
  let lastActivityAt = 0;
  let lastTool = null;
  let pendingAsk = null;
  // A short trail of what the session just did. The single latest call answers
  // "what is it doing"; the trail answers "what is it working through", which is
  // the question you actually have when watching a session you are not driving.
  const recentTools = [];
  const answered = new Set(); // tool_use ids that already have a tool_result

  for (let i = lines.length - 1; i >= 0; i--) {
    const ln = lines[i].trim();
    if (!ln) continue;
    let o;
    try {
      o = JSON.parse(ln);
    } catch (e) {
      continue; // partial first line from a tail read, or a non-JSON line
    }
    if (!o || typeof o !== 'object') continue;

    const entryAt = o.timestamp ? Date.parse(o.timestamp) || 0 : 0;
    if (!lastActivityAt && entryAt) lastActivityAt = entryAt;

    // Single-purpose state records — newest wins, so only take the first seen.
    if (o.type === 'ai-title' && !aiTitle) {
      aiTitle = String(o.aiTitle || '');
      continue;
    }
    if (o.type === 'permission-mode' && !permissionMode) {
      permissionMode = String(o.permissionMode || '');
      continue;
    }
    if (o.type === 'mode' && !mode) {
      mode = String(o.mode || '');
      continue;
    }
    if (o.type === 'last-prompt' && !lastPrompt) {
      lastPrompt = String(o.lastPrompt || '');
      continue;
    }

    const msg = o.message;
    const content = msg && msg.content;
    if (Array.isArray(content)) {
      // Backwards, like the outer scan. The invariant this code relies on — a
      // result is always seen before the call it answers — holds across entries
      // but not within one, so a forward walk here would report a tool_use as
      // unanswered even with its result sitting later in the same array.
      for (let k = content.length - 1; k >= 0; k--) {
        const b = content[k];
        if (!b || typeof b !== 'object') continue;
        if (b.type === 'tool_result' && b.tool_use_id) {
          answered.add(b.tool_use_id);
        } else if (b.type === 'tool_use') {
          const call = {
            name: String(b.name || ''),
            ...toolActivity(b.name, b.input),
            running: !answered.has(b.id),
            at: entryAt,
          };
          if (!lastTool) lastTool = call;
          if (recentTools.length < RECENT_TOOLS) recentTools.push(call);
          if (!pendingAsk && ASK_TOOLS.has(b.name) && !answered.has(b.id)) {
            pendingAsk = {
              tool: String(b.name),
              question: askQuestionText(b.name, b.input),
              id: String(b.id || ''),
              questions: askQuestions(b.name, b.input),
              plan: b.name === 'ExitPlanMode' ? String((b.input && b.input.plan) || '').slice(0, 6000) : '',
            };
          }
        }
      }
    }

    if (o.type === 'assistant' && msg && msg.usage && !SYNTHETIC_MODELS.has(msg.model || '')) {
      const tok = contextTokens(msg.usage);
      if (tok > maxTokens) maxTokens = tok;
      const mid = msg.model || '';
      if (mid && tok > (maxByModel[mid] || 0)) maxByModel[mid] = tok;
      if (!latest) {
        latest = {
          model: prettyModel(msg.model),
          modelId: msg.model || '',
          tier: msg.usage.service_tier || '',
          tokens: tok,
          slug: o.slug || '',
          branch: o.gitBranch || '',
          sessionId: o.sessionId || '',
          effort: o.effort || '',
          version: o.version || '',
        };
      }
    }
  }
  if (!latest) return null;
  const maxSeen = Math.max(maxTokens, latest.tokens);
  return {
    ...latest,
    maxByModel: { ...maxByModel },
    aiTitle,
    permissionMode,
    mode,
    lastPrompt,
    lastActivityAt,
    lastTool,
    recentTools,
    pendingAsk,
    maxSeen,
    window: pickWindow(maxSeen),
  };
}

// Pure: best-effort one-line summary of what the session is asking.
function askQuestionText(tool, input) {
  const i = input || {};
  if (tool === 'ExitPlanMode') return '';
  const qs = Array.isArray(i.questions) ? i.questions : [];
  if (qs.length && qs[0] && qs[0].question) {
    return String(qs[0].question) + (qs.length > 1 ? ` (+${qs.length - 1})` : '');
  }
  return '';
}

// Pure: the whole call, normalised — what an answer UI needs to draw it.
function askQuestions(tool, input) {
  const qs = tool === 'AskUserQuestion' && input && Array.isArray(input.questions) ? input.questions : [];
  return qs.slice(0, 6).map((q) => ({
    header: String((q && q.header) || '').slice(0, 40),
    question: String((q && q.question) || '').slice(0, 600),
    multi: !!(q && q.multiSelect),
    options: (q && Array.isArray(q.options) ? q.options : []).slice(0, 9).map((o) => ({
      label: String((o && o.label) || '').slice(0, 160),
      description: String((o && o.description) || '').slice(0, 300),
    })),
  }));
}

// Pure: the readable half of a transcript tail — what you said, what Claude
// said, and every question with the answer it got. Tool calls, their output and
// injected context are left out: this is for following and continuing a
// conversation, not for auditing it.
const TURN_MAX = 3000;
function conversationFrom(text, max) {
  const out = [];
  const asks = new Map();
  for (const line of String(text || '').split('\n')) {
    if (!line) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch (e) {
      continue; // the first line of a tail is usually cut
    }
    if (!o || o.isSidechain || o.isMeta || o.isCompactSummary) continue;
    if (o.type !== 'user' && o.type !== 'assistant') continue;
    const at = Date.parse(o.timestamp) || 0;
    const content = o.message && o.message.content;
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
    for (const b of blocks) {
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'text') {
        const s = String(b.text || '').trim();
        // User entries also carry reminders and command output, always in tags.
        if (!s || (o.type === 'user' && /^(<[a-z][\w-]*[>\s]|\[Request interrupted)/i.test(s))) continue;
        const who = o.type === 'user' ? 'you' : 'claude';
        const last = out[out.length - 1];
        if (who === 'claude' && last && last.who === who && last.text.length + s.length < TURN_MAX) {
          last.text += '\n\n' + s;
          last.at = at || last.at;
        } else out.push({ who, text: s.length > TURN_MAX ? s.slice(0, TURN_MAX - 1) + '…' : s, at });
      } else if (b.type === 'tool_use' && b.name === 'AskUserQuestion') {
        const qa = { who: 'ask', at, qa: askQuestions(b.name, b.input).map((q) => ({ q: q.question, a: '' })) };
        asks.set(b.id, qa);
        out.push(qa);
      } else if (b.type === 'tool_result' && asks.has(b.tool_use_id)) {
        const qa = asks.get(b.tool_use_id);
        const answers = (o.toolUseResult && o.toolUseResult.answers) || {};
        qa.done = true;
        for (const x of qa.qa) x.a = String(answers[x.q] == null ? '' : answers[x.q]).slice(0, 600);
      }
    }
  }
  return out.slice(-(max || 24));
}
function conversation(cwd, sessionId, max) {
  try {
    return conversationFrom(readTail(transcriptPath(cwd, sessionId), 1024 * 1024), max);
  } catch (e) {
    return [];
  }
}

// Claude Code encodes a workspace path into a directory name by replacing every
// non-alphanumeric character with '-' (e.g. /a/b_c -> -a-b-c).
function encodeProjectDir(root) {
  return String(root).replace(/[^a-zA-Z0-9]/g, '-');
}

function transcriptPath(cwd, sessionId) {
  return path.join(CLAUDE_DIR, 'projects', encodeProjectDir(cwd), sessionId + '.jsonl');
}

function readTail(file, maxBytes) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const len = size - start;
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, start);
    return buf.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

// Parsing a transcript tail is the single most expensive thing we do per tick,
// and a transcript only changes when its session writes a turn. Key the parse on
// (mtime, size) so an idle session costs one stat() instead of a 512 KB read and
// a JSON.parse per line.
const _tailCache = new Map(); // file -> { mtimeMs, size, info }
const TAIL_CACHE_MAX = 64;

function readSessionInfo(file) {
  let st;
  try {
    st = fs.statSync(file);
  } catch (e) {
    _tailCache.delete(file);
    return null;
  }
  const hit = _tailCache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.info;
  let info = null;
  try {
    // One pasted screenshot can fill the usual tail on its own, and the last usage
    // sits before it: read further back rather than report an empty context.
    for (let n = TAIL_BYTES; !info && n <= TAIL_MAX; n *= 4) {
      info = latestSessionInfo(readTail(file, n));
      if (n >= st.size) break;
    }
    if (!info && hit) info = hit.info;
  } catch (e) {
    info = null;
  }
  // Bounded LRU-ish: drop the oldest insertion once we exceed the cap.
  if (_tailCache.size >= TAIL_CACHE_MAX) {
    _tailCache.delete(_tailCache.keys().next().value);
  }
  _tailCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, info });
  return info;
}

// Tools whose calls represent a change to the user's working tree.
const EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit']);

// Every file this session has written, most-touched first.
//
// Computed over the *whole* transcript, not the tail: a session's edits are
// spread across its entire history, and the recent window is frequently all
// shell commands (measured: zero edits in the last megabyte of a session that
// had written 37 files). That is affordable only because this runs on demand
// when the user asks for the list — never on the poll. Pre-filtering to lines
// that mention a path keeps a 7 MB transcript at a few tens of milliseconds.
function editedFiles(cwd, sessionId, opts) {
  const file = (opts && opts.file) || transcriptPath(cwd, sessionId);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return [];
  }
  const counts = new Map();
  for (const ln of text.split('\n')) {
    if (ln.indexOf('"file_path"') === -1) continue;
    let o;
    try {
      o = JSON.parse(ln);
    } catch (e) {
      continue;
    }
    const content = o && o.message && o.message.content;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (!b || b.type !== 'tool_use' || !EDIT_TOOLS.has(b.name)) continue;
      const p = b.input && b.input.file_path;
      if (typeof p === 'string' && p) counts.set(p, (counts.get(p) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([p, count]) => ({ path: p, count, exists: fileExists(p) }))
    .sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
}

// The session's live to-do list (~/.claude/tasks/<sessionId>/*.json). Each item
// carries a status and an `activeForm` describing what's being done right now.
// Returns { total, done, doing, items } or null. Tiny files — cheap per tick.
function tasksForSession(sessionId) {
  if (!sessionId) return null;
  const dir = path.join(CLAUDE_DIR, 'tasks', sessionId);
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch (e) {
    return null;
  }
  const items = [];
  for (const f of entries) {
    if (!f.endsWith('.json') || f.startsWith('.')) continue;
    try {
      const item = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      // A valid parse is not a valid item: `null` here used to throw on the
      // `.status` read below, and that throw escaped far enough to empty the
      // whole Live tab over one corrupt file.
      if (item && typeof item === 'object' && !Array.isArray(item)) items.push(item);
    } catch (e) {
      /* skip unreadable item */
    }
  }
  if (!items.length) return null;
  const done = items.filter((i) => i.status === 'completed').length;
  const active = items.find((i) => i.status === 'in_progress');
  return {
    total: items.length,
    done,
    doing: active ? active.activeForm || active.subject || '' : '',
    items: items.map((i) => ({
      subject: String(i.subject || i.activeForm || ''),
      status: String(i.status || 'pending'),
    })),
  };
}

// Pure: merges a registry entry with what we parsed out of its transcript into
// the single shape the panel and the status bar both consume.
function composeSession(entry, info, tasks, window) {
  // The registry also says "waiting" for what never reaches the transcript:
  // permission prompts and other dialogs.
  const waiting = !!(info && info.pendingAsk) || (!!entry.alive && entry.status === 'waiting');
  return {
    // identity
    sessionId: entry.sessionId,
    pid: entry.pid,
    cwd: entry.cwd,
    project: path.basename(entry.cwd) || entry.cwd,
    name: entry.name,
    kind: entry.kind || '',
    tmux: entry.tmux || '',
    bridgeSessionId: entry.bridgeSessionId || '',
    title: (info && info.aiTitle) || entry.name || (info && info.slug) || '',
    slug: (info && info.slug) || '',
    branch: (info && info.branch) || '',
    // state
    alive: entry.alive,
    status: waiting ? 'waiting' : entry.status,
    waiting,
    question: (info && info.pendingAsk && info.pendingAsk.question) || '',
    askTool: (info && info.pendingAsk && info.pendingAsk.tool) || '',
    ask: (info && info.pendingAsk) || null,
    waitingFor: waiting ? entry.waitingFor || '' : '',
    named: !!entry.named,
    waitingSince: waiting ? entry.statusUpdatedAt || entry.updatedAt || 0 : 0,
    activity: (info && info.lastTool) || null,
    recent: (info && info.recentTools) || [],
    permissionMode: (info && info.permissionMode) || '',
    mode: (info && info.mode) || '',
    lastPrompt: (info && info.lastPrompt) || '',
    // model / context
    model: (info && info.model) || '',
    modelId: (info && info.modelId) || '',
    tier: (info && info.tier) || '',
    effort: (info && info.effort) || '',
    tokens: (info && info.tokens) || 0,
    window: window || CONTEXT_WINDOW,
    // time
    startedAt: entry.startedAt,
    updatedAt: entry.updatedAt,
    lastActivityAt: (info && info.lastActivityAt) || entry.updatedAt,
    version: entry.version || (info && info.version) || '',
    tasks: tasks || null,
  };
}

// Every live Claude Code session on the machine, richest-first.
//
// `roots` are the open workspace folders — they do not filter the result (the
// panel wants to show sessions in other projects too), they only decide sort
// order via registry.groupByProject.
function allSessions(roots, opts) {
  opts = opts || {};
  const entries = opts.entries || registry.liveSessions({ now: opts.now });
  const out = [];
  for (const e of entries) {
    try {
      out.push(buildOne(e));
    } catch (err) {
      /* one unreadable session must not empty the whole list */
    }
  }
  return out;
}

// Composes a single session; throws only on genuinely broken input, which
// allSessions isolates per entry.
function buildOne(e) {
  {
    const info = readSessionInfo(transcriptPath(e.cwd, e.sessionId));
    if (info) {
      for (const [mid, peak] of Object.entries(info.maxByModel || {})) recordModelWindow(mid, peak);
    }
    const window = info ? modelWindow(info.modelId, info.maxSeen) : CONTEXT_WINDOW;
    return composeSession(e, info, tasksForSession(e.sessionId), window);
  }
}

module.exports = {
  prettyModel,
  contextTokens,
  pickWindow,
  latestSessionInfo,
  encodeProjectDir,
  transcriptPath,
  readSessionInfo,
  tasksForSession,
  editedFiles,
  allSessions,
  askQuestions,
  conversationFrom,
  conversation,
  CONTEXT_WINDOW,
  // exported for unit tests
  toolActivity,
  composeSession,
  askQuestionText,
};
