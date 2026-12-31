'use strict';
// When to ask for a store rating, and where to send the person.
//
// The ask is earned, not timed: only after the extension has been used on
// several separate days, never in the first week, at most three times ever,
// a month apart, and never again once someone rates or says no. All of it is
// pure so it can be tested without VS Code; extension.js keeps the state in
// globalState.

const DAY = 24 * 60 * 60 * 1000;
const MIN_ACTIVE_DAYS = 5;
const MIN_AGE_DAYS = 7;
const GAP_DAYS = 30;
const MAX_ASKS = 3;

const MARKETPLACE_ID = 'lucasdonordeste.claude-control-panel';
const OPEN_VSX = 'https://open-vsx.org/extension/lucasdonordeste/claude-control/reviews';
const MARKETPLACE = `https://marketplace.visualstudio.com/items?itemName=${MARKETPLACE_ID}&ssr=false#review-details`;

const dayKey = (now) => new Date(now).toISOString().slice(0, 10);

function fresh(now) {
  return { firstSeen: now, days: [], asks: 0, lastAsked: 0, done: false };
}

// Records today as a day of use. Returns a new state; never mutates.
function touch(state, now) {
  const s = state && typeof state === 'object' ? { ...fresh(now), ...state } : fresh(now);
  const today = dayKey(now);
  const days = Array.isArray(s.days) ? s.days.filter((d) => typeof d === 'string') : [];
  if (!days.includes(today)) days.push(today);
  // Only the count matters past the threshold; keep the list short.
  s.days = days.slice(-MIN_ACTIVE_DAYS * 2);
  return s;
}

function shouldAsk(state, now) {
  if (!state || state.done) return false;
  if ((state.asks || 0) >= MAX_ASKS) return false;
  if (now - (state.firstSeen || now) < MIN_AGE_DAYS * DAY) return false;
  if ((state.days || []).length < MIN_ACTIVE_DAYS) return false;
  if (state.lastAsked && now - state.lastAsked < GAP_DAYS * DAY) return false;
  return true;
}

// answer: 'rate' | 'never' | 'later' | undefined (dismissed — same as later).
function answered(state, answer, now) {
  const s = { ...state, asks: (state.asks || 0) + 1, lastAsked: now };
  if (answer === 'rate' || answer === 'never') s.done = true;
  return s;
}

// The same code ships under two ids: Open VSX (Cursor, VSCodium, Windsurf…)
// and the VS Code Marketplace. Each install rates where it came from.
function reviewUrl(extensionId) {
  return String(extensionId || '').toLowerCase() === MARKETPLACE_ID ? MARKETPLACE : OPEN_VSX;
}

module.exports = { touch, shouldAsk, answered, reviewUrl, fresh, MIN_ACTIVE_DAYS, MIN_AGE_DAYS, GAP_DAYS, MAX_ASKS };
