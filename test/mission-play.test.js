const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../media/mission-play');

const seeded = (seed) => () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};
const play = (moves) => moves.reduce((b, [c, w]) => P.drop(b, c, w).board, P.newBoard());

test('pieces fall, columns fill, and lines of four win in every direction', () => {
  assert.equal(P.drop(P.newBoard(), 3, 1).row, 0);
  assert.equal(P.drop(P.newBoard(), 9, 1), null);
  assert.equal(P.drop(play([1, 2, 1, 2, 1, 2].map((w) => [0, w])), 0, 1), null);
  assert.equal(P.winner(play([[0, 1], [1, 1], [2, 1]])), null);
  assert.equal(P.winner(play([[0, 1], [1, 1], [2, 1], [3, 1]])).who, 1);
  assert.equal(P.winner(play([[5, 2], [5, 2], [5, 2], [5, 2]])).cells.length, 4);
  assert.equal(P.winner(play([[0, 1], [1, 2], [1, 1], [2, 2], [2, 2], [2, 1], [3, 2], [3, 2], [3, 2], [3, 1]])).who, 1);
});

test('a player takes a win, blocks a loss, and every game ends', () => {
  assert.deepEqual(P.choose(play([[0, 1], [1, 1], [2, 1]]), 1, () => 0.5), { col: 3, why: 'win' });
  assert.deepEqual(P.choose(play([[0, 1], [1, 1], [2, 1]]), 2, () => 0.5), { col: 3, why: 'block' });
  for (let seed = 1; seed <= 40; seed++) {
    const rnd = seeded(seed * 977);
    let b = P.newBoard();
    let w = 1;
    let n = 0;
    while (!P.winner(b) && !P.full(b)) {
      b = P.drop(b, P.choose(b, w, rnd).col, w).board;
      w = 3 - w;
      assert.ok(++n <= 42);
    }
  }
});

test('nothing is said twice before everything has been said, even after reopening', () => {
  for (const lang of ['en', 'pt-br']) {
    const n = P.SCRIPTS[lang].chat.length;
    let c = P.chatter(lang, null, seeded(7));
    const seen = new Set();
    for (let i = 0; i < n; i++) {
      if (i === 5) c = P.chatter(lang, JSON.parse(JSON.stringify(c.left)), seeded(9));
      seen.add(c.draw('chat'));
    }
    assert.equal(seen.size, n);
  }
  const c = P.chatter('en', null, seeded(3));
  let last = null;
  for (let i = 0; i < 200; i++) {
    const l = c.draw('draw');
    assert.notEqual(l, last);
    last = l;
  }
});

test('both languages carry the same dialogues, and only known placeholders', () => {
  const { en, 'pt-br': pt } = P.SCRIPTS;
  assert.deepEqual(Object.keys(en), Object.keys(pt));
  for (const k of Object.keys(en)) {
    assert.equal(en[k].length, pt[k].length, k);
    en[k].forEach((l, i) => Array.isArray(l) && assert.equal(l.length, pt[k][i].length, `${k} ${i}`));
    for (const l of [...en[k], ...pt[k]].flat()) {
      for (const m of l.matchAll(/\{(\w+)\}/g)) assert.ok(['you', 'mine', 'yours'].includes(m[1]), l);
      assert.ok(!/[{}]/.test(P.fill(l, { name: 'A', tool: 'X' }, { name: 'B', tool: 'Y' })));
    }
  }
  for (const l of [...en.chat, ...pt.chat].flat()) assert.ok(!/\{(mine|yours)\}/.test(l), 'colleagues do not ask which tool they use');
});

test('a damaged saved deck is ignored', () => {
  const c = P.chatter('xx', { chat: [999, 'a', -1, 2, 2], bye: 'no' }, seeded(5));
  assert.deepEqual(c.left.chat, [2]);
  assert.ok(Array.isArray(c.draw('bye')));
});

test('Reversi: the opening, turning discs over, and full games to the end', () => {
  const b = P.newReversi();
  assert.equal(P.moves(b, 1).length, 4);
  assert.equal(P.place(b, 0, 1), null, 'a move must turn something');
  const d = P.place(b, P.moves(b, 1)[0], 1);
  assert.deepEqual([P.count(d.board, 1), P.count(d.board, 2), d.turned.length], [4, 1, 1]);
  for (let g = 0; g < 40; g++) {
    const rnd = seeded(g + 1);
    let board = P.newReversi();
    let who = 1;
    let n = 0;
    while (P.moves(board, 1).length || P.moves(board, 2).length) {
      const i = P.chooseReversi(board, who, rnd);
      if (i != null) {
        const before = P.count(board, 1) + P.count(board, 2);
        board = P.place(board, i, who).board;
        assert.equal(P.count(board, 1) + P.count(board, 2), before + 1);
      } else assert.equal(P.moves(board, who).length, 0);
      who = 3 - who;
      assert.ok(++n < 80, 'it ends');
    }
  }
});

test('nothing is written twice', () => {
  for (const book of Object.values(P.SCRIPTS)) {
    for (const k of Object.keys(book)) {
      const l = book[k].map((x) => JSON.stringify(x));
      assert.equal(new Set(l).size, l.length, k);
    }
  }
});
