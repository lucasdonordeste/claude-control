'use strict';

// The other squads: coding agents that are not Claude Code but run on the same
// machine, each shown in an office of its own beside Claude's.
//
//   Grok Build / Cursor   ~/.cursor/projects/<folder>/agent-transcripts/<id>/<id>.jsonl
//                         (subagents beside it), plus, for Grok Build,
//                         ~/.grok/agent-host-daemon/sessions/<id>/meta.json
//   OpenCode              ~/.local/share/opencode/opencode.db (SQLite)
//
//   Cursor                its own index of chats (state.vscdb, SQLite): which are
//                         archived, which wait for an approval
//
// Read-only (src/opencode.js is what acts), and apart from Claude's own path on purpose: none of these formats
// is a public contract, so any of them may change under us. When that happens
// the squad says it could not be read — it never guesses, and nothing here can
// take the Claude office down with it.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const HOUR = 60 * 60 * 1000;
// None of these tools keeps a registry of live sessions, so "in the office"
// means "moved lately".
const RECENT_MS = 6 * HOUR;
// An unfinished turn that has been silent this long was abandoned, not working.
const BUSY_MS = 10 * 60 * 1000;
// Between two steps of a turn nothing marks it as unfinished; trust it briefly.
const GAP_MS = 2 * 60 * 1000;
const SCAN_MS = 12 * 1000;
const TAIL_BYTES = 512 * 1024;
const MAX_DESKS = 10;
const TURN_MAX = 6000;

const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const OC_ID_RE = /^ses_[A-Za-z0-9]{8,64}$/;
// Throwaway folders that tools open sessions in; nobody works there.
const TEMP_RE = /^(private-)?(var-folders|tmp)-/;

const one = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const base = (p) => String(p == null ? '' : p).split(/[\\/]/).filter(Boolean).pop() || '';
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// Pure: what a tool call is, in the office's own verbs (activity.<verb>).
function activityOf(name, input) {
  const i = input && typeof input === 'object' ? input : {};
  const file = base(i.path || i.filePath || i.file_path || i.target_notebook);
  switch (String(name || '').toLowerCase()) {
    case 'read': case 'readfile': case 'readlints': case 'list':
      return { verb: 'reading', target: file };
    case 'edit': case 'write': case 'strreplace': case 'delete': case 'applypatch': case 'apply_patch': case 'patch': case 'editnotebook':
      return { verb: 'editing', target: file };
    case 'shell': case 'bash': case 'awaitshell':
      return { verb: 'running', target: one(i.command || i.description, 60) };
    case 'grep': case 'glob': case 'rg': case 'semanticsearch': case 'codesearch':
      return { verb: 'searching', target: one(i.pattern || i.glob_pattern || i.query, 40) };
    case 'webfetch': case 'websearch':
      return { verb: 'browsing', target: one(i.query || i.search_term || i.url, 50) };
    case 'task':
      return { verb: 'delegating', target: one(i.description || i.subagent_type, 40) };
    case 'askquestion': case 'question':
      return { verb: 'asking', target: '' };
    case 'calldynamictool': case 'getdynamictools':
      return { verb: 'calling', target: one([i.namespace, i.toolName].filter(Boolean).join(' · '), 40) };
    default: {
      // OpenCode names an MCP tool <server>_<tool>.
      const m = /^([a-z][a-z0-9-]*)_([a-z0-9_-]+)$/.exec(String(name || ''));
      if (m) return { verb: 'calling', target: one(`${m[1]} · ${m[2]}`, 40) };
      return { verb: 'working', target: one(name, 40) };
    }
  }
}

// Pure: a question in the shape the office draws (see session.askQuestions).
function askOf(id, input) {
  const qs = input && Array.isArray(input.questions) ? input.questions : [];
  return {
    id,
    tool: 'AskUserQuestion',
    plan: '',
    questions: qs.slice(0, 8).map((q) => ({
      header: one(q && q.header, 40),
      question: one(q && (q.prompt || q.question), 600),
      multi: !!(q && (q.allow_multiple || q.multiple)),
      options: (q && Array.isArray(q.options) ? q.options : []).slice(0, 12).map((o) => ({ label: one(o && o.label, 200), description: one(o && o.description, 300) })),
    })),
  };
}

// Pure: what the person typed. The record wraps it in tags, and also carries
// context that nobody typed.
function typedText(text) {
  const s = String(text || '');
  const m = [...s.matchAll(/<user_query>([\s\S]*?)(?:<\/user_query>|$)/g)].map((x) => x[1].trim()).filter(Boolean);
  if (m.length) return m.join('\n\n');
  return /^\s*</.test(s) ? '' : s.trim();
}

function addTurn(turns, who, text) {
  if (!text) return;
  const last = turns[turns.length - 1];
  if (who === 'claude' && last && last.who === who && last.text.length + text.length < TURN_MAX) last.text += '\n\n' + text;
  else turns.push({ who, text: text.length > TURN_MAX ? text.slice(0, TURN_MAX - 1) + '…' : text, at: 0 });
}

function countTodos(items) {
  const list = items.filter((i) => i && i.status !== 'cancelled');
  if (!list.length) return null;
  const doing = list.find((i) => i.status === 'in_progress');
  return { total: list.length, done: list.filter((i) => i.status === 'completed').length, doing: doing ? one(doing.content, 80) : '' };
}

// Pure: the tail of a Grok Build / Cursor transcript. `known` is false when not
// one line of it was something we understand: the format moved on.
function parseTranscript(text) {
  let known = false;
  let lines = 0;
  let end = ''; // how the transcript ends: '' | 'ended' | 'ask' | 'open' | 'text'
  let ask = null;
  let lastPrompt = '';
  let recent = [];
  const todos = new Map();
  const turns = [];
  let n = 0;
  for (const line of String(text || '').split('\n')) {
    n++;
    if (!line.trim()) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch (e) {
      continue; // the first line of a tail is usually cut, the last half-written
    }
    lines++;
    if (!o || typeof o !== 'object') continue;
    if (o.type === 'turn_ended') {
      known = true;
      end = 'ended';
      ask = null;
      continue;
    }
    const content = o.message && o.message.content;
    if ((o.role !== 'user' && o.role !== 'assistant') || (!Array.isArray(content) && typeof content !== 'string')) continue;
    known = true;
    ask = null;
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
    if (o.role === 'user') {
      end = 'open';
      for (const b of blocks) {
        const typed = b && b.type === 'text' ? typedText(b.text) : '';
        if (typed) lastPrompt = typed;
        addTurn(turns, 'you', typed);
      }
      continue;
    }
    end = 'text';
    for (const b of blocks) {
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'text') addTurn(turns, 'claude', String(b.text || '').replace(/\[REDACTED\]/g, '').trim());
      if (b.type !== 'tool_use') continue;
      end = 'open';
      ask = null;
      recent.push(activityOf(b.name, b.input));
      if (b.name === 'AskQuestion') {
        end = 'ask';
        ask = askOf('q' + n, b.input);
      } else if (b.name === 'TodoWrite' && b.input && Array.isArray(b.input.todos)) {
        if (!b.input.merge) todos.clear();
        for (const x of b.input.todos) if (x && x.id != null) todos.set(String(x.id), { ...todos.get(String(x.id)), ...x });
      }
    }
  }
  recent = recent.slice(-8).reverse();
  return { known: known || !lines, end, ask, lastPrompt: one(lastPrompt, 160), recent, tasks: countTodos([...todos.values()]), turns: turns.slice(-24) };
}

// Pure: from how a transcript ends and how long ago, what its author is doing.
function statusOf(end, quietMs) {
  if (end === 'ask') return 'waiting';
  if (end === 'open') return quietMs < BUSY_MS ? 'busy' : 'idle';
  if (end === 'text') return quietMs < GAP_MS ? 'busy' : 'idle';
  return 'idle';
}

// ---- Grok Build and Cursor ------------------------------------------------------

async function readTail(file, size) {
  const fh = await fs.open(file, 'r');
  try {
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    const { bytesRead } = await fh.read(buf, 0, len, size - len);
    return buf.toString('utf8', 0, bytesRead);
  } finally {
    await fh.close();
  }
}
const list = (dir) => fs.readdir(dir).catch(() => []);
const stat = (file) => fs.stat(file).catch(() => null);
const json = (file) => fs.readFile(file, 'utf8').then(JSON.parse).catch(() => null);

// The folder behind a project slug ("Volumes-ssd-my-app"): every character that
// is not a letter or a digit became a dash, so only the disk can tell them apart.
async function folderOf(slug, root) {
  let dir = root || path.parse(os.homedir()).root;
  let rest = slug;
  while (rest) {
    const names = (await list(dir))
      .map((name) => ({ name, s: name.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '') }))
      .filter((x) => x.s && (rest === x.s || rest.startsWith(x.s + '-')))
      .sort((a, b) => b.s.length - a.s.length);
    if (!names.length) return '';
    dir = path.join(dir, names[0].name);
    rest = rest.slice(names[0].s.length + 1);
  }
  return dir;
}

// Where Cursor keeps its index of chats.
function cursorIndex(home, env) {
  const dir =
    process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support')
    : process.platform === 'win32' ? env.APPDATA || path.join(home, 'AppData', 'Roaming')
    : env.XDG_CONFIG_HOME || path.join(home, '.config');
  return path.join(dir, 'Cursor', 'User', 'globalStorage', 'state.vscdb');
}

function cursorReader(home, env) {
  const index = cursorIndex(home, env);
  const projects = path.join(home, '.cursor', 'projects');
  const grok = path.join(home, '.grok', 'agent-host-daemon', 'sessions');
  let found = [];
  let scannedAt = 0;
  const parsed = new Map(); // file -> { mtimeMs, size, info }
  const folders = new Map();

  async function scan(now) {
    if (now - scannedAt < SCAN_MS && now >= scannedAt) return;
    scannedAt = now;
    const next = [];
    await Promise.all(
      (await list(projects)).map(async (slug) => {
        if (TEMP_RE.test(slug)) return;
        const dir = path.join(projects, slug, 'agent-transcripts');
        for (const id of await list(dir)) if (UUID_RE.test(id)) next.push({ id, slug, dir: path.join(dir, id), file: path.join(dir, id, id + '.jsonl') });
      })
    );
    found = next;
  }

  async function read(file, st) {
    const hit = parsed.get(file);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.info;
    const info = parseTranscript(await readTail(file, st.size));
    parsed.set(file, { mtimeMs: st.mtimeMs, size: st.size, info });
    if (parsed.size > 128) parsed.delete(parsed.keys().next().value);
    return info;
  }

  async function agentsOf(t, now) {
    const out = [];
    for (const f of await list(path.join(t.dir, 'subagents'))) {
      const id = f.replace(/\.jsonl$/, '');
      if (!UUID_RE.test(id)) continue;
      const file = path.join(t.dir, 'subagents', f);
      const st = await stat(file);
      if (!st || now - st.mtimeMs > RECENT_MS) continue;
      const info = await read(file, st).catch(() => null);
      if (!info) continue;
      const meta = await json(path.join(grok, id, 'meta.json'));
      out.push({
        id, parentId: '', depth: 1, agentType: 'agent',
        description: one((meta && meta.title) || info.lastPrompt, 120),
        running: statusOf(info.end, now - st.mtimeMs) === 'busy',
        activity: info.recent[0] || null,
        lastActivityAt: st.mtimeMs,
      });
    }
    return out;
  }

  async function cwdOf(t, meta) {
    if (meta && Array.isArray(meta.workspacePaths) && typeof meta.workspacePaths[0] === 'string') return meta.workspacePaths[0];
    if (/^\d+$/.test(t.slug)) return ''; // a window with no folder open
    if (!folders.has(t.slug)) folders.set(t.slug, await folderOf(t.slug));
    return folders.get(t.slug);
  }

  // What only Cursor's index knows. Without it (another version, no SQLite) the
  // transcripts still tell the rest.
  async function flagsOf(ids) {
    const out = new Map();
    if (!ids.length || !(await stat(index))) return out;
    const rows = await query(
      index,
      `select composerId as id, isArchived as archived, json_extract(value,'$.hasBlockingPendingActions') as blocked from composerHeaders where composerId in (${ids.map((id) => `'${id}'`).join(',')})`
    ).catch(() => []);
    for (const r of rows) out.set(r.id, { archived: !!r.archived, blocked: !!r.blocked });
    return out;
  }

  async function sessionOf(t, now, inScope) {
    const st = await stat(t.file);
    // Quiet itself, it may still have a subagent at work beside it.
    if (!st || now - st.mtimeMs > 4 * RECENT_MS) return null;
    const meta = await json(path.join(grok, t.id, 'meta.json'));
    if (meta && meta.isArchived) return null;
    const cwd = await cwdOf(t, meta);
    // Another project's: counted, never read.
    if (inScope && !inScope(cwd)) return now - st.mtimeMs > RECENT_MS ? null : { hidden: true };
    const agents = await agentsOf(t, now);
    const last = Math.max(st.mtimeMs, ...agents.map((a) => a.lastActivityAt));
    if (now - last > RECENT_MS) return null;
    const info = await read(t.file, st);
    if (!info.known) return { unreadable: true };
    let status = statusOf(info.end, now - st.mtimeMs);
    if (status === 'idle' && agents.some((a) => a.running)) status = 'busy';
    return {
      sessionId: 'cursor-' + t.id,
      native: t.id,
      cwd,
      open: info.end === 'open' || info.end === 'text',
      file: t.file,
      tool: meta ? 'Grok Build' : 'Cursor',
      title: one((meta && meta.title) || info.lastPrompt, 80),
      project: base(cwd) || (/^\d+$/.test(t.slug) ? '' : t.slug.split('-').pop()),
      status,
      waiting: status === 'waiting',
      question: info.ask && info.ask.questions[0] ? info.ask.questions[0].question : '',
      ask: info.ask,
      activity: status === 'busy' ? info.recent[0] || null : null,
      recent: info.recent,
      tasks: info.tasks,
      lastPrompt: info.lastPrompt,
      startedAt: num(meta && meta.createdAtMs) || st.birthtimeMs,
      lastActivityAt: last,
      agents,
    };
  }

  return {
    id: 'cursor',
    async sessions(now, inScope) {
      await scan(now);
      const all = (await Promise.all(found.map((t) => sessionOf(t, now, inScope).catch(() => ({ unreadable: true }))))).filter(Boolean);
      const read = all.filter((s) => s.sessionId);
      const flags = await flagsOf(read.map((s) => s.native)); // held to UUID_RE by scan()
      const list = read.filter((s) => !(flags.get(s.native) || {}).archived);
      for (const s of list) {
        if (s.status === 'waiting' || !s.open || !(flags.get(s.native) || {}).blocked) continue;
        Object.assign(s, { status: 'waiting', waiting: true, waitingFor: 'permission', activity: s.recent[0] || null });
      }
      if (!read.length && all.some((s) => s.unreadable)) throw new Error('unknown transcript format');
      return { list, hidden: all.filter((s) => s.hidden).length };
    },
    name(sessions) {
      const tools = [...new Set(sessions.map((s) => s.tool))].sort().reverse();
      return tools.length === 1 ? tools[0] : 'Grok · Cursor';
    },
    async turns(s) {
      const st = await stat(s.file);
      return st ? (await read(s.file, st)).turns : [];
    },
  };
}

// ---- OpenCode -------------------------------------------------------------------

// node:sqlite where the editor's Node has it, the sqlite3 command elsewhere.
// Both open the file read-only.
async function query(db, sql) {
  let sqlite = null;
  try {
    sqlite = require('node:sqlite');
  } catch (e) {
    /* older editor: use the command */
  }
  if (sqlite && sqlite.DatabaseSync) {
    const h = new sqlite.DatabaseSync(db, { readOnly: true });
    try {
      return h.prepare(sql).all();
    } finally {
      h.close();
    }
  }
  return new Promise((resolve, reject) => {
    execFile('sqlite3', ['-readonly', '-json', db, sql], { timeout: 5000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, out) => {
      if (err) return reject(err);
      try {
        resolve(out.trim() ? JSON.parse(out) : []);
      } catch (e) {
        reject(e);
      }
    });
  });
}

const parse = (s) => {
  try {
    return JSON.parse(s);
  } catch (e) {
    return null; // cut short by the query, or not an object: the verb is enough
  }
};

// Pure: OpenCode's rows into sessions. rows: { sessions, messages, tools, todos }.
function fromOpencode(rows, now) {
  const by = (l, k) => {
    const m = new Map();
    for (const r of l) m.set(r[k], (m.get(r[k]) || []).concat(r));
    return m;
  };
  const messages = by(rows.messages, 'session_id');
  const tools = by(rows.tools, 'session_id');
  const todos = by(rows.todos, 'session_id');
  const read = (s) => {
    const m = (messages.get(s.id) || [])[0];
    const calls = tools.get(s.id) || []; // newest first
    const last = Math.max(num(s.time_updated), ...calls.map((c) => num(c.time_updated)));
    const asking = calls[0] && calls[0].tool === 'question' && calls[0].status === 'running' ? calls[0] : null;
    let end = 'ended';
    if (m && !m.error) {
      if (asking) end = 'ask';
      else if (m.role === 'user' || !m.completed) end = 'open';
      else if (m.finish === 'tool-calls') end = 'text';
    }
    const recent = calls.slice(0, 8).map((c) => activityOf(c.tool, parse(c.input)));
    return { m, last, recent, status: statusOf(end, now - last), ask: end === 'ask' ? askOf(asking.id, parse(asking.input)) : null };
  };
  const kids = by(rows.sessions.filter((s) => s.parent_id), 'parent_id');
  return rows.sessions
    .filter((s) => !s.parent_id && OC_ID_RE.test(s.id))
    .map((s) => {
      const r = read(s);
      const agents = (kids.get(s.id) || []).map((k) => {
        const x = read(k);
        return {
          id: k.id, parentId: '', depth: 1, agentType: (x.m && x.m.agent) || 'agent', description: one(k.title, 120),
          running: x.status === 'busy', activity: x.recent[0] || null, startedAt: num(k.time_created), lastActivityAt: x.last,
        };
      });
      const status = r.status === 'idle' && agents.some((a) => a.running) ? 'busy' : r.status;
      return {
        sessionId: 'opencode-' + s.id,
        native: s.id,
        cwd: s.directory,
        tool: 'OpenCode',
        title: one(s.title, 80),
        project: base(s.directory),
        status,
        waiting: status === 'waiting',
        question: r.ask && r.ask.questions[0] ? r.ask.questions[0].question : '',
        ask: r.ask,
        activity: status === 'busy' ? r.recent[0] || null : null,
        recent: r.recent,
        tasks: countTodos(todos.get(s.id) || []),
        model: one(r.m && r.m.model, 40),
        startedAt: num(s.time_created),
        lastActivityAt: Math.max(r.last, ...agents.map((a) => a.lastActivityAt)),
        agents,
      };
    });
}

function opencodeReader(home, env) {
  const db = path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'opencode', 'opencode.db');
  let sig = '';
  let rows = null;

  async function load(now, inScope) {
    const since = Math.floor(now - RECENT_MS);
    const all = (
      await query(db, `select id, parent_id, directory, title, time_created, time_updated from session where time_archived is null and time_updated > ${since} order by time_updated desc limit 60`)
    ).filter((s) => OC_ID_RE.test(s.id));
    const sessions = inScope ? all.filter((s) => inScope(s.directory)) : all;
    const hidden = all.filter((s) => !s.parent_id && !sessions.includes(s)).length;
    if (!sessions.length) return { hidden, sessions, messages: [], tools: [], todos: [] };
    const ids = sessions.map((s) => `'${s.id}'`).join(','); // held to OC_ID_RE above
    // Rank on ids first: `data` can hold a whole file, and only the last few count.
    const newest = (table, n) =>
      `(select id from (select id, row_number() over (partition by session_id order by time_created desc, id desc) as n from ${table} where session_id in (${ids})) where n <= ${n})`;
    return {
      hidden,
      sessions,
      messages: await query(
        db,
        `select session_id, json_extract(data,'$.role') as role, json_extract(data,'$.finish') as finish, json_extract(data,'$.time.completed') as completed, ` +
          `json_extract(data,'$.error.name') as error, json_extract(data,'$.modelID') as model, json_extract(data,'$.agent') as agent from message where id in ${newest('message', 1)}`
      ),
      tools: await query(
        db,
        `select id, session_id, time_updated, json_extract(data,'$.tool') as tool, json_extract(data,'$.state.status') as status, ` +
          `case when length(json_extract(data,'$.state.input')) < 20000 then json_extract(data,'$.state.input') ` +
          `else json_object('filePath', json_extract(data,'$.state.input.filePath'), 'command', substr(json_extract(data,'$.state.input.command'),1,200)) end as input ` +
          `from part where json_extract(data,'$.type') = 'tool' and id in ${newest('part', 40)} order by time_created desc, id desc`
      ),
      todos: await query(db, `select session_id, content, status from todo where session_id in (${ids}) order by position`),
    };
  }

  return {
    id: 'opencode',
    async sessions(now, inScope, scopeKey) {
      const files = (await Promise.all([stat(db), stat(db + '-wal')])).filter(Boolean);
      // Not touched lately: nobody is in, and there is no reason to open it.
      if (!files.length || files.every((f) => now - f.mtimeMs > RECENT_MS)) return { list: [], hidden: 0 };
      const next = files.map((f) => f.mtimeMs + ':' + f.size).join('|') + '|' + (scopeKey || '');
      if (next !== sig || !rows) {
        rows = await load(now, inScope);
        sig = next;
      }
      return { list: fromOpencode(rows, now).filter((s) => now - s.lastActivityAt <= RECENT_MS), hidden: rows.hidden };
    },
    name: () => 'OpenCode',
    async turns(s) {
      if (!OC_ID_RE.test(s.native)) return [];
      const texts = await query(
        db,
        `select json_extract(m.data,'$.role') as role, substr(json_extract(p.data,'$.text'),1,${TURN_MAX}) as text from part p join message m on m.id = p.message_id ` +
          `where p.session_id = '${s.native}' and json_extract(p.data,'$.type') = 'text' and coalesce(json_extract(p.data,'$.synthetic'),0) = 0 order by p.time_created desc, p.id desc limit 40`
      );
      const turns = [];
      const failed = await query(db, `select json_extract(data,'$.error.name') as name, json_extract(data,'$.error.data.message') as why from message where session_id = '${s.native}' order by time_created desc, id desc limit 1`);
      for (const x of texts.reverse()) addTurn(turns, x.role === 'user' ? 'you' : 'claude', String(x.text || '').trim());
      // A turn that failed says nothing in the chat: say why it is silent.
      const f = failed[0];
      if (f && f.name && f.name !== 'MessageAbortedError') turns.push({ who: 'claude', text: '⚠ ' + one(f.why || f.name, 600), at: 0 });
      return turns.slice(-24);
    },
    // The model most used lately, for whoever is hired next. Not simply the last
    // one: that may have been a one-off that is no longer installed.
    async lastModel() {
      const [m] = await query(
        db,
        `select providerID, modelID from (select json_extract(data,'$.providerID') as providerID, json_extract(data,'$.modelID') as modelID, time_created as at from message where json_extract(data,'$.role') = 'assistant' ` +
          `and json_extract(data,'$.finish') is not null and json_extract(data,'$.error') is null order by time_created desc limit 300) group by 1, 2 order by count(*) desc, max(at) desc limit 1`
      ).catch(() => []);
      return m && m.providerID && m.modelID ? { providerID: m.providerID, modelID: m.modelID } : null;
    },
  };
}

// ---- together -------------------------------------------------------------------

function create(opts) {
  const o = opts || {};
  const home = o.home || os.homedir();
  const readers = o.readers || [cursorReader(home, o.env || process.env), opencodeReader(home, o.env || process.env)];
  let known = new Map(); // session id -> { reader, session }: the only ones that can be asked about

  // One squad per tool that has someone in, or that could not be read. `inScope`
  // answers whether a folder belongs to what this window shows (null: everything
  // does), and `scopeKey` changes whenever its answers might.
  async function collect(now, inScope, scopeKey) {
    const next = new Map();
    const squads = await Promise.all(
      readers.map(async (r) => {
        try {
          const { list: all, hidden } = await r.sessions(now, inScope || null, scopeKey);
          all.sort((a, b) => b.lastActivityAt - a.lastActivityAt);
          const shown = all.slice(0, MAX_DESKS);
          for (const s of shown) next.set(s.sessionId, { reader: r, session: s });
          return { id: r.id, name: r.name(shown), error: false, hidden, more: all.length - shown.length, sessions: shown };
        } catch (e) {
          return { id: r.id, name: r.name([]), error: true, hidden: 0, more: 0, sessions: [] };
        }
      })
    );
    known = next;
    return squads.filter((s) => s.error || s.sessions.length || s.hidden);
  }

  async function conversation(id) {
    const k = known.get(id);
    return k ? k.reader.turns(k.session) : null;
  }
  // The session behind an id on screen, with what is needed to act on it.
  const find = (id) => (known.get(id) || {}).session || null;
  async function lastModel(id) {
    const r = readers.find((x) => x.id === id);
    return r && r.lastModel ? r.lastModel() : null;
  }
  return { collect, conversation, find, lastModel };
}

module.exports = { create, parseTranscript, statusOf, activityOf, typedText, fromOpencode, folderOf, RECENT_MS, BUSY_MS, MAX_DESKS };
