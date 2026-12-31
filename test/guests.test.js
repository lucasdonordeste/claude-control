const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const guests = require('../src/guests');

const line = (o) => JSON.stringify(o) + '\n';
const user = (text) => line({ role: 'user', message: { content: [{ type: 'text', text }] } });
const call = (name, input) => line({ role: 'assistant', message: { content: [{ type: 'text', text: '[REDACTED]' }, { type: 'tool_use', name, input }] } });
const ended = line({ type: 'turn_ended', status: 'success' });
const A = 'aaaaaaaa-1111-4222-8333-444444444444';
const B = 'bbbbbbbb-1111-4222-8333-444444444444';
const C = 'cccccccc-1111-4222-8333-444444444444';

function home() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-guests-'));
  const put = (file, text, ageMs, now) => {
    const f = path.join(dir, file);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
    fs.utimesSync(f, new Date(now - ageMs), new Date(now - ageMs));
  };
  return { dir, put };
}
const transcript = (slug, id) => `.cursor/projects/${slug}/agent-transcripts/${id}/${id}.jsonl`;
const meta = (id, o) => [`.grok/agent-host-daemon/sessions/${id}/meta.json`, JSON.stringify({ sessionId: id, isArchived: false, ...o })];

test('parseTranscript: a turn under way, a question, and an ended turn', () => {
  const open = guests.parseTranscript(user('<timestamp>x</timestamp>\n<user_query>\nfix it\n</user_query>') + call('Shell', { command: 'npm\n test' }));
  assert.equal(open.end, 'open');
  assert.equal(open.lastPrompt, 'fix it');
  assert.deepEqual(open.recent[0], { verb: 'running', target: 'npm test' });
  assert.deepEqual(open.turns.map((t) => t.who), ['you'], 'redacted reasoning is not something it said');

  const ask = guests.parseTranscript(user('hi') + call('AskQuestion', { questions: [{ id: '1', prompt: 'Which?', options: [{ id: 'a', label: 'One' }] }] }));
  assert.equal(ask.end, 'ask');
  assert.equal(ask.ask.questions[0].question, 'Which?');
  assert.equal(ask.ask.questions[0].options[0].label, 'One');

  assert.equal(guests.parseTranscript(user('hi') + call('Read', { path: '/a/b.js' }) + ended).end, 'ended');
});

test('parseTranscript: a format it does not know is reported, not guessed', () => {
  assert.equal(guests.parseTranscript('{"v":2,"kind":"x"}\n{"v":2}\n').known, false);
  assert.equal(guests.parseTranscript('').known, true, 'a new, empty transcript is not a broken one');
});

test('parseTranscript: todos merge by id, cancelled ones do not count', () => {
  const p = guests.parseTranscript(
    call('TodoWrite', { merge: false, todos: [{ id: '1', content: 'a', status: 'in_progress' }, { id: '2', content: 'b', status: 'pending' }, { id: '3', content: 'c', status: 'cancelled' }] }) +
      call('TodoWrite', { merge: true, todos: [{ id: '1', status: 'completed' }, { id: '2', status: 'in_progress' }] })
  );
  assert.deepEqual(p.tasks, { total: 2, done: 1, doing: 'b' });
});

test('statusOf: silence turns an unfinished turn into an idle desk', () => {
  assert.equal(guests.statusOf('open', 1000), 'busy');
  assert.equal(guests.statusOf('open', guests.BUSY_MS + 1), 'idle');
  assert.equal(guests.statusOf('ask', guests.BUSY_MS * 2), 'waiting');
  assert.equal(guests.statusOf('ended', 0), 'idle');
});

test('activityOf: MCP calls are named by server in both tools', () => {
  assert.deepEqual(guests.activityOf('CallDynamicTool', { namespace: 'clickup', toolName: 'get_task' }), { verb: 'calling', target: 'clickup · get_task' });
  assert.deepEqual(guests.activityOf('filesystem_list_directory', {}), { verb: 'calling', target: 'filesystem · list_directory' });
  assert.equal(guests.activityOf('apply_patch', {}).verb, 'editing');
  assert.equal(guests.activityOf('bash', { command: 'ls' }).verb, 'running');
  assert.equal(guests.activityOf(null, null).verb, 'working');
});

test('collect: Grok sessions with their title, folder and subagents; archived and old ones stay out', async () => {
  const now = Date.now();
  const { dir, put } = home();
  put(transcript('w-app', A), user('go') + call('Task', { description: 'look' }), 20 * 60000, now);
  put(`.cursor/projects/w-app/agent-transcripts/${A}/subagents/${C}.jsonl`, user('look') + call('Grep', { pattern: 'x' }), 1000, now);
  put(...meta(A, { title: 'Safra', workspacePaths: ['/w/app'] }), 0, now);
  put(transcript('w-app', B), user('old') + ended, 0, now);
  put(...meta(B, { isArchived: true }), 0, now);
  put(transcript('var-folders-x', C), user('tmp') + ended, 0, now);
  const g = guests.create({ home: dir, env: {} });
  const [q, ...rest] = await g.collect(now);
  assert.equal(rest.length, 0, 'no OpenCode here, so no office for it');
  assert.equal(q.name, 'Grok Build');
  assert.equal(q.sessions.length, 1);
  const s = q.sessions[0];
  assert.equal(s.title, 'Safra');
  assert.equal(s.project, 'app');
  assert.equal(s.status, 'busy', 'quiet itself, but its subagent is at work');
  assert.equal(s.agents[0].running, true);
  assert.equal((await g.conversation(s.sessionId))[0].text, 'go');
  assert.equal(await g.conversation('cursor-' + B), null, 'only what is on screen can be asked about');
});

test('collect: another project is counted, and its transcript never read', async () => {
  const now = Date.now();
  const { dir, put } = home();
  put(transcript('w-app', A), user('mine') + ended, 0, now);
  put(...meta(A, { workspacePaths: ['/w/app'] }), 0, now);
  put(transcript('w-other', B), 'not even json', 0, now);
  put(...meta(B, { workspacePaths: ['/w/other'] }), 0, now);
  const g = guests.create({ home: dir, env: {} });
  const [q] = await g.collect(now, (cwd) => cwd === '/w/app', 'app');
  assert.deepEqual([q.sessions.length, q.hidden, q.error], [1, 1, false]);
});

test('collect: an unknown format is an error of that squad alone', async () => {
  const now = Date.now();
  const { dir, put } = home();
  put(transcript('w-app', A), '{"v":9}\n', 0, now);
  const ok = { id: 'x', name: () => 'X', sessions: async () => ({ list: [{ sessionId: 'x-1', lastActivityAt: 1 }], hidden: 0 }) };
  const [q] = await guests.create({ home: dir, env: {} }).collect(now);
  assert.equal(q.error, true);
  const bad = { id: 'y', name: () => 'Y', sessions: async () => { throw new Error('no'); } };
  const both = await guests.create({ readers: [bad, ok] }).collect(now);
  assert.deepEqual(both.map((s) => s.error), [true, false]);
});

test('folderOf: finds the real folder behind a slug, dashes and dots included', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-slug-'));
  fs.mkdirSync(path.join(dir, 'my', 'web-app.v2'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'my', 'web'));
  assert.equal(await guests.folderOf('my-web-app-v2', dir), path.join(dir, 'my', 'web-app.v2'));
  assert.equal(await guests.folderOf('my-gone', dir), '');
});

const ocRows = (now, over) => ({
  sessions: [
    { id: 'ses_parent00', parent_id: null, directory: '/w/site', title: 'Site', time_created: now - 9e5, time_updated: now - 5000 },
    { id: 'ses_child000', parent_id: 'ses_parent00', directory: '/w/site', title: 'Explore', time_created: now - 9e4, time_updated: now - 1000 },
  ],
  messages: [
    { session_id: 'ses_parent00', role: 'assistant', completed: now, finish: 'stop', error: null, model: 'gemma4', agent: 'build' },
    { session_id: 'ses_child000', role: 'assistant', completed: null, finish: null, error: null, model: 'gemma4', agent: 'explore' },
  ],
  tools: [{ id: 'p1', session_id: 'ses_parent00', time_updated: now - 6000, tool: 'read', status: 'completed', input: '{"filePath":"/w/site/a.ts"}' }],
  todos: [{ session_id: 'ses_parent00', content: 'x', status: 'completed' }],
  ...over,
});

test('fromOpencode: child sessions are subagents of their parent', () => {
  const now = Date.now();
  const [s, ...rest] = guests.fromOpencode(ocRows(now), now);
  assert.equal(rest.length, 0);
  assert.equal(s.status, 'busy', 'the child is still running');
  assert.equal(s.agents[0].agentType, 'explore');
  assert.deepEqual(s.recent[0], { verb: 'reading', target: 'a.ts' });
  assert.deepEqual(s.tasks, { total: 1, done: 1, doing: '' });
});

test('fromOpencode: an open question waits; an aborted turn does not', () => {
  const now = Date.now();
  const open = { session_id: 'ses_parent00', role: 'assistant', completed: null, finish: null };
  const q = { id: 'p2', session_id: 'ses_parent00', time_updated: now, tool: 'question', status: 'running', input: '{"questions":[{"question":"Go?","options":[{"label":"Yes"}]}]}' };
  const asked = guests.fromOpencode(ocRows(now, { messages: [open], tools: [q] }), now)[0];
  assert.equal(asked.status, 'waiting');
  assert.equal(asked.question, 'Go?');
  const aborted = guests.fromOpencode(ocRows(now, { messages: [{ ...open, error: 'MessageAbortedError' }] }), now)[0];
  assert.equal(aborted.status, 'idle');
});

test('OpenCode: read from a real database, scoped, and left alone when it is old', async (t) => {
  let sqlite;
  try {
    sqlite = require('node:sqlite');
  } catch (e) {
    return t.skip('this Node has no node:sqlite');
  }
  const now = Date.now();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-oc-'));
  const file = path.join(dir, 'opencode', 'opencode.db');
  fs.mkdirSync(path.dirname(file));
  const db = new sqlite.DatabaseSync(file);
  db.exec(`create table session (id text, parent_id text, directory text, title text, time_created int, time_updated int, time_archived int);
    create table message (id text, session_id text, time_created int, data text);
    create table part (id text, message_id text, session_id text, time_created int, time_updated int, data text);
    create table todo (session_id text, content text, status text, position int);`);
  for (const [id, cwd] of [['ses_mine00000', '/w/site'], ['ses_other0000', '/w/else']]) {
    db.prepare('insert into session values (?,null,?,?,?,?,null)').run(id, cwd, 'T', now - 5000, now - 1000);
    db.prepare('insert into message values (?,?,?,?)').run('m' + id, id, now - 3000, JSON.stringify({ role: 'assistant', time: { created: 1 }, modelID: 'g' }));
    db.prepare('insert into part values (?,?,?,?,?,?)').run('a' + id, 'm' + id, id, now - 2500, now - 2500, JSON.stringify({ type: 'text', text: 'hello' }));
    db.prepare('insert into part values (?,?,?,?,?,?)').run('b' + id, 'm' + id, id, now - 2000, now - 1000, JSON.stringify({ type: 'tool', tool: 'write', state: { status: 'running', input: { filePath: '/w/x.ts', content: 'y'.repeat(50000) } } }));
  }
  db.close();
  const g = guests.create({ home: dir, env: { XDG_DATA_HOME: dir } });
  const [q] = await g.collect(now, (cwd) => cwd === '/w/site', 'site');
  assert.deepEqual([q.sessions.length, q.hidden], [1, 1]);
  assert.deepEqual(q.sessions[0].activity, { verb: 'editing', target: 'x.ts' }, 'a huge input still says which file');
  assert.equal((await g.conversation(q.sessions[0].sessionId))[0].text, 'hello');
  const [all] = await g.collect(now, null, 'all');
  assert.equal(all.sessions.length, 2, 'a new scope is not answered from the cache');
  assert.deepEqual(await g.collect(now + guests.RECENT_MS * 2), []);
});
