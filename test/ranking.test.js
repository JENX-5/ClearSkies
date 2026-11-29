'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../public/core.js');

const base = { ...core.DEFAULT_PROFILE };
const demo = (aqi) => ({ status: 'demo', aqi });
const ids = (ctx, limit = 20) => core.rankActions(ctx, { limit }).map((r) => r.action.id);

test('aqiBand follows US AQI category boundaries', () => {
  const cases = [
    [0, 'Good'],
    [50, 'Good'],
    [51, 'Moderate'],
    [100, 'Moderate'],
    [101, 'Unhealthy for sensitive groups'],
    [150, 'Unhealthy for sensitive groups'],
    [151, 'Unhealthy'],
    [200, 'Unhealthy'],
    [201, 'Very unhealthy'],
    [300, 'Very unhealthy'],
    [301, 'Hazardous'],
  ];
  for (const [aqi, label] of cases) assert.equal(core.aqiBand(aqi).label, label, `AQI ${aqi}`);
  assert.equal(core.aqiBand(NaN), null);
  assert.equal(core.aqiBand(null), null);
});

test('ranking is deterministic and stable across calls', () => {
  const ctx = { ...base, air: demo(286) };
  assert.deepEqual(ids(ctx), ids(ctx));
  const scores = core.rankActions(ctx, { limit: 20 }).map((r) => r.score);
  assert.deepEqual(
    scores,
    [...scores].sort((a, b) => b - a),
  );
});

test('severe air plus a child with asthma ranks the clean-air room first', () => {
  assert.equal(ids({ ...base, care: 'child', air: demo(286) })[0], 'clean_room');
});

test('every ranked item explains itself with notes when boosted', () => {
  const r = core
    .rankActions({ ...base, routine: 'commute', air: demo(286) }, { limit: 20 })
    .find((x) => x.action.id === 'combine_trips');
  assert.ok(r.notes.some((n) => /commute/i.test(n)));
});

test('budget "free" never surfaces paid actions; "flexible" can', () => {
  const free = ids({ ...base, budget: 'free', purifier: 'none', air: demo(286) });
  for (const id of free) assert.equal(core.ACTION_BY_ID[id].cost, 'free', id);
  assert.ok(!free.includes('consider_purifier'));
  assert.ok(
    ids({ ...base, budget: 'flexible', purifier: 'none', air: demo(286) }).includes(
      'consider_purifier',
    ),
  );
});

test('purifier actions respect whether the household owns one', () => {
  const has = ids({ ...base, purifier: 'has', budget: 'flexible', air: demo(200) });
  assert.ok(has.includes('run_purifier'));
  assert.ok(!has.includes('consider_purifier'));
  const none = ids({ ...base, purifier: 'none', budget: 'flexible', air: demo(200) });
  assert.ok(!none.includes('run_purifier'));
});

test('solid-fuel cooking pushes smoke-source advice into the top three', () => {
  assert.ok(
    ids({ ...base, cooking: 'solid_fuel', air: demo(200) }, 3).includes('reduce_smoke_sources'),
  );
  assert.ok(
    !ids({ ...base, cooking: 'electric', air: demo(200) }, 3).includes('reduce_smoke_sources'),
  );
});

test('travel routine tailors trip advice', () => {
  const rider = ids({ ...base, travel: 'two_wheeler', routine: 'commute', air: demo(250) });
  assert.ok(rider.includes('quieter_route'));
  const homebody = { ...base, travel: 'mostly_home', routine: 'home', air: demo(250) };
  assert.ok(!ids(homebody).includes('quieter_route'));
  assert.ok(
    ids(homebody).indexOf('combine_trips') >
      ids({ ...base, routine: 'commute', air: demo(250) }).indexOf('combine_trips'),
  );
});

test('missing, unavailable or stale readings are treated as unknown and prompt a local check', () => {
  for (const air of [
    undefined,
    { status: 'unavailable', aqi: null },
    { status: 'stale', aqi: 280 },
    { status: 'loading', aqi: null },
  ]) {
    const top = ids({ ...base, air }, 4);
    assert.ok(top.includes('check_reading'), JSON.stringify(air));
  }
  assert.equal(core.usableAqi({ status: 'stale', aqi: 280 }), null);
  assert.equal(core.usableAqi({ status: 'live', aqi: 120 }), 120);
});

test('low outdoor AQI demotes mask and shifting advice', () => {
  const good = ids({ ...base, routine: 'outdoor', air: demo(40) });
  assert.ok(!good.includes('respirator'));
  assert.ok(
    good.indexOf('shift_activity') >
      ids({ ...base, routine: 'outdoor', air: demo(250) }).indexOf('shift_activity'),
  );
});

test('care plan only for households with extra-care needs', () => {
  assert.ok(!ids({ ...base, care: 'none', air: demo(200) }).includes('care_plan'));
  assert.ok(ids({ ...base, care: 'older', air: demo(200) }).includes('care_plan'));
});

test('invalid profile values fall back to defaults instead of breaking ranking', () => {
  const p = core.normalizeProfile({ city: 'Atlantis', size: '99', care: '<script>', budget: null });
  assert.deepEqual(p, core.DEFAULT_PROFILE);
  assert.ok(core.rankActions({ city: 'Atlantis', air: demo(100) }).length > 0);
});

test('impactTiles explains relevant actions and completed choices without invented totals', () => {
  const suggested = core.impactTiles(base, [], demo(286));
  assert.equal(suggested.length, 4);
  assert.match(suggested[0][0], /^Consider: /);
  assert.ok(suggested.every((tile) => /Likely|Shared|Helps|Effect uncertain/.test(tile[1])));
  const completed = core.impactTiles(base, new Set(['combine_trips']), demo(286));
  assert.equal(completed.length, 1);
  assert.match(completed[0][0], /^Done: Combine trips/);
  assert.match(completed[0][1], /Fewer separate vehicle trips/);
});

test('completed daily actions expire when the local calendar day changes', () => {
  const first = core.localDayKey(new Date(2026, 10, 29, 23, 59));
  const next = core.localDayKey(new Date(2026, 10, 30, 0, 1));
  assert.notEqual(first, next);
  const saved = { day: first, actions: ['clean_room'] };
  assert.deepEqual(core.restoreDailyDone(saved, first), ['clean_room']);
  assert.deepEqual(core.restoreDailyDone(saved, next), []);
  assert.deepEqual(core.restoreDailyDone(['clean_room'], next), []);
});

test('owning a purifier during a high-AQI day puts "run your purifier" in the top four', () => {
  assert.ok(ids({ ...base, purifier: 'has', air: demo(286) }, 4).includes('run_purifier'));
  assert.ok(!ids({ ...base, purifier: 'has', air: demo(40) }, 4).includes('run_purifier'));
});
