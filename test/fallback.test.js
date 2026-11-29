'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const core = require('../public/core.js');
const { loadConfig } = require('../src/config.js');
const { createApp } = require('../server.js');
const { runAssistant } = require('../src/assistant.js');
const { createAirService } = require('../src/air.js');

const profile = { ...core.DEFAULT_PROFILE };
const NOW = Date.parse('2026-11-28T10:00:00Z');
const demoAir = core.demoAir(profile.city);
const KEY = 'sk-test-SECRET-123';
const cfg = (env = {}) => loadConfig({ PORT: '0', ...env });

const goodModelJson = () => ({
  answer: 'A gentle plan for today.',
  recommendations: [
    {
      based_on: 'clean_room',
      action: 'Keep one room closed and clean',
      reason: 'Smaller rooms are easier to keep cleaner.',
      when: 'anytime',
      impact_direction: 'lower_indoor_particles',
      cost: 'free',
      safety_caveat: '',
    },
    {
      based_on: 'check_reading',
      action: 'Check a local reading before school',
      reason: 'Air can change through the day.',
      when: 'morning',
      impact_direction: 'lower_exposure',
      cost: 'free',
      safety_caveat: '',
    },
  ],
  caveat: '',
});
const anthropicReply = (obj, extra = {}) => ({
  ok: true,
  status: 200,
  json: async () => ({
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: JSON.stringify(obj) }],
    ...extra,
  }),
});
const geminiReply = (obj, finishReason = 'STOP') => ({
  ok: true,
  status: 200,
  json: async () => ({
    candidates: [{ finishReason, content: { parts: [{ text: JSON.stringify(obj) }] } }],
  }),
});

function recorder(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init, calls.length);
  };
  return { calls, fetchImpl };
}

/* ---------- assistant orchestration & fallback ---------- */

test('no API key: local fallback is clearly labelled and no network call is made', async () => {
  const { calls, fetchImpl } = recorder(() => {
    throw new Error('must not be called');
  });
  const out = await runAssistant(cfg(), { mode: 'plan', question: '', profile }, demoAir, {
    fetchImpl,
  });
  assert.equal(out.source, 'local');
  assert.equal(out.fallbackReason, 'not_configured');
  assert.equal(out.model, undefined);
  assert.ok(out.result.recommendations.length >= 2);
  assert.equal(out.disclaimer, core.SAFETY_NOTE);
  assert.equal(calls.length, 0);
});

test('configured model: request follows the documented Messages API + structured-output shape', async () => {
  const { calls, fetchImpl } = recorder(() => anthropicReply(goodModelJson()));
  const out = await runAssistant(
    cfg({ ANTHROPIC_API_KEY: KEY }),
    { mode: 'ask', question: 'Can my child play outside?', profile },
    demoAir,
    { fetchImpl },
  );
  assert.equal(out.source, 'ai');
  assert.equal(out.model, 'claude-sonnet-5-5');
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, 'https://api.anthropic.com/v1/messages');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['x-api-key'], KEY);
  assert.ok(init.headers['anthropic-version']);
  const body = JSON.parse(init.body);
  assert.equal(body.output_config.format.type, 'json_schema');
  assert.equal(body.output_config.format.schema.additionalProperties, false);
  assert.ok(body.system.includes('never diagnose'));
  assert.ok(!init.body.includes(KEY), 'API key must never appear in the request body');
  const user = JSON.parse(body.messages[0].content);
  assert.equal(user.question, 'Can my child play outside?');
  assert.deepEqual(Object.keys(user.context).sort(), [
    'air',
    'candidate_actions',
    'household',
    'region',
  ]);
  assert.equal(
    user.context.air.us_aqi,
    null,
    'demo AQI is not presented to the model as a measurement',
  );
});

test('Gemini key selects the Gemini API and keeps the key out of URL and body', async () => {
  const { calls, fetchImpl } = recorder(() => geminiReply(goodModelJson()));
  const config = cfg({ GEMINI_API_KEY: KEY });
  const out = await runAssistant(
    config,
    { mode: 'ask', question: 'How can we reduce smoke?', profile },
    demoAir,
    { fetchImpl },
  );
  assert.equal(config.provider, 'gemini');
  assert.equal(out.source, 'ai');
  assert.equal(out.model, 'gemini-3.5-flash-lite');
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.match(url, /models\/gemini-3\.5-flash-lite:generateContent$/);
  assert.equal(init.headers['x-goog-api-key'], KEY);
  assert.ok(!url.includes(KEY));
  assert.ok(!init.body.includes(KEY));
  const body = JSON.parse(init.body);
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.equal(body.generationConfig.responseJsonSchema.additionalProperties, false);
});

test('AI replies are enriched from the library and validated before return', async () => {
  const { fetchImpl } = recorder(() => anthropicReply(goodModelJson()));
  const out = await runAssistant(
    cfg({ ANTHROPIC_API_KEY: KEY }),
    { mode: 'plan', question: '', profile },
    demoAir,
    { fetchImpl },
  );
  assert.equal(out.result.recommendations[0].icon, core.ACTION_BY_ID.clean_room.icon);
});

test('Gemini transient overload retries with Flash-Lite and reports the model that answered', async () => {
  const { calls, fetchImpl } = recorder((url, init, n) =>
    n === 1 ? { ok: false, status: 503, json: async () => ({}) } : geminiReply(goodModelJson()),
  );
  const config = cfg({ GEMINI_API_KEY: KEY, GEMINI_MODEL: 'gemini-3.8-flash' });
  const out = await runAssistant(
    config,
    { mode: 'ask', question: 'How can we reduce indoor smoke?', profile },
    demoAir,
    { fetchImpl },
  );
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /gemini-3\.8-flash:generateContent$/);
  assert.match(calls[1].url, /gemini-3\.5-flash-lite:generateContent$/);
  assert.equal(out.source, 'ai');
  assert.equal(out.model, 'gemini-3.5-flash-lite');
});

const failures = [
  ['upstream 500', () => ({ ok: false, status: 500, json: async () => ({}) }), 'unavailable'],
  [
    'upstream 401 (bad key)',
    () => ({ ok: false, status: 401, json: async () => ({}) }),
    'unavailable',
  ],
  ['upstream 429', () => ({ ok: false, status: 429, json: async () => ({}) }), 'unavailable'],
  [
    'network error',
    () => {
      throw new TypeError('fetch failed');
    },
    'unavailable',
  ],
  [
    'timeout',
    () => {
      const e = new Error('t');
      e.name = 'TimeoutError';
      throw e;
    },
    'unavailable',
  ],
  [
    'invalid provider JSON body',
    () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('invalid JSON');
      },
    }),
    'invalid_response',
  ],
  [
    'non-JSON model text',
    () => ({
      ok: true,
      status: 200,
      json: async () => ({
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Sure! Here you go' }],
      }),
    }),
    'invalid_response',
  ],
  [
    'no text block',
    () => ({ ok: true, status: 200, json: async () => ({ stop_reason: 'end_turn', content: [] }) }),
    'invalid_response',
  ],
  [
    'truncated output',
    () => anthropicReply(goodModelJson(), { stop_reason: 'max_tokens' }),
    'invalid_response',
  ],
  ['refusal', () => anthropicReply({}, { stop_reason: 'refusal' }), 'refused'],
  [
    'schema-violating output',
    () => anthropicReply({ answer: 'hi', recommendations: [{ action: 'x' }], caveat: '' }),
    'invalid_response',
  ],
  [
    'unsafe content (percentages)',
    () => anthropicReply({ ...goodModelJson(), answer: 'A purifier cuts particles by 90%.' }),
    'invalid_response',
  ],
  [
    'fabricated AQI',
    () => anthropicReply({ ...goodModelJson(), answer: 'The AQI is 412 right now.' }),
    'invalid_response',
  ],
];
for (const [name, handler, reason] of failures) {
  test(`model failure (${name}) falls back to labelled local guidance`, async () => {
    const { fetchImpl } = recorder(handler);
    const errors = [];
    const out = await runAssistant(
      cfg({ ANTHROPIC_API_KEY: KEY }),
      { mode: 'plan', question: '', profile },
      demoAir,
      { fetchImpl, onError: (e) => errors.push(e) },
    );
    assert.equal(out.source, 'local');
    assert.equal(out.fallbackReason, reason);
    assert.ok(out.result.recommendations.length >= 2);
    assert.ok(!JSON.stringify(out).includes(KEY));
  });
}

test('urgent symptom questions get safety information and never reach the model', async () => {
  const { calls, fetchImpl } = recorder(() => anthropicReply(goodModelJson()));
  const out = await runAssistant(
    cfg({ ANTHROPIC_API_KEY: KEY }),
    { mode: 'ask', question: "my daughter can't breathe", profile },
    demoAir,
    { fetchImpl },
  );
  assert.equal(out.fallbackReason, 'urgent_safety');
  assert.match(out.result.answer, /emergency/i);
  assert.equal(calls.length, 0);
});

test('a live reading is passed to the model and may be cited exactly', async () => {
  const live = {
    status: 'live',
    aqi: 180,
    band: 'Unhealthy',
    bandIndex: 3,
    updatedAt: '2026-11-28T09:30:00.000Z',
  };
  const { calls, fetchImpl } = recorder(() =>
    anthropicReply({ ...goodModelJson(), answer: 'Modelled AQI is 180 now.' }),
  );
  const out = await runAssistant(
    cfg({ ANTHROPIC_API_KEY: KEY }),
    { mode: 'plan', question: '', profile },
    live,
    { fetchImpl },
  );
  assert.equal(out.source, 'ai');
  assert.equal(
    JSON.parse(JSON.parse(calls[0].init.body).messages[0].content).context.air.us_aqi,
    180,
  );
});

/* ---------- air quality provider ---------- */

const omReply = (aqi, ts) => ({
  ok: true,
  status: 200,
  json: async () => ({ current: { time: ts, interval: 900, us_aqi: aqi } }),
});
const nowSec = NOW / 1000;

test('live AQI disabled: only the labelled illustrative scenario is returned and nothing is fetched', async () => {
  const { calls, fetchImpl } = recorder(() => {
    throw new Error('no');
  });
  const air = await createAirService(cfg(), { fetchImpl, now: () => NOW }).getAir('London, UK');
  assert.equal(air.status, 'demo');
  assert.equal(air.source.name, 'Illustrative demo scenario');
  assert.equal(calls.length, 0);
});

test('live AQI: fresh reading is labelled with source and update time', async () => {
  const { calls, fetchImpl } = recorder(() => omReply(87.4, nowSec - 600));
  const air = await createAirService(cfg({ ENABLE_LIVE_AQI: 'true' }), {
    fetchImpl,
    now: () => NOW,
  }).getAir('London, UK');
  assert.equal(air.status, 'live');
  assert.equal(air.aqi, 87);
  assert.equal(air.band, 'Moderate');
  assert.equal(air.updatedAt, new Date((nowSec - 600) * 1000).toISOString());
  assert.equal(air.ageMinutes, 10);
  assert.match(air.source.url, /open-meteo\.com/);
  assert.match(
    calls[0].url,
    /^https:\/\/air-quality-api\.open-meteo\.com\/v1\/air-quality\?latitude=51\.5074&longitude=-0\.1278&current=us_aqi&timeformat=unixtime$/,
  );
});

test('live AQI: old data is marked stale and not usable for guidance', async () => {
  const { fetchImpl } = recorder(() => omReply(250, nowSec - 6 * 3600));
  const air = await createAirService(cfg({ ENABLE_LIVE_AQI: 'true' }), {
    fetchImpl,
    now: () => NOW,
  }).getAir('Lahore, Pakistan');
  assert.equal(air.status, 'stale');
  assert.equal(core.usableAqi(air), null);
});

test('live AQI: failures and malformed payloads yield "unavailable", never an invented value', async () => {
  const cases = [
    () => ({ ok: false, status: 503, json: async () => ({}) }),
    () => {
      throw new TypeError('offline');
    },
    () => ({ ok: true, status: 200, json: async () => ({}) }),
    () => omReply(null, nowSec),
    () => omReply('abc', nowSec),
    () => omReply(-5, nowSec),
    () => omReply(80, 'not-a-time'),
  ];
  for (const handler of cases) {
    const { fetchImpl } = recorder(handler);
    const air = await createAirService(cfg({ ENABLE_LIVE_AQI: 'true' }), {
      fetchImpl,
      now: () => NOW,
    }).getAir('Mumbai, India');
    assert.equal(air.status, 'unavailable');
    assert.equal(air.aqi, null);
  }
});

test('live AQI: results are cached and a cached value ages into "stale" if the provider later fails', async () => {
  let t = NOW;
  let fail = false;
  const { calls, fetchImpl } = recorder(() =>
    fail ? { ok: false, status: 500, json: async () => ({}) } : omReply(100, nowSec),
  );
  const svc = createAirService(cfg({ ENABLE_LIVE_AQI: 'true', AQI_CACHE_MINUTES: '10' }), {
    fetchImpl,
    now: () => t,
  });
  await svc.getAir('London, UK');
  await svc.getAir('London, UK');
  assert.equal(calls.length, 1);
  fail = true;
  t = NOW + 4 * 3600 * 1000;
  const later = await svc.getAir('London, UK');
  assert.equal(calls.length, 2);
  assert.equal(later.status, 'stale');
});

test('live AQI: simultaneous requests for one city share a provider call', async () => {
  let releaseFetch;
  const upstream = new Promise((resolve) => {
    releaseFetch = resolve;
  });
  const { calls, fetchImpl } = recorder(() => upstream);
  const svc = createAirService(cfg({ ENABLE_LIVE_AQI: 'true' }), {
    fetchImpl,
    now: () => NOW,
  });

  const first = svc.getAir('London, UK');
  const second = svc.getAir('London, UK');
  assert.equal(calls.length, 1);
  releaseFetch(omReply(100, nowSec));
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.status, 'live');
  assert.equal(b.status, 'live');
  assert.equal(a.aqi, b.aqi);
});

/* ---------- HTTP layer ---------- */

async function withServer(env, deps, fn) {
  const server = createApp(cfg(env), { log: () => {}, now: () => NOW, ...deps });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    await new Promise((r) => server.close(r));
  }
}
const post = (base, body, headers = { 'content-type': 'application/json' }) =>
  fetch(`${base}/api/assistant`, {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

test('HTTP: happy path without a key returns labelled local fallback', async () => {
  await withServer({}, {}, async (base) => {
    const res = await post(base, { mode: 'plan', profile });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const j = await res.json();
    assert.equal(j.source, 'local');
    assert.equal(j.fallbackReason, 'not_configured');
  });
});

test('HTTP: input validation, content-type, size and method errors', async () => {
  await withServer({ MAX_BODY_BYTES: '1024' }, {}, async (base) => {
    assert.equal((await post(base, { mode: 'ask', profile })).status, 400);
    assert.equal((await post(base, '{not json')).status, 400);
    assert.equal(
      (await post(base, { mode: 'plan', profile }, { 'content-type': 'text/plain' })).status,
      415,
    );
    const big = await post(base, { mode: 'ask', question: 'a'.repeat(5000), profile });
    assert.equal(big.status, 413);
    const chunks = new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.alloc(600));
        controller.enqueue(Buffer.alloc(600));
        controller.close();
      },
    });
    const streamed = await fetch(`${base}/api/assistant`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: chunks,
      duplex: 'half',
    });
    assert.equal(streamed.status, 413);
    assert.equal((await fetch(`${base}/api/assistant`)).status, 405);
    assert.equal((await fetch(`${base}/api/nope`)).status, 404);
    const bad = await (
      await post(base, { mode: 'plan', profile: { ...profile, city: 'x' } })
    ).json();
    assert.equal(bad.error.code, 'invalid_request');
  });
});

test('HTTP: rate limiting returns 429 with Retry-After', async () => {
  await withServer({ RATE_LIMIT_PER_MINUTE: '2' }, {}, async (base) => {
    for (let i = 0; i < 2; i++)
      assert.equal((await post(base, { mode: 'plan', profile })).status, 200);
    const res = await post(base, { mode: 'plan', profile });
    assert.equal(res.status, 429);
    assert.ok(Number(res.headers.get('retry-after')) > 0);
  });
});

test('HTTP: an empty forwarded address uses the socket address for rate limiting', async () => {
  await withServer({ TRUST_PROXY: 'true', RATE_LIMIT_PER_MINUTE: '1' }, {}, async (base) => {
    const first = await post(
      base,
      { mode: 'plan', profile },
      {
        'content-type': 'application/json',
        'x-forwarded-for': ' , 203.0.113.1',
      },
    );
    assert.equal(first.status, 200);
    const second = await post(base, { mode: 'plan', profile });
    assert.equal(second.status, 429);
  });
});

test('HTTP: AI outage is still a 200 with a labelled fallback', async () => {
  const { fetchImpl } = recorder(() => ({ ok: false, status: 503, json: async () => ({}) }));
  await withServer({ ANTHROPIC_API_KEY: KEY }, { fetchImpl }, async (base) => {
    const j = await (
      await post(base, { mode: 'ask', question: 'Is cooking a problem?', profile })
    ).json();
    assert.equal(j.source, 'local');
    assert.equal(j.fallbackReason, 'unavailable');
    assert.ok(!JSON.stringify(j).includes(KEY));
  });
});

test('HTTP: /api/config never reveals the key; /api/aqi only accepts known cities', async () => {
  await withServer({ ANTHROPIC_API_KEY: KEY }, {}, async (base) => {
    const text = await (await fetch(`${base}/api/config`)).text();
    assert.ok(!text.includes(KEY));
    const j = JSON.parse(text);
    assert.equal(j.ai.configured, true);
    assert.equal(j.aqi.mode, 'demo');
    assert.equal(
      (await fetch(`${base}/api/aqi?city=${encodeURIComponent('Atlantis')}`)).status,
      400,
    );
    assert.equal((await fetch(`${base}/api/aqi?lat=1&lon=2`)).status, 400);
    const demo = await (
      await fetch(`${base}/api/aqi?city=${encodeURIComponent('London, UK')}`)
    ).json();
    assert.equal(demo.status, 'demo');
  });
});

test('HTTP: Gemini configuration status exposes provider/model but never the key', async () => {
  await withServer({ GEMINI_API_KEY: KEY }, {}, async (base) => {
    const text = await (await fetch(`${base}/api/config`)).text();
    assert.ok(!text.includes(KEY));
    const j = JSON.parse(text);
    assert.equal(j.ai.configured, true);
    assert.equal(j.ai.provider, 'gemini');
    assert.equal(j.ai.model, 'gemini-3.5-flash-lite');
  });
});

test('HTTP: static files are served with security headers; secrets and traversal are blocked', async () => {
  fs.writeFileSync(path.join(__dirname, '..', '.env.test-probe'), 'ANTHROPIC_API_KEY=leak');
  try {
    await withServer({}, {}, async (base) => {
      const home = await fetch(base);
      assert.equal(home.status, 200);
      assert.match(home.headers.get('content-security-policy'), /default-src 'self'/);
      assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
      const head = await fetch(base, { method: 'HEAD' });
      assert.equal(head.status, 200);
      assert.match(head.headers.get('content-type'), /text\/html/);
      assert.equal((await head.text()).length, 0);
      const wrongMethod = await fetch(base, { method: 'POST' });
      assert.equal(wrongMethod.status, 405);
      assert.equal(wrongMethod.headers.get('allow'), 'GET, HEAD');
      assert.equal((await fetch(`${base}/%`)).status, 400);
      for (const p of [
        '/.env',
        '/.env.test-probe',
        '/server.js',
        '/package.json',
        '/src/config.js',
        '/../server.js',
        '/%2e%2e/server.js',
        '/..%2f..%2fetc/passwd',
        '/public/../server.js',
      ]) {
        const r = await fetch(base + p);
        assert.ok(r.status === 404 || r.status === 400, `${p} -> ${r.status}`);
        assert.ok(!(await r.text()).includes('require('), p);
      }
      assert.equal((await fetch(`${base}/core.js`)).status, 200);
    });
  } finally {
    fs.unlinkSync(path.join(__dirname, '..', '.env.test-probe'));
  }
});

test('no secrets or provider keys are present anywhere in browser-delivered files', () => {
  const dir = path.join(__dirname, '..', 'public');
  for (const f of fs.readdirSync(dir)) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.ok(
      !/ANTHROPIC_API_KEY|GEMINI_API_KEY|sk-ant-|x-api-key|x-goog-api-key|api\.anthropic\.com|generativelanguage\.googleapis\.com/i.test(
        text,
      ),
      f,
    );
  }
});

test('configuration defaults: AI off, live AQI off, localhost only', () => {
  const c = loadConfig({});
  assert.equal(c.anthropicKey, '');
  assert.equal(c.enableLiveAqi, false);
  assert.equal(c.host, '127.0.0.1');
});
