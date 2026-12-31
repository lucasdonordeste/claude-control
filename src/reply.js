// Answering Claude from the Agent Office: turning "the user picked option 2" or
// "the user typed this" into the keys Claude Code's own menus expect.
//
// Everything here is pure except `tmux`, the thin runner at the bottom. The
// menus are Claude Code's: options are numbered, a digit picks (single choice)
// or toggles (multi choice), the last number is always "type something else",
// and a call with several questions ends on a Submit tab. Enter is never sent
// blind — some dialogs (folder trust) default to "No, exit".
const { execFile } = require('node:child_process');

const MAX_TEXT = 8000;
const TMUX_TARGET_RE = /^(.+):(@\d+)\.(%\d+)$/;

// Pure: text a terminal can take. Control characters would be read as keys —
// an escape sequence inside a pasted note could close the menu or worse.
function cleanText(s) {
  return String(s == null ? '' : s)
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
    .trim()
    .slice(0, MAX_TEXT);
}
const raw = (v) => ({ raw: v });
const key = (v) => ({ key: v });
// Bracketed paste: newlines stay newlines instead of submitting line by line.
const paste = (text) => raw('\x1b[200~' + text + '\x1b[201~');

// Pure: the steps that type a message at the prompt.
function saySteps(text) {
  const t = cleanText(text);
  return t ? [paste(t), key('Enter')] : null;
}

// Pure: the steps that answer an AskUserQuestion call, or null when the answers
// do not fit it. `answers[i]` is { picks: [0-based option], text }.
function answerSteps(questions, answers) {
  const qs = Array.isArray(questions) ? questions : [];
  const as = Array.isArray(answers) ? answers : [];
  if (!qs.length || as.length !== qs.length) return null;
  const steps = [];
  for (let i = 0; i < qs.length; i++) {
    const n = (qs[i].options || []).length;
    const a = as[i] || {};
    const text = cleanText(a.text);
    const picks = [...new Set(Array.isArray(a.picks) ? a.picks : [])];
    if (!n || n > 8 || picks.some((p) => !Number.isInteger(p) || p < 0 || p >= n)) return null;
    if (text) {
      // Free text only on a lone single-choice question: the one shape where
      // "type something else" is known to submit on Enter.
      if (qs.length > 1 || qs[i].multi || picks.length) return null;
      steps.push(raw(String(n + 1)), paste(text), key('Enter'));
    } else if (qs[i].multi) {
      if (!picks.length) return null;
      for (const p of picks.sort((x, y) => x - y)) steps.push(raw(String(p + 1)));
      steps.push(key('Right'));
      if (qs.length === 1) steps.push(key('Enter')); // on the Submit row
    } else {
      if (picks.length !== 1) return null;
      steps.push(raw(String(picks[0] + 1)));
    }
  }
  if (qs.length > 1) steps.push(raw('1')); // "Submit answers"
  return steps;
}

const RULE_RE = /^[\s]*[─▔━]{10,}/;
const OPTION_RE = /^\s*(❯)?\s*(\d)\.\s+(?:\[[ ✔x]\]\s*)?(\S.*)$/;
const TEXT_OPTION_RE = /^(type something|tell claude)/i;

// Pure: the menu on a captured screen — what it says and its numbered options —
// or null when the pane is not showing one. This is how permission prompts and
// plan approvals, which never reach the transcript, can be answered at all.
function parseMenu(screen) {
  const lines = String(screen || '').split('\n').map((l) => l.replace(/\s+$/, ''));
  let foot = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/esc to cancel/i.test(lines[i])) {
      foot = i;
      break;
    }
  }
  if (foot < 0) return null;
  const options = [];
  let first = -1;
  let cursor = false;
  for (let i = foot - 1; i >= 0; i--) {
    if (RULE_RE.test(lines[i])) break;
    const m = OPTION_RE.exec(lines[i]);
    if (!m) continue;
    options.unshift({ n: Number(m[2]), label: m[3].trim() });
    if (m[1]) cursor = true;
    first = i;
    if (m[2] === '1') break;
  }
  if (!cursor || !options.length || options.some((o, i) => o.n !== i + 1)) return null;
  let top = first;
  while (top > 0 && !RULE_RE.test(lines[top - 1])) top--;
  const read = (from, to) =>
    lines.slice(from, to).filter((l) => l.trim() && !/^[\s╌]+$/.test(l)).map((l) => l.replace(/^[\s│]+|[\s│]+$/g, ''));
  let body = read(top, first);
  // A plan sits between two rules: the question alone is not what is approved.
  if (body.length <= 1) {
    let up = top - 1;
    while (up > 0 && RULE_RE.test(lines[up])) up--;
    let start = up;
    while (start > 0 && !RULE_RE.test(lines[start - 1])) start--;
    body = read(start, up + 1).concat(body);
  }
  return {
    body: body.join('\n').slice(0, 6000),
    options: options.map((o) => ({ ...o, text: TEXT_OPTION_RE.test(o.label) })),
  };
}

const squash = (s) => String(s || '').replace(/\s+/g, '');
// Pure: is this question the one on screen? Compared without whitespace, since
// the terminal wraps it wherever it likes.
function showsQuestion(screen, question) {
  const q = squash(question).slice(0, 60);
  return !!q && squash(screen).includes(q);
}
const sameMenu = (a, b) =>
  !!a && !!b && squash(a.body) === squash(b.body) &&
  JSON.stringify(a.options.map((o) => o.label)) === JSON.stringify(b.options.map((o) => o.label));

// Pure: the steps that choose option `n` of a parsed menu.
function menuSteps(menu, n, text) {
  const o = menu && menu.options.find((x) => x.n === n);
  if (!o) return null;
  if (!o.text) return [raw(String(n))];
  const t = cleanText(text);
  return t ? [raw(String(n)), paste(t), key('Enter')] : null;
}

// Pure: is `pid` the process `top` or one of its descendants? `parents` maps
// pid -> ppid. Guards against typing into a shell Claude has already left.
function descends(pid, top, parents) {
  let p = Number(pid);
  const t = Number(top);
  if (!(p > 0) || !(t > 0)) return false;
  for (let i = 0; i < 40 && p > 1; i++) {
    if (p === t) return true;
    p = parents.get(p) || 0;
  }
  return false;
}
function parseParents(out) {
  const map = new Map();
  for (const l of String(out || '').split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)/.exec(l);
    if (m) map.set(Number(m[1]), Number(m[2]));
  }
  return map;
}

// ---- runners ------------------------------------------------------------------
const run = (bin, args) =>
  new Promise((resolve, reject) =>
    execFile(bin, args, { timeout: 4000, maxBuffer: 4 * 1024 * 1024 }, (e, out) => (e ? reject(e) : resolve(String(out))))
  );
function processParents() {
  if (process.platform === 'win32') return Promise.resolve(new Map());
  return run('ps', ['-axo', 'pid=,ppid=']).then(parseParents, () => new Map());
}
// An editor started from the Dock has no Homebrew on its PATH.
const TMUX_BINS = ['tmux', '/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'];
async function tmuxRun(args) {
  let last;
  for (const bin of TMUX_BINS) {
    try {
      return await run(bin, args);
    } catch (e) {
      last = e;
      if (e.code !== 'ENOENT') throw e;
    }
  }
  throw last;
}
const tmux = {
  pane(target) {
    const m = TMUX_TARGET_RE.exec(String(target || ''));
    return m ? m[3] : '';
  },
  capture: (pane) => tmuxRun(['capture-pane', '-p', '-t', pane]),
  async panePid(pane) {
    return Number((await tmuxRun(['display-message', '-p', '-t', pane, '#{pane_pid}'])).trim()) || 0;
  },
  send: (pane, step) =>
    tmuxRun(step.key ? ['send-keys', '-t', pane, step.key] : ['send-keys', '-t', pane, '-l', '--', step.raw]),
};

module.exports = {
  cleanText, saySteps, answerSteps, parseMenu, showsQuestion, sameMenu, menuSteps, descends, parseParents, processParents, tmux,
};
