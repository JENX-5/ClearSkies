'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRateLimiter } = require('../src/ratelimit.js');

test('rate limits each client and resets at the next window', () => {
  let now = 0;
  const check = createRateLimiter(2, 60_000, () => now);

  assert.deepEqual(check('family-a'), { ok: true });
  assert.deepEqual(check('family-a'), { ok: true });
  assert.deepEqual(check('family-a'), { ok: false, retryAfter: 60 });
  assert.deepEqual(check('family-b'), { ok: true });

  now = 59_001;
  assert.deepEqual(check('family-a'), { ok: false, retryAfter: 1 });

  now = 60_000;
  assert.deepEqual(check('family-a'), { ok: true });
  assert.deepEqual(check('family-a'), { ok: true });
});
