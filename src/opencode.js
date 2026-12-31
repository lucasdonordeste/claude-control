'use strict';

// Working with OpenCode, as opposed to watching it (src/guests.js): messages,
// answers, permissions, new sessions, stopping and archiving.
//
// All of it goes through OpenCode's own local server (`opencode serve`), started
// the first time something is asked of it and stopped with the window. It
// listens on 127.0.0.1 only, behind a password made up for that one run.
//
// The server only knows the turns it is running itself: a session in the middle
// of a turn in someone's terminal can be watched, not driven, from here.
const { spawn, execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const ID_RE = /^ses_[A-Za-z0-9]{8,64}$/;
const URL_RE = /http:\/\/127\.0\.0\.1:(\d+)/;
const ARGS = ['serve', '--hostname', '127.0.0.1', '--port', '0'];
const OURS = new RegExp(ARGS.join(' ') + '$');
const START_MS = 45 * 1000; // the first run migrates its database

// An editor started from the Dock has a bare PATH.
const DIRS = [path.join(os.homedir(), '.opencode', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), '.bun', 'bin')];
const widePath = (env) => [env.PATH || env.Path || '', ...DIRS].filter(Boolean).join(path.delimiter);

// Pure: what a new session may do, from the office's own three choices. '' leaves
// the user's configuration alone.
function rulesFor(perm) {
  const rule = (permission, action) => ({ permission, pattern: '*', action });
  if (perm === 'manual') return [rule('edit', 'ask'), rule('bash', 'ask'), rule('webfetch', 'ask')];
  if (perm === 'acceptEdits') return [rule('edit', 'allow'), rule('bash', 'ask'), rule('webfetch', 'ask')];
  return null;
}

// Pure: a pending permission as the menu the office already draws.
function menuOf(p) {
  const meta = (p && p.metadata) || {};
  const what = [meta.command, meta.filepath, meta.url].find((v) => typeof v === 'string' && v) || (p.patterns || []).join('\n');
  const always = (p.always || []).join(', ');
  const options = [{ n: 1, label: 'Yes', text: false }];
  if (always) options.push({ n: 2, label: `Yes, and always allow ${always}`.slice(0, 200), text: false });
  options.push({ n: options.length + 1, label: 'No', text: false });
  return { id: String(p.id), body: `${p.permission}\n${what}${meta.diff ? '\n' + String(meta.diff) : ''}`.slice(0, 6000), options };
}
const replyOf = (menu, n) => {
  const o = menu.options.find((x) => x.n === n);
  return !o ? '' : o.label === 'Yes' ? 'once' : o.label === 'No' ? 'reject' : 'always';
};

// Pure: a pending question in the shape the office draws.
function askOf(q) {
  return {
    id: String(q.id),
    tool: 'AskUserQuestion',
    plan: '',
    questions: (q.questions || []).slice(0, 8).map((x) => ({
      header: String(x.header || ''), question: String(x.question || ''), multi: !!x.multiple,
      options: (x.options || []).slice(0, 12).map((o) => ({ label: String(o.label || ''), description: String(o.description || '') })),
    })),
  };
}

// Pure: the office's answers ({ picks, text } per question) as OpenCode wants
// them: the labels chosen, or null when they do not fit the question.
function answersFor(ask, answers) {
  if (!Array.isArray(answers) || answers.length !== ask.questions.length) return null;
  const out = [];
  for (let i = 0; i < answers.length; i++) {
    const { options, multi } = ask.questions[i];
    const a = answers[i] || {};
    const text = String(a.text || '').trim();
    const picks = [...new Set(Array.isArray(a.picks) ? a.picks : [])];
    if (picks.some((p) => !Number.isInteger(p) || p < 0 || p >= options.length)) return null;
    if (text) out.push([text]);
    else if (!picks.length || (!multi && picks.length > 1)) return null;
    else out.push(picks.map((p) => options[p].label));
  }
  return out;
}

// Pure: puts what our server is waiting for on the sessions it belongs to. A
// subagent's request is its parent's to show.
function overlay(sessions, doing) {
  if (!doing) return sessions;
  const mine = (s, id) => s.native === id || s.agents.some((a) => a.id === id);
  for (const s of sessions) {
    const p = doing.permissions.find((x) => mine(s, x.sessionID));
    const q = p ? null : doing.questions.find((x) => mine(s, x.sessionID));
    if (p) Object.assign(s, { status: 'waiting', waiting: true, waitingFor: 'permission', ask: null, question: '', menu: menuOf(p), activity: s.recent[0] || null });
    else if (q) {
      const ask = askOf(q);
      Object.assign(s, { status: 'waiting', waiting: true, ask, request: q.id, question: ask.questions[0] ? ask.questions[0].question : '' });
    } else if (doing.running.has(s.native) && s.status === 'idle') s.status = 'busy';
  }
  return sessions;
}

const exists = (f) => {
  try {
    return fs.statSync(f).isFile();
  } catch (e) {
    return false;
  }
};
const installed = (env) => widePath(env || process.env).split(path.delimiter).some((d) => exists(path.join(d, process.platform === 'win32' ? 'opencode.exe' : 'opencode')));

function create(opts) {
  const o = opts || {};
  const env = o.env || process.env;
  let server = null; // { child, port, pass }
  let starting = null;
  let booting = null; // the last process started, ready or not
  const dirs = new Map(); // folder -> true: the ones this server has worked in

  function start() {
    if (server) return Promise.resolve(server);
    if (starting) return starting;
    starting = new Promise((resolve, reject) => {
      const pass = crypto.randomBytes(24).toString('hex');
      const child = (booting = spawn(o.bin || 'opencode', ARGS, {
        cwd: o.cwd || os.homedir(), env: { ...env, PATH: widePath(env), OPENCODE_SERVER_PASSWORD: pass, OPENCODE_SERVER_USERNAME: 'opencode' },
        stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
      }));
      const timer = setTimeout(() => (child.kill(), reject(new Error('timeout'))), START_MS);
      let out = '';
      child.stdout.on('data', (d) => {
        if (server) return;
        out = (out + d).slice(-4000);
        const m = URL_RE.exec(out);
        if (!m) return;
        clearTimeout(timer);
        server = { child, port: Number(m[1]), pass };
        resolve(server);
      });
      child.on('error', (e) => (clearTimeout(timer), reject(e)));
      child.on('exit', () => {
        clearTimeout(timer);
        if (server && server.child === child) server = null;
        reject(new Error('exited'));
      });
    });
    starting.then(() => (starting = null), () => (starting = null));
    return starting;
  }

  function call(method, url, dir, body) {
    return new Promise((resolve, reject) => {
      const data = body === undefined ? null : JSON.stringify(body);
      const req = http.request(
        {
          host: '127.0.0.1', port: server.port, method, path: `${url}?directory=${encodeURIComponent(dir)}`, auth: 'opencode:' + server.pass, timeout: 20000,
          headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {},
        },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (d) => (text += d));
          res.on('error', reject);
          res.on('end', () => {
            if (res.statusCode >= 300) return reject(new Error(`OpenCode: ${res.statusCode}`));
            try {
              resolve(text ? JSON.parse(text) : null);
            } catch (e) {
              reject(e);
            }
          });
        }
      );
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
      req.end(data);
    });
  }
  async function ask(method, url, dir, body) {
    await start();
    dirs.set(dir, true);
    return call(method, url, dir, body);
  }
  const valid = (id) => {
    if (!ID_RE.test(String(id))) throw new Error('Invalid session id');
    return id;
  };

  // What this server is doing: { running: Set, permissions: [], questions: [] }.
  // Never starts it, and only asks about folders it has already worked in.
  async function pending() {
    const out = { running: new Set(), permissions: [], questions: [] };
    if (!server) return out;
    await Promise.all(
      [...dirs.keys()].map(async (dir) => {
        const [st, ps, qs] = await Promise.all([call('GET', '/session/status', dir), call('GET', '/permission', dir), call('GET', '/question', dir)]);
        for (const [id, s] of Object.entries(st || {})) if (s && s.type !== 'idle') out.running.add(id);
        for (const p of ps || []) out.permissions.push({ ...p, dir });
        for (const q of qs || []) out.questions.push({ ...q, dir });
      })
    );
    return out;
  }

  return {
    pending,
    pid: () => (server ? server.child.pid : 0),
    say: (id, dir, text) => ask('POST', `/session/${valid(id)}/prompt_async`, dir, { parts: [{ type: 'text', text }] }),
    permit: (p, reply) => ask('POST', `/permission/${encodeURIComponent(p.id)}/reply`, p.dir, { reply }),
    answer: (q, answers) => ask('POST', `/question/${encodeURIComponent(q.id)}/reply`, q.dir, { answers }),
    stop: (id, dir) => ask('POST', `/session/${valid(id)}/abort`, dir),
    archive: (id, dir) => ask('PATCH', `/session/${valid(id)}`, dir, { time: { archived: Date.now() } }),
    async hire({ dir, name, task, perm, model }) {
      const rules = rulesFor(perm);
      const s = await ask('POST', '/session', dir, { ...(name ? { title: name } : {}), ...(rules ? { permission: rules } : {}) });
      if (task) await ask('POST', `/session/${valid(s.id)}/prompt_async`, dir, { parts: [{ type: 'text', text: task }], ...(perm === 'plan' ? { agent: 'plan' } : {}), ...(model ? { model } : {}) });
      return s.id;
    },
    dispose() {
      if (booting) booting.kill();
      server = null;
    },
  };
}

// ---- whose terminal is still open ----------------------------------------------

const run = (bin, args) =>
  new Promise((resolve, reject) => execFile(bin, args, { timeout: 4000, maxBuffer: 4 * 1024 * 1024 }, (e, out) => (out ? resolve(String(out)) : reject(e || new Error('empty')))));

// Pure: `ps -axo pid=,command=` -> the OpenCodes someone is sitting at. `serves`
// is true when one of them serves clients we cannot see (a desktop or web app).
function parseProcs(text, own) {
  const pids = [];
  let serves = false;
  for (const l of String(text || '').split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(l);
    if (!m || Number(m[1]) === own) continue;
    if (/^\/.*OpenCode\.app\/Contents\/MacOS\/|^\S*opencode-desktop/i.test(m[2])) {
      serves = true;
      continue;
    }
    const words = m[2].split(/\s+/);
    // A launcher script (node …/opencode) or the program itself.
    const is = (w) => /(^|[\\/])\.?opencode(\.exe)?$/i.test(w || '');
    const i = is(words[0]) ? 0 : /(^|[\\/])(node|bun|deno)$/.test(words[0]) && is(words[1]) ? 1 : -1;
    if (i < 0) continue;
    if (OURS.test(m[2])) continue; // another window of this extension
    if (/^(serve|web|acp|attach)$/.test(words[i + 1] || '')) serves = true;
    else pids.push(Number(m[1]));
  }
  return { pids, serves };
}
// Pure: `lsof -a -d cwd -Fpn` -> pid -> folder.
function parseCwds(text) {
  const out = new Map();
  let pid = 0;
  for (const l of String(text || '').split('\n')) {
    if (l[0] === 'p') pid = Number(l.slice(1));
    else if (l[0] === 'n' && pid) out.set(pid, l.slice(1));
  }
  return out;
}
// The folders with an OpenCode open in them, one entry per terminal; null when
// that cannot be known, and then nobody is sent home for it.
async function openFolders(own) {
  if (process.platform === 'win32') return null;
  try {
    const { pids, serves } = parseProcs(await run('ps', ['-axo', 'pid=,command=']), own);
    if (serves) return null;
    if (!pids.length) return [];
    const cwds = parseCwds(await run('lsof', ['-a', '-d', 'cwd', '-p', pids.join(','), '-Fpn']));
    // A launcher and its child share a folder and a terminal: count them once.
    const parents = new Map((await run('ps', ['-o', 'pid=,ppid=', '-p', pids.join(',')])).split('\n').map((l) => l.trim().split(/\s+/).map(Number)));
    return pids.filter((p) => !pids.includes(parents.get(p))).map((p) => cwds.get(p)).filter(Boolean);
  } catch (e) {
    return null;
  }
}

// Pure: which sessions still have someone at them. A terminal shows one session
// at a time, so each one keeps the latest of its folder; whoever is working, or
// was hired from here (`ours`), stays regardless.
function stillOpen(sessions, folders, ours) {
  if (!folders) return sessions;
  const left = new Map();
  for (const f of folders) left.set(f, (left.get(f) || 0) + 1);
  return sessions
    .slice()
    .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
    .filter((s) => {
      const n = left.get(s.cwd) || 0;
      if (n) left.set(s.cwd, n - 1);
      return n > 0 || s.status !== 'idle' || ours.has(s.native);
    });
}

module.exports = { create, installed, overlay, rulesFor, menuOf, replyOf, askOf, answersFor, parseProcs, parseCwds, openFolders, stillOpen };
