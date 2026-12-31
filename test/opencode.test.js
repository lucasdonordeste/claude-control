'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const oc = require('../src/opencode');

const session = (o) => ({ native: 'ses_a', cwd: '/w', status: 'idle', waiting: false, ask: null, question: '', recent: [], agents: [], lastActivityAt: 1, ...o });
const permission = { id: 'per_1', sessionID: 'ses_a', permission: 'bash', patterns: ['npm test'], metadata: { command: 'npm test' }, always: ['npm *'] };
const question = { id: 'que_1', sessionID: 'ses_a', questions: [{ question: 'Which?', header: 'H', options: [{ label: 'A', description: '' }, { label: 'B', description: '' }], multiple: false }] };

test('a permission becomes a menu, and each choice maps back', () => {
  const m = oc.menuOf(permission);
  assert.deepEqual(m.options.map((o) => o.label), ['Yes', 'Yes, and always allow npm *', 'No']);
  assert.match(m.body, /bash\nnpm test/);
  assert.deepEqual([1, 2, 3, 9].map((n) => oc.replyOf(m, n)), ['once', 'always', 'reject', '']);
  const short = oc.menuOf({ ...permission, always: [] });
  assert.equal(oc.replyOf(short, 2), 'reject', 'without "always", 2 is No and never a wider yes');
});

test('answers: labels, free text, and nothing that does not fit the question', () => {
  const ask = oc.askOf(question);
  assert.deepEqual(oc.answersFor(ask, [{ picks: [1] }]), [['B']]);
  assert.deepEqual(oc.answersFor(ask, [{ picks: [], text: ' other ' }]), [['other']]);
  for (const bad of [[], [{ picks: [] }], [{ picks: [0, 1] }], [{ picks: [7] }], 'x']) assert.equal(oc.answersFor(ask, bad), null);
});

test('overlay: requests land on their session, a subagent\'s on its parent', () => {
  const none = { running: new Set(), permissions: [], questions: [] };
  const [a] = oc.overlay([session({ agents: [{ id: 'ses_kid' }] })], { ...none, permissions: [{ ...permission, sessionID: 'ses_kid' }] });
  assert.equal(a.status, 'waiting');
  assert.equal(a.menu.id, 'per_1');
  const [b] = oc.overlay([session()], { ...none, questions: [question] });
  assert.deepEqual([b.status, b.request, b.question], ['waiting', 'que_1', 'Which?']);
  const [c] = oc.overlay([session()], { ...none, running: new Set(['ses_a']) });
  assert.equal(c.status, 'busy');
  assert.equal(oc.overlay([session()], null)[0].status, 'idle');
});

test('parseProcs: terminals, launchers, servers, and not a word in passing', () => {
  const p = oc.parseProcs(' 10 opencode\n 11 node /opt/homebrew/bin/opencode -s ses_a\n 12 /opt/x/.opencode serve --port 0\n 13 grep opencode\n 14 vim opencode.json\n', 12);
  assert.deepEqual(p, { pids: [10, 11], serves: false });
  assert.equal(oc.parseProcs(' 12 opencode serve\n', 0).serves, true);
  assert.deepEqual(oc.parseProcs(' 12 opencode serve --hostname 127.0.0.1 --port 0\n', 0), { pids: [], serves: false }, 'another window of ours');
  assert.equal(oc.parseProcs(' 9 /Applications/OpenCode.app/Contents/MacOS/OpenCode\n', 0).serves, true);
  assert.equal(oc.parseProcs(' 9 zsh -c echo OpenCode.app/ opencode-desktop\n', 0).serves, false);
  assert.deepEqual([...oc.parseCwds('p10\nfcwd\nn/a\np11\nfcwd\nn/b c\n')], [[10, '/a'], [11, '/b c']]);
});

test('stillOpen: one session per terminal, plus whoever works or was hired here', () => {
  const l = [session({ native: 'old' }), session({ native: 'new', lastActivityAt: 5 }), session({ native: 'busy', status: 'busy', cwd: '/z' }), session({ native: 'ours', cwd: '/y' }), session({ native: 'closed', cwd: '/x' })];
  assert.deepEqual(oc.stillOpen(l, ['/w'], new Set(['ours'])).map((s) => s.native).sort(), ['busy', 'new', 'ours']);
  assert.equal(oc.stillOpen(l, null, new Set()).length, 5, 'unknown: nobody is sent home');
});

test('rulesFor: never a mode that skips the checks', () => {
  assert.equal(oc.rulesFor(''), null);
  assert.equal(oc.rulesFor('bypassPermissions'), null);
  assert.ok(oc.rulesFor('manual').every((r) => r.action === 'ask'));
  assert.equal(oc.rulesFor('acceptEdits').find((r) => r.permission === 'bash').action, 'ask');
});

test('an id that is not one never reaches the server', async () => {
  const c = oc.create({ bin: '/nonexistent/opencode' });
  assert.throws(() => c.say('../x', '/w', 'hi'), /Invalid/);
  await assert.rejects(c.hire({ dir: require('node:os').tmpdir() }), { code: 'ENOENT' });
  assert.deepEqual((await c.pending()).permissions, []);
});
