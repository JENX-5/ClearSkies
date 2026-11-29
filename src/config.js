'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Minimal .env loader (no dependency). Never overrides variables already set in the environment.
function loadDotEnv(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }

  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match || line.trim().startsWith('#')) continue;
    let value = match[2];
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    if (process.env[match[1]] === undefined) process.env[match[1]] = value;
  }
}

const int = (v, def, min, max) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};
const bool = (v) => /^(1|true|yes|on)$/i.test(String(v || ''));

// All configuration comes from environment variables. Secrets are never sent to the browser.
function loadConfig(env = process.env) {
  const anthropicKey = (env.ANTHROPIC_API_KEY || '').trim();
  const geminiKey = (env.GEMINI_API_KEY || '').trim();
  const provider = geminiKey ? 'gemini' : anthropicKey ? 'anthropic' : null;
  return {
    port: int(env.PORT, 3000, 0, 65535),
    host: env.HOST || '127.0.0.1',
    anthropicKey,
    geminiKey,
    provider,
    model:
      provider === 'gemini'
        ? (env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim()
        : (env.ANTHROPIC_MODEL || 'claude-sonnet-5-5').trim(),
    anthropicVersion: (env.ANTHROPIC_VERSION || '2026-10-21').trim(),
    aiTimeoutMs: int(env.AI_TIMEOUT_MS, 20000, 1000, 120000),
    enableLiveAqi: bool(env.ENABLE_LIVE_AQI),
    aqiMaxAgeMinutes: int(env.AQI_MAX_AGE_MINUTES, 180, 15, 1440),
    aqiCacheMinutes: int(env.AQI_CACHE_MINUTES, 10, 1, 120),
    rateLimitPerMinute: int(env.RATE_LIMIT_PER_MINUTE, 20, 1, 1000),
    maxBodyBytes: int(env.MAX_BODY_BYTES, 8192, 512, 65536),
    trustProxy: bool(env.TRUST_PROXY),
  };
}

module.exports = { loadConfig, loadDotEnv, rootDir: path.join(__dirname, '..') };
