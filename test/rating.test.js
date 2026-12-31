const test = require('node:test');
const assert = require('node:assert');
const R = require('../src/rating');

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 0, 1, 12);

function used(days) {
  let st;
  for (let i = 0; i < days; i++) st = R.touch(st, T0 + i * DAY);
  return st;
}

test('never asks in the first week, however much it is used', () => {
  const st = used(6);
  assert.equal(R.shouldAsk(st, T0 + 6 * DAY), false);
});

test('asks after a week and enough separate days of use', () => {
  const st = used(8);
  assert.equal(R.shouldAsk(st, T0 + 8 * DAY), true);
});

test('several opens on one day count as one day', () => {
  let st;
  for (let i = 0; i < 20; i++) st = R.touch(st, T0 + i * 1000);
  assert.equal(st.days.length, 1);
  assert.equal(R.shouldAsk(st, T0 + 30 * DAY), false);
});

test('"later" waits a month; "rate" and "never" stop it for good', () => {
  const now = T0 + 8 * DAY;
  const later = R.answered(used(8), 'later', now);
  assert.equal(R.shouldAsk(later, now + 10 * DAY), false);
  assert.equal(R.shouldAsk(later, now + 31 * DAY), true);
  assert.equal(R.shouldAsk(R.answered(used(8), 'rate', now), now + 400 * DAY), false);
  assert.equal(R.shouldAsk(R.answered(used(8), 'never', now), now + 400 * DAY), false);
});

test('gives up after three asks', () => {
  let st = used(8);
  let now = T0 + 8 * DAY;
  for (let i = 0; i < 3; i++) {
    assert.equal(R.shouldAsk(st, now), true);
    st = R.answered(st, undefined, now);
    now += 31 * DAY;
  }
  assert.equal(R.shouldAsk(st, now), false);
});

test('a corrupt stored state does not throw', () => {
  const st = R.touch({ days: 'nope', firstSeen: T0 }, T0);
  assert.deepEqual(st.days, [new Date(T0).toISOString().slice(0, 10)]);
  assert.equal(R.shouldAsk(null, T0), false);
});

test('each install is sent to the store it came from', () => {
  assert.match(R.reviewUrl('lucasdonordeste.claude-control-panel'), /marketplace\.visualstudio\.com.*claude-control-panel/);
  assert.match(R.reviewUrl('lucasdonordeste.claude-control'), /open-vsx\.org\/extension\/lucasdonordeste\/claude-control\/reviews/);
  assert.match(R.reviewUrl(undefined), /open-vsx/);
});
