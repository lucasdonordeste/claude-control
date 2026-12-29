const test = require('node:test');
const assert = require('node:assert');
const L = require('../media/mission-layout');

const s = (id, group, extra) => Object.assign({ id, group, status: 'idle', agents: [] }, extra);

test('the same id lands in the same place every time', () => {
  const a = L.layout({ sessions: [s('x', 'p'), s('y', 'p')] });
  const b = L.layout({ sessions: [s('y', 'p'), s('x', 'p')] });
  assert.deepEqual(a.sessions, b.sessions);
});

test('the open workspace sits at the centre and other projects do not overlap it', () => {
  const lay = L.layout({
    sessions: [
      s('a', 'ws', { isWorkspace: true }), s('b', 'ws', { isWorkspace: true }), s('c', 'ws', { isWorkspace: true }),
      s('d', 'p1'), s('e', 'p1'), s('f', 'p2'), s('g', 'p3'), s('h', 'p3'), s('i', 'p3'),
    ],
  });
  const ws = lay.groups.find((g) => g.name === 'ws');
  assert.equal(ws.x, 0);
  assert.equal(ws.z, 0);
  for (let i = 0; i < lay.groups.length; i++) {
    for (let j = i + 1; j < lay.groups.length; j++) {
      const A = lay.groups[i];
      const B = lay.groups[j];
      assert.ok(Math.hypot(A.x - B.x, A.z - B.z) >= A.radius + B.radius, `${A.name} overlaps ${B.name}`);
    }
  }
});

test('background jobs orbit outside every project', () => {
  const lay = L.layout({ sessions: [s('a', 'p1'), s('b', 'p2')], jobs: [{ short: 'j1' }, { short: 'j2' }] });
  for (const g of lay.groups) {
    for (const k of Object.keys(lay.jobs)) {
      const p = lay.jobs[k];
      assert.ok(Math.hypot(p.x, p.z) > Math.hypot(g.x, g.z) + g.radius);
    }
  }
});

test('only the most recent finished agents are drawn, every running one is', () => {
  const agents = [];
  for (let i = 0; i < 30; i++) agents.push({ id: 'd' + i, running: false, lastActivityAt: i });
  agents.push({ id: 'r1', running: true }, { id: 'r2', running: true });
  const vis = L.visibleAgents(agents, 5);
  assert.equal(vis.length, 7);
  assert.ok(vis.some((a) => a.id === 'd29'));
  assert.ok(!vis.some((a) => a.id === 'd0'));
});

test('events: arrivals, departures, waiting, new and returned agents, blocked jobs', () => {
  const prev = {
    sessions: [
      s('a', 'p', { status: 'busy', lastActivityAt: 1, activity: { verb: 'reading', target: 'x' }, agents: [{ id: 'g1', running: true }] }),
      s('gone', 'p'),
    ],
    jobs: [{ short: 'j1', blocked: false }],
  };
  const next = {
    sessions: [
      s('a', 'p', {
        status: 'waiting', waiting: true, lastActivityAt: 2, activity: { verb: 'editing', target: 'y' },
        agents: [{ id: 'g1', running: false }, { id: 'g2', running: true, type: 'Explore' }],
      }),
      s('new', 'p'),
    ],
    jobs: [{ short: 'j1', blocked: true, name: 'bg' }],
  };
  const kinds = L.diffEvents(prev, next).map((e) => e.kind).sort();
  assert.deepEqual(kinds, ['activity', 'agent', 'agentDone', 'end', 'jobBlocked', 'start', 'waiting']);
  assert.deepEqual(L.diffEvents(null, next), [], 'the first scene is not a burst of arrivals');
});

test('arrow keys walk waiting first, then working, then jobs', () => {
  const order = L.focusOrder({
    sessions: [s('i', 'p'), s('b', 'p', { status: 'busy' }), s('w', 'p', { status: 'waiting' })],
    jobs: [{ short: 'j1' }],
  });
  assert.deepEqual(order, ['session:w', 'session:b', 'session:i', 'job:j1']);
});

test('colours: unknown status falls back, context thresholds match the sidebar', () => {
  assert.equal(L.statusColor('nope'), L.statusColor('idle'));
  assert.equal(L.statusColor('__proto__'), L.statusColor('idle'));
  assert.equal(L.ctxColor(10), 0x4ee08f);
  assert.equal(L.ctxColor(60), 0xffb547);
  assert.equal(L.ctxColor(90), 0xff5d5d);
});
