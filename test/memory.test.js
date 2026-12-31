const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { shelves, parseMemory } = require('../src/memory');

test('parseMemory: frontmatter, nested type, and a body with none', () => {
  const m = parseMemory('---\nname: push-via-https\ndescription: "how to push"\nmetadata:\n  type: reference\n---\nbody', 'x.md');
  assert.deepEqual(m, { name: 'push via https', description: 'how to push', type: 'reference' });
  assert.deepEqual(parseMemory('# Title\n\nThe fact.', '/a/some_fact.md'), { name: 'some fact', description: 'The fact.', type: '' });
});

test('shelves: open projects first, index left out, linked folders once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-mem-'));
  const add = (p, f) => {
    fs.mkdirSync(path.join(dir, p, 'memory'), { recursive: true });
    fs.writeFileSync(path.join(dir, p, 'memory', f), 'x');
  };
  add('-w-other', 'a.md');
  add('-w-mine', 'b.md');
  add('-w-mine', 'MEMORY.md');
  fs.mkdirSync(path.join(dir, '-w-link'));
  fs.symlinkSync(path.join(dir, '-w-other', 'memory'), path.join(dir, '-w-link', 'memory'));
  const s = shelves(['/w/mine'], { dir });
  assert.equal(s.length, 2);
  assert.deepEqual([s[0].project, s[0].here, s[0].items.length], ['mine', true, 1]);
  assert.deepEqual(shelves([], { dir: path.join(dir, 'nope') }), []);
  fs.rmSync(dir, { recursive: true });
});

test('shelves: with `only`, other projects stay on their own shelves', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-mem-'));
  for (const d of ['-w-app', '-w-other']) {
    fs.mkdirSync(path.join(dir, d, 'memory'), { recursive: true });
    fs.writeFileSync(path.join(dir, d, 'memory', 'fact.md'), 'a fact');
  }
  assert.equal(shelves(['/w/app'], { dir }).length, 2);
  assert.deepEqual(shelves(['/w/app'], { dir, only: true }).map((s) => s.project), ['app']);
});
