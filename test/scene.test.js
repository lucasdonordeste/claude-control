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
  for (const a of ['resumeSession', 'sessionFiles', 'sessionMenu', 'openTranscript', 'killSession', 'jobAction', 'jobMenu']) {
    assert.ok(scene.ACTIONS.has(a), a);
  }
  for (const a of ['fixSecret', 'cleanDir', 'archiveTranscripts', 'addPermission', 'setModel']) {
    assert.ok(!scene.ACTIONS.has(a), a + ' must not be reachable from the 3D view');
  }
});
