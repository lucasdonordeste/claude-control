const test = require('node:test');
const assert = require('node:assert');
const scene = require('../src/scene');

const live = {
  hidden: 2,
  blocked: 1,
  groups: [
    {
      name: 'proj',
      sessions: [
        {
          sessionId: 's1', title: 'One', project: 'proj', status: 'busy', tokens: 500, window: 1000,
          cwd: '/p', pid: 42, isWorkspace: true, lastPrompt: 'x'.repeat(500),
          tasks: { total: 4, done: 1, doing: 'step', items: [{ subject: 'secret plan' }] },
          agents: [{ id: 'a1', agentType: 'Explore', running: true, path: '/private/path.jsonl', tokens: 10 }],
        },
        { sessionId: 's2', status: 'idle', waiting: true, question: 'ok?', window: 0 },
        { title: 'no id' },
      ],
    },
  ],
  jobs: [{ short: 'abcd1234', name: 'bg', state: 'blocked', blocked: true, needs: 'help', cwd: '/secret' }],
};

test('reshapes live sessions into scene nodes', () => {
  const sc = scene.build(live, null, null, 1000);
  assert.equal(sc.sessions.length, 2, 'entries without a session id are dropped');
  const [a, b] = sc.sessions;
  assert.equal(a.pct, 50);
  assert.equal(a.group, 'proj');
  assert.equal(b.status, 'waiting', 'waiting outranks the registry status');
  assert.equal(b.pct, 0, 'no window means no gauge, not a division by zero');
  assert.equal(sc.totals.agents, 1);
  assert.equal(sc.totals.waiting, 1);
  assert.equal(sc.totals.hidden, 2);
  assert.equal(sc.jobs[0].short, 'abcd1234');
});

test('keeps the payload small: no task items, no transcript paths, capped text', () => {
  const sc = scene.build(live, null, null, 1000);
  const text = JSON.stringify(sc);
  assert.ok(!text.includes('secret plan'));
  assert.ok(!text.includes('/private/path.jsonl'));
  assert.ok(!text.includes('/secret'), 'a job cwd is not needed by the scene');
  assert.ok(sc.sessions[0].lastPrompt.length <= 160);
});

test('usage gauges come through with burn when known', () => {
  const sc = scene.build(
    live,
    { five_hour: { utilization: 42.4, resets_at: '2026-12-29T15:00:00Z' }, seven_day: {} },
    { five: { minutesLeft: 90.6 }, week: null },
    1000
  );
  assert.deepEqual(sc.usage.five, { pct: 42, resetsAt: '2026-12-29T15:00:00Z', minutesLeft: 91 });
  assert.equal(sc.usage.week, null);
});

test('an empty or missing live payload is an empty scene', () => {
  const sc = scene.build(undefined, undefined, undefined, 5);
  assert.deepEqual(sc.sessions, []);
  assert.deepEqual(sc.jobs, []);
  assert.equal(sc.totals.sessions, 0);
});

test('Mission Control can only reach the session and job actions', () => {
  assert.deepEqual([...scene.ACTIONS].sort(), ['jobAction', 'killSession', 'resumeSession']);
  for (const a of ['fixSecret', 'cleanDir', 'archiveTranscripts', 'addPermission', 'setModel']) {
    assert.ok(!scene.ACTIONS.has(a), a + ' must not be reachable from the 3D view');
  }
});

test('board: every task by column, capped with the rest counted', () => {
  const items = [{ subject: 'x', status: 'completed' }, { subject: 'y', status: 'in_progress' }, { subject: 'z', status: 'odd' }];
  for (let i = 0; i < 70; i++) items.push({ subject: 't' + i, status: 'pending' });
  const b = scene.board({ groups: [{ sessions: [{ sessionId: 's1', project: 'p', tasks: { items } }, { sessionId: 's2' }, null] }] });
  assert.deepEqual(b.done, [{ sid: 's1', project: 'p', subject: 'x' }]);
  assert.equal(b.doing.length, 1);
  assert.equal(b.todo.length, 60);
  assert.equal(b.more.todo, 11);
  assert.deepEqual(scene.board(null).todo, []);
});

test('seats: malformed keys are dropped, other windows keep theirs', () => {
  assert.deepEqual(scene.mergeSeats(['session:b', 'session:a', 'bad', 7, 'job:../x'], ['session:a', 'job:j1']), ['session:b', 'session:a', 'job:j1']);
  assert.deepEqual(scene.mergeSeats('nope', undefined), []);
});

test('a waiting session carries its whole question; a busy one carries none', () => {
  const ask = { id: 't1', tool: 'AskUserQuestion', plan: '', questions: [{ question: 'Q?', options: [{ label: 'A' }] }] };
  const live = (waiting) => ({ groups: [{ sessions: [{ sessionId: 's1', waiting, ask, named: true, name: 'Zé' }] }] });
  assert.equal(scene.build(live(true)).sessions[0].ask.questions[0].question, 'Q?');
  assert.equal(scene.build(live(false)).sessions[0].ask, null);
  assert.equal(scene.build(live(false)).sessions[0].label, 'Zé');
});

test('mergeNames: keeps well-formed keys, trims, and an empty name removes', () => {
  let n = scene.mergeNames({ 'session:a': 'Ana', '../x': 'bad' }, 'session:b', '  Beto   Silva  ');
  assert.deepEqual(n, { 'session:a': 'Ana', 'session:b': 'Beto Silva' });
  n = scene.mergeNames(n, 'session:a', ' ');
  assert.deepEqual(n, { 'session:b': 'Beto Silva' });
  assert.deepEqual(scene.mergeNames(null, 'nope', 'x'), {});
});

test('mergePets: known coats only, once each, and none removes the entry', () => {
  let p = scene.mergePets({ bad: ['fox'] }, 'session:a', ['snow', 'fox', 'fox', 'dragon']);
  assert.deepEqual(p, { 'session:a': ['fox', 'snow'] });
  p = scene.mergePets(p, 'session:a', []);
  assert.deepEqual(p, {});
});

test('other squads: null until looked for, then nodes with no paths in them', () => {
  assert.equal(scene.build(live, null, null, 1).guests, null);
  const sc = scene.build(live, null, null, 1, [{ id: 'cursor', name: 'Grok', hidden: 2, sessions: [{ sessionId: 'cursor-1', tool: 'Grok Build', file: '/secret/x.jsonl', status: 'busy' }, {}] }], true);
  assert.equal(sc.guests[0].sessions.length, 1);
  assert.equal(sc.guests[0].sessions[0].tool, 'Grok Build');
  assert.equal(sc.guests[0].hidden, 2);
  assert.equal(sc.scoped, true);
  assert.ok(!JSON.stringify(sc.guests).includes('/secret'));
});
