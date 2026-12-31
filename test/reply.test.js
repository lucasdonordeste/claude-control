const test = require('node:test');
const assert = require('node:assert/strict');
const r = require('../src/reply');

const q = (n, multi) => ({ question: 'Q', multi: !!multi, options: Array.from({ length: n }, (_, i) => ({ label: 'o' + i })) });
const RULE = '─'.repeat(40);

test('cleanText drops everything a terminal would read as a key', () => {
  assert.equal(r.cleanText('a\x1b[201~\x03b\r\nc\x9b'), 'a[201~b\nc');
  assert.equal(r.cleanText(null), '');
});

test('answering: a digit picks, multi choice toggles then submits', () => {
  assert.deepEqual(r.answerSteps([q(3)], [{ picks: [2] }]), [{ raw: '3' }]);
  assert.deepEqual(r.answerSteps([q(2, true)], [{ picks: [1, 0] }]), [{ raw: '1' }, { raw: '2' }, { key: 'Right' }, { key: 'Enter' }]);
  assert.deepEqual(r.answerSteps([q(2), q(3, true)], [{ picks: [1] }, { picks: [0] }]), [
    { raw: '2' }, { raw: '1' }, { key: 'Right' }, { raw: '1' },
  ]);
});

test('answering: free text goes to the last option, only on a lone single choice', () => {
  const s = r.answerSteps([q(2)], [{ text: 'other' }]);
  assert.equal(s[0].raw, '3');
  assert.ok(s[1].raw.includes('other'));
  assert.deepEqual(s[2], { key: 'Enter' });
  assert.equal(r.answerSteps([q(2), q(2)], [{ text: 'x' }, { picks: [0] }]), null);
  assert.equal(r.answerSteps([q(2, true)], [{ text: 'x' }]), null);
});

test('answering: answers that do not fit are refused, never guessed', () => {
  for (const a of [[], [{}], [{ picks: [5] }], [{ picks: [-1] }], [{ picks: ['1'] }], [{ picks: [0, 1] }]]) {
    assert.equal(r.answerSteps([q(2)], a), null);
  }
  assert.equal(r.saySteps('  \x1b '), null);
});

test('parseMenu: a permission prompt, with the command being approved', () => {
  const m = r.parseMenu(
    ['old text', RULE, ' Bash command', ' Create a file', '╌'.repeat(30), ' touch x', '╌'.repeat(30), ' Do you want to proceed?',
      ' ❯ 1. Yes', '   2. Yes, and always allow', '   3. No', ' tab to amend · esc to cancel', RULE].join('\n')
  );
  assert.equal(m.body, 'Bash command\nCreate a file\ntouch x\nDo you want to proceed?');
  assert.deepEqual(m.options.map((o) => o.label), ['Yes', 'Yes, and always allow', 'No']);
  assert.deepEqual(r.menuSteps(m, 3), [{ raw: '3' }]);
  assert.equal(r.menuSteps(m, 9), null);
});

test('parseMenu: a plan brings the plan along, and its text option needs text', () => {
  const m = r.parseMenu(
    ['▔'.repeat(40), '   Ready to code?', '  ╌╌╌╌╌╌╌╌╌╌╌╌', '   Create hello.txt', '  ╌╌╌╌╌╌╌╌╌╌╌╌', '  ' + RULE,
      '   Would you like to proceed?', '   ❯ 1. Yes, and use auto mode', '     2. Yes, manually approve edits',
      '     3. Tell Claude what to change', '        shift+tab to approve', '   ctrl+g to edit · esc to cancel', RULE].join('\n')
  );
  assert.ok(m.body.includes('Create hello.txt'));
  assert.equal(m.options[2].text, true);
  assert.equal(r.menuSteps(m, 3, ''), null);
  assert.equal(r.menuSteps(m, 3, 'smaller').length, 3);
});

test('parseMenu: a prompt, a numbered list or a half-drawn menu is not a menu', () => {
  assert.equal(r.parseMenu('❯ hello\n⏵⏵ auto mode'), null);
  assert.equal(r.parseMenu('1. one\n2. two\nesc to cancel'), null);
  assert.equal(r.parseMenu('❯ 2. two\n3. three\nesc to cancel'), null);
});

test('showsQuestion and sameMenu ignore how the terminal wrapped it', () => {
  assert.ok(r.showsQuestion('  Which data\n  base?', 'Which database?'));
  assert.ok(!r.showsQuestion('other', 'Which database?'));
  const a = { body: 'touch  x', options: [{ n: 1, label: 'Yes' }] };
  assert.ok(r.sameMenu(a, { body: 'touch\nx', options: [{ n: 1, label: 'Yes' }] }));
  assert.ok(!r.sameMenu(a, { body: 'rm x', options: [{ n: 1, label: 'Yes' }] }));
});

test('descends: only the process itself or its children', () => {
  const p = r.parseParents(' 30 20\n 20 10\n 10 1\n 99 1\n');
  assert.ok(r.descends(30, 10, p));
  assert.ok(r.descends(10, 10, p));
  assert.ok(!r.descends(99, 10, p));
  assert.ok(!r.descends(0, 0, p));
});
