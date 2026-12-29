const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const jobs = require('../src/jobs');

function tmpJobs(states) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-jobs-'));
  for (const [short, st, timeline] of states) {
    fs.mkdirSync(path.join(dir, short));
    fs.writeFileSync(path.join(dir, short, 'state.json'), typeof st === 'string' ? st : JSON.stringify(st));
    if (timeline) fs.writeFileSync(path.join(dir, short, 'timeline.jsonl'), timeline);
  }
  return dir;
}

const NOW = Date.parse('2026-12-29T12:00:00Z');
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();

test('never carries the provider credential out of state.json', () => {
  const j = jobs.parseState(
    { state: 'working', name: 'x', providerEnv: { CLAUDE_BG_SESSION_CREDENTIAL: 'sk-secret-value' }, cwd: '/a/b' },
    'abcd1234'
  );
  assert.ok(j);
  assert.ok(!JSON.stringify(j).includes('sk-secret-value'));
  assert.ok(!('providerEnv' in j));
});

test('rejects ids that could not be passed to the CLI safely', () => {
  assert.equal(jobs.parseState({ state: 'done' }, '../etc'), null);
  assert.equal(jobs.parseState({ state: 'done' }, 'a; rm -rf ~'), null);
  assert.equal(jobs.parseState(null, 'abcd1234'), null);
  assert.equal(jobs.parseState([], 'abcd1234'), null);
});

test('jobCommand builds only known verbs on shape-checked ids', () => {
  assert.equal(jobs.jobCommand('attach', 'abcd1234'), 'claude attach abcd1234');
  assert.throws(() => jobs.jobCommand('exec', 'abcd1234'));
  assert.throws(() => jobs.jobCommand('stop', 'abcd 1234'));
  assert.throws(() => jobs.jobCommand('stop', '$(whoami)'));
});

test('blocked first, then working, then recent done; stale done dropped', () => {
  const dir = tmpJobs([
    ['done0001', { state: 'done', name: 'old', updatedAt: iso(30 * 86400e3) }],
    ['done0002', { state: 'done', name: 'recent', updatedAt: iso(3600e3) }],
    ['work0001', { state: 'working', name: 'busy', updatedAt: iso(60e3) }],
    ['blok0001', { state: 'blocked', name: 'asks', needs: 'answer me', updatedAt: iso(600e3) }],
    ['bad00001', '{not json'],
  ]);
  const list = jobs.listJobs({ dir, now: NOW });
  assert.deepEqual(list.map((j) => j.short), ['blok0001', 'work0001', 'done0002']);
  assert.equal(list[0].blocked, true);
  assert.equal(list[0].needs, 'answer me');
});

test('timeline keeps the last entries and skips a torn first line', () => {
  const t = jobs.parseTimeline('ate":"x"}\n{"at":"2026-01-01T00:00:00Z","state":"working","detail":"a"}\n{"at":"2026-01-01T00:01:00Z","state":"blocked","detail":"b","text":"long"}\n');
  assert.deepEqual(t.map((e) => e.state), ['working', 'blocked']);
  assert.ok(!('text' in t[1]));
});

test('a missing jobs directory is an empty list, not an error', () => {
  assert.deepEqual(jobs.listJobs({ dir: path.join(os.tmpdir(), 'nope-' + Date.now()) }), []);
});
