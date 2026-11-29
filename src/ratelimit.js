'use strict';
// Small in-memory fixed-window limiter. Per-process only; use a shared store if you run several instances.
function createRateLimiter(limit, windowMs = 60000, now = () => Date.now()) {
  const hits = new Map();

  return function check(key) {
    const currentTime = now();
    if (hits.size > 5000) {
      for (const [client, window] of hits) {
        if (currentTime - window.start >= windowMs) hits.delete(client);
      }
    }

    const window = hits.get(key);
    if (!window || currentTime - window.start >= windowMs) {
      hits.set(key, { start: currentTime, count: 1 });
      return { ok: true };
    }

    window.count += 1;
    if (window.count <= limit) return { ok: true };
    return { ok: false, retryAfter: Math.ceil((window.start + windowMs - currentTime) / 1000) };
  };
}
module.exports = { createRateLimiter };
