'use strict';
// Small in-memory fixed-window limiter. Per-process only; use a shared store if you run several instances.
function createRateLimiter(limit, windowMs = 60000, now = () => Date.now()) {
  const hits = new Map();
  return function check(key) {
    const t = now();
    if (hits.size > 5000) for (const [k, v] of hits) if (t - v.start >= windowMs) hits.delete(k);
    const h = hits.get(key);
    if (!h || t - h.start >= windowMs) { hits.set(key, { start: t, count: 1 }); return { ok: true }; }
    h.count += 1;
    return h.count <= limit ? { ok: true } : { ok: false, retryAfter: Math.ceil((h.start + windowMs - t) / 1000) };
  };
}
module.exports = { createRateLimiter };
