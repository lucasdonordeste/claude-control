// The bookshelf of the Agent Office: every memory Claude keeps, by project.
//
// Auto memory lives in ~/.claude/projects/<encoded cwd>/memory/*.md — one fact a
// file, with a name, a description and a type in its frontmatter; MEMORY.md is
// the index Claude loads each session.
const fs = require('node:fs');
const path = require('node:path');
const { CLAUDE_DIR } = require('./settings');

const MAX_FILES = 900;
const PER_PROJECT = 120;
const HEAD_BYTES = 2048;

const unquote = (s) => s.replace(/^(["'])(.*)\1$/, '$2').trim();

// Pure: what a memory file says about itself.
function parseMemory(text, file) {
  const base = path.basename(file, '.md');
  const out = { name: base.replace(/[-_]+/g, ' '), description: '', type: '' };
  const src = String(text || '');
  const fm = /^---\r?\n([\s\S]*?)(?:\r?\n---|$)/.exec(src);
  if (fm) {
    for (const line of fm[1].split(/\r?\n/)) {
      const m = /^\s*(name|description|type):\s*(.+)$/.exec(line);
      if (!m) continue;
      const v = unquote(m[2]);
      if (m[1] === 'name') out.name = (/\s/.test(v) ? v : v.replace(/[-_]+/g, ' ')).slice(0, 90);
      else out[m[1]] = v.slice(0, m[1] === 'type' ? 20 : 240);
    }
  }
  if (!out.description) {
    const body = (fm ? src.slice(fm[0].length) : src).split('\n').map((l) => l.trim());
    out.description = (body.find((l) => l && !/^[#-]{1,6}/.test(l)) || '').slice(0, 240);
  }
  return out;
}

function head(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    return buf.toString('utf8', 0, fs.readSync(fd, buf, 0, HEAD_BYTES, 0));
  } finally {
    fs.closeSync(fd);
  }
}

// [{ project, here, items: [{ file, name, description, type, at }] }], with the
// projects of `cwds` (what is open or running now) first — or, with `only`,
// nothing but those: the other projects' folders are not even opened.
function shelves(cwds, opts) {
  const root = (opts && opts.dir) || path.join(CLAUDE_DIR, 'projects');
  const enc = new Map((cwds || []).filter(Boolean).map((c) => [String(c).replace(/[^a-zA-Z0-9]/g, '-'), path.basename(c)]));
  let dirs;
  try {
    dirs = fs.readdirSync(root);
  } catch (e) {
    return [];
  }
  const out = [];
  let left = MAX_FILES;
  const seen = new Set(); // two project dirs can link to one memory folder
  if (opts && opts.only) dirs = dirs.filter((d) => enc.has(d));
  dirs.sort((a, b) => (enc.has(b) ? 1 : 0) - (enc.has(a) ? 1 : 0));
  for (const d of dirs) {
    if (left <= 0) break;
    const dir = path.join(root, d, 'memory');
    let files;
    try {
      const real = fs.realpathSync(dir);
      if (seen.has(real)) continue;
      seen.add(real);
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.md') && f !== 'MEMORY.md');
    } catch (e) {
      continue;
    }
    const items = [];
    const stats = [];
    for (const f of files) {
      try {
        const st = fs.lstatSync(path.join(dir, f));
        if (st.isFile()) stats.push({ file: path.join(dir, f), at: st.mtimeMs });
      } catch (e) {
        /* removed while listing */
      }
    }
    // Newest first, and only those are opened: a project can keep hundreds.
    stats.sort((a, b) => b.at - a.at);
    for (const { file, at } of stats.slice(0, Math.min(left, PER_PROJECT))) {
      try {
        items.push({ file, ...parseMemory(head(file), file), at });
      } catch (e) {
        /* unreadable: skip that one book */
      }
    }
    if (!items.length) continue;
    left -= items.length;
    // Without a live cwd, the directory name is all there is: its last words.
    const project = enc.get(d) || d.split('-').filter(Boolean).slice(-2).join('-') || d;
    out.push({ project, here: enc.has(d), items, more: stats.length - items.length });
  }
  return out.sort((a, b) => (b.here ? 1 : 0) - (a.here ? 1 : 0) || b.items[0].at - a.items[0].at);
}

module.exports = { shelves, parseMemory };
