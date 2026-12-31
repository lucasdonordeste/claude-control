const test = require('node:test');
const assert = require('node:assert');
const L = require('../media/mission-layout');

const s = (id, group, extra) => Object.assign({ id, group, status: 'idle', agents: [] }, extra);

test('the same id lands at the same desk every time', () => {
  const a = L.officeLayout({ sessions: [s('x', 'p'), s('y', 'p')] });
  const b = L.officeLayout({ sessions: [s('y', 'p'), s('x', 'p')] });
  assert.deepEqual(
    a.stations.map((t) => [t.key, t.x, t.z, t.rotY]),
    b.stations.map((t) => [t.key, t.x, t.z, t.rotY])
  );
});

test('desks never overlap and all sit inside the room, clear of the lounge', () => {
  const sessions = [];
  for (let i = 0; i < 23; i++) sessions.push(s('s' + i, 'p' + (i % 4), { isWorkspace: i < 3 }));
  const lay = L.officeLayout({ sessions, jobs: [{ short: 'j1' }, { short: 'j2' }] });
  assert.equal(lay.stations.length, 25);
  for (const t of lay.stations) {
    assert.ok(Math.abs(t.x) + 0.85 <= lay.W / 2, `${t.key} past the side wall`);
    assert.ok(Math.abs(t.z) + 1.3 <= lay.D / 2, `${t.key} past the back or front edge`);
    assert.ok(t.x - 0.85 > -lay.W / 2 + 4.0, `${t.key} in the lounge`);
  }
  for (let i = 0; i < lay.stations.length; i++) {
    for (let j = i + 1; j < lay.stations.length; j++) {
      const A = lay.stations[i];
      const B = lay.stations[j];
      const apart = Math.abs(A.x - B.x) >= 1.7 || Math.abs(A.z - B.z) >= 0.9;
      assert.ok(apart, `${A.key} overlaps ${B.key}`);
    }
  }
});

test('the open workspace gets the first desks, background jobs the last', () => {
  const lay = L.officeLayout({
    sessions: [s('b', 'other'), s('a', 'ws', { isWorkspace: true })],
    jobs: [{ short: 'j1' }],
  });
  assert.deepEqual(lay.stations.map((t) => t.key), ['session:a', 'session:b', 'job:j1']);
});

test('an empty office still has a room', () => {
  const lay = L.officeLayout({ sessions: [] });
  assert.equal(lay.stations.length, 0);
  assert.ok(lay.W >= 11 && lay.D >= 8.6);
});

test('names are stable and unique, even past the name list', () => {
  const keys = [];
  for (let i = 0; i < L.NAMES.length + 5; i++) keys.push('session:' + i);
  const a = L.assignNames(keys);
  const b = L.assignNames(keys.slice().reverse());
  assert.deepEqual(a, b);
  assert.equal(new Set(Object.values(a)).size, keys.length);
});

test('looks are deterministic and well-formed', () => {
  const a = L.lookFor('session:abc');
  assert.deepEqual(a, L.lookFor('session:abc'));
  for (const k of ['skin', 'hair', 'shirt', 'pants']) assert.equal(typeof a[k], 'number');
  assert.ok(a.style >= 0 && a.style <= 3);
});

test('poses follow the session state', () => {
  assert.equal(L.poseFor('session', { status: 'waiting', waiting: true }), 'waiting');
  assert.equal(L.poseFor('session', { status: 'busy' }), 'typing');
  assert.equal(L.poseFor('session', { status: 'shell' }), 'watching');
  assert.equal(L.poseFor('session', { status: 'idle' }), 'idle');
  assert.equal(L.poseFor('job', { blocked: true }), 'waiting');
  assert.equal(L.poseFor('job', { done: true }), 'idle');
  assert.equal(L.poseFor('job', {}), 'typing');
  assert.equal(L.poseFor('session', null), 'idle');
});

test('only running helpers get a table, at most two', () => {
  const agents = [
    { id: 'a', running: true }, { id: 'b', running: false }, { id: 'c', running: true },
    { id: 'd', running: true }, { id: 'e', running: true },
  ];
  const seats = L.helperSeats(agents);
  assert.deepEqual(seats.map((x) => x.agent.id), ['a', 'c']);
  assert.equal(new Set(seats.map((x) => x.seat)).size, 2);
  assert.deepEqual(L.helperSeats(undefined), []);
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

test('a hand-made arrangement wins, newcomers follow in the default order', () => {
  const sc = { sessions: [s('a', 'p'), s('b', 'p'), s('c', 'p'), s('d', 'p')], jobs: [{ short: 'j1' }] };
  const keys = (order) => L.officeLayout(sc, order).stations.map((t) => t.key);
  assert.deepEqual(keys(['job:j1', 'session:gone', 'session:c']), ['job:j1', 'session:c', 'session:a', 'session:b', 'session:d']);
  assert.deepEqual(keys(null), keys([]));
});

test('swapping two desks moves nobody else', () => {
  assert.deepEqual(L.swapOrder(['a', 'b', 'c', 'd'], 'a', 'd'), ['d', 'b', 'c', 'a']);
  assert.deepEqual(L.swapOrder(['a', 'b'], 'a', 'gone'), ['a', 'b']);
});

test('assignNames: a chosen name wins and nobody else gets it', () => {
  const L2 = require('../media/mission-layout.js');
  const keys = Array.from({ length: 12 }, (_, i) => 'session:' + i);
  const taken = L2.assignNames(keys)[keys[3]];
  const n = L2.assignNames(keys, { [keys[0]]: taken });
  assert.equal(n[keys[0]], taken);
  assert.equal(new Set(Object.values(n)).size, keys.length);
});

test('castFor: no doubles while the cast lasts, and nobody changes body', () => {
  const L2 = require('../media/mission-layout.js');
  const keys = ['a', 'b', 'c', 'd', 'e'];
  const first = L2.castFor(L2.assignNames(keys));
  const more = L2.castFor(L2.assignNames(keys.concat('f', 'g')), first);
  for (const k of keys) assert.equal(more[k], first[k]);
  assert.ok(new Set(Object.values(first)).size >= 4);
});

test('findPath: goes around furniture and gives up when walled in', () => {
  const L2 = require('../media/mission-layout.js');
  const desk = { x: 0, z: 0, w: 2, d: 1 };
  const p = L2.findPath(12, 10, [desk], { x: 0, z: 2 }, { x: 0, z: -2 });
  assert.ok(p.length > 2);
  for (const c of p) assert.ok(Math.abs(c.x) > 1 || Math.abs(c.z) > 0.5);
  assert.deepEqual(L2.findPath(12, 10, [{ x: 0, z: 0, w: 1, d: 40 }], { x: -3, z: 0 }, { x: 3, z: 0 }), []);
});

test('one session gets a small room, and the room grows with the team', () => {
  const L2 = require('../media/mission-layout.js');
  const of = (n) => L2.officeLayout({ sessions: Array.from({ length: n }, (_, i) => ({ id: 's' + i })) });
  assert.ok(of(1).W < of(4).W && of(4).W <= of(10).W);
  assert.ok(of(1).D < of(10).D);
});

test('events: tasks and memories send people on errands, once each', () => {
  const L2 = require('../media/mission-layout.js');
  const a = { sessions: [{ id: 's', tasks: { total: 2, done: 0, doing: 'x' }, memory: null }] };
  const b = { sessions: [{ id: 's', tasks: { total: 2, done: 1, doing: 'y' }, memory: null }] };
  const c = { sessions: [{ id: 's', tasks: { total: 2, done: 1, doing: 'y' }, memory: { file: 'm.md', verb: 'reading', at: 5 } }] };
  assert.deepEqual(L2.diffEvents(a, b).map((e) => [e.kind, e.text]), [['tasks', 'y']]);
  assert.deepEqual(L2.diffEvents(b, c).map((e) => [e.kind, e.text]), [['memory', 'm.md']]);
  assert.deepEqual(L2.diffEvents(c, c), []);
});

test('campus: offices stand side by side, apart, and Claude keeps its place', () => {
  const scene = { sessions: [{ id: 'a' }], jobs: [], guests: [{ id: 'cursor', name: 'Grok', sessions: [1, 2, 3, 4, 5].map((i) => ({ id: 'g' + i })) }, { id: 'oc', name: 'OC', sessions: [] }, { id: 'z', name: 'Z', sessions: [{ id: 'z1' }] }] };
  const main = L.officeLayout(scene);
  const c = L.campus(scene, main, true);
  assert.deepEqual(c.wings.map((w) => w.id), ['cursor', 'z'], 'an empty squad gets no room');
  let edge = main.W / 2;
  for (const r of [c.games, ...c.wings]) {
    assert.ok(Math.abs(r.x - r.W / 2 - edge) < 1e-9);
    edge = r.x + r.W / 2;
  }
  assert.ok(Math.abs(c.right - edge) < 1e-9);
  for (const s of c.stations) {
    const w = c.wings.find((x) => x.id === s.squad);
    assert.ok(Math.abs(s.x - w.x) + 1 < w.W / 2 && Math.abs(s.z) + 1 < main.D / 2);
  }
  const spots = new Set(c.stations.map((s) => s.x + '|' + s.z));
  assert.equal(spots.size, c.stations.length);
  assert.equal(L.campus({ sessions: [], guests: null }, main, false).cx, 0, 'alone, nothing moves');
});

test('mcpOf: a readable name, a badge, and only for MCP calls', () => {
  assert.equal(L.mcpOf({ verb: 'running', target: 'x' }), null);
  assert.equal(L.mcpOf({ verb: 'calling', target: '' }), null);
  const f = L.mcpOf({ verb: 'calling', target: 'plugin_firebase_firebase · deploy' });
  assert.deepEqual([f.name, f.badge, f.tool], ['Firebase', 'FI', 'deploy']);
  assert.equal(L.mcpOf({ verb: 'calling', target: 'claude_ai_Claude_Docs · read' }).name, 'Claude Docs');
});
