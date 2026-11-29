'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../public/core.js');

const profile = { ...core.DEFAULT_PROFILE };
const rec = (over = {}) => ({
  based_on: 'clean_room',
  action: 'Close the bedroom door and keep windows shut',
  reason: 'A smaller closed room is easier to keep cleaner.',
  when: 'anytime',
  impact_direction: 'lower_indoor_particles',
  cost: 'free',
  safety_caveat: '',
  ...over,
});
const result = (over = {}) => ({
  answer: 'Here is a gentle plan for today.',
  recommendations: [
    rec(),
    rec({ action: 'Cook with lids and vent smoke outside', based_on: 'vent_cooking' }),
  ],
  caveat: '',
  ...over,
});
const plan = (raw, opts = {}) =>
  core.validateAssistantResult(raw, { mode: 'plan', allowedAqi: [], ...opts });

/* ---- request validation ---- */
test('validateRequest accepts valid plan and ask requests', () => {
  assert.ok(core.validateRequest({ mode: 'plan', profile }).ok);
  const r = core.validateRequest({
    mode: 'ask',
    question: '  Can   my child play outside? ',
    profile,
  });
  assert.ok(r.ok);
  assert.equal(r.value.question, 'Can my child play outside?');
});

test('validateRequest rejects malformed bodies', () => {
  for (const body of [null, [], 'x', 5]) assert.equal(core.validateRequest(body).ok, false);
  assert.equal(core.validateRequest({ mode: 'chat', profile }).ok, false);
  assert.equal(core.validateRequest({ mode: 'plan' }).ok, false);
  assert.equal(
    core.validateRequest({ mode: 'plan', profile, extra: 1 }).ok,
    false,
    'unknown top-level field',
  );
  assert.equal(
    core.validateRequest({ mode: 'plan', profile: { ...profile, name: 'Asha' } }).ok,
    false,
    'unknown profile field (no free-text PII)',
  );
});

test('validateRequest enforces allowed enum values', () => {
  for (const [k, v] of [
    ['city', 'Atlantis'],
    ['care', 'diabetes'],
    ['budget', 'unlimited'],
    ['size', '9'],
    ['travel', {}],
  ]) {
    assert.equal(
      core.validateRequest({ mode: 'plan', profile: { ...profile, [k]: v } }).ok,
      false,
      k,
    );
  }
  assert.ok(
    core.validateRequest({ mode: 'plan', profile: { ...profile, size: 4 } }).ok,
    'numeric size is normalised',
  );
});

test('validateRequest enforces question rules', () => {
  assert.equal(core.validateRequest({ mode: 'ask', profile }).ok, false);
  assert.equal(core.validateRequest({ mode: 'ask', question: '   ', profile }).ok, false);
  assert.equal(
    core.validateRequest({ mode: 'ask', question: 'x'.repeat(core.LIMITS.question + 1), profile })
      .ok,
    false,
  );
  assert.ok(
    core.validateRequest({ mode: 'ask', question: 'x'.repeat(core.LIMITS.question), profile }).ok,
  );
  assert.equal(core.validateRequest({ mode: 'ask', question: 123, profile }).ok, false);
  assert.equal(core.validateRequest({ mode: 'plan', question: 'hi', profile }).ok, false);
});

test('sanitizeText strips control and bidi characters', () => {
  assert.equal(core.sanitizeText('a\u0000b\u202Ec\n\n d\u200B'), 'a b c d');
});

/* ---- model context minimisation ---- */
test('model context contains only allow-listed household facts', () => {
  const cands = core.rankActions({ ...profile, air: core.demoAir(profile.city) }, { limit: 5 });
  const ctx = core.buildModelContext(
    { ...profile, name: 'Asha', address: '1 Main St' },
    core.demoAir(profile.city),
    cands,
  );
  assert.deepEqual(Object.keys(ctx).sort(), ['air', 'candidate_actions', 'household', 'region']);
  assert.deepEqual(Object.keys(ctx.household).sort(), [
    'budget',
    'cooking_fuel',
    'extra_care',
    'has_air_purifier',
    'routine_today',
    'size',
    'travel_mode',
  ]);
  const json = JSON.stringify(ctx);
  assert.ok(!json.includes('Asha') && !json.includes('Main St'));
});

test('demo and unavailable readings never expose an AQI number to the model', () => {
  assert.equal(core.buildModelContext(profile, core.demoAir(profile.city), []).air.us_aqi, null);
  assert.equal(
    core.buildModelContext(profile, { status: 'unavailable', aqi: null }, []).air.status,
    'unavailable',
  );
  const live = core.buildModelContext(
    profile,
    { status: 'live', aqi: 120, updatedAt: '2026-11-28T08:00:00.000Z' },
    [],
  );
  assert.equal(live.air.us_aqi, 120);
  assert.equal(core.buildModelContext(profile, { status: 'stale', aqi: 120 }, []).air.us_aqi, null);
});

test('response schema is closed and lists candidate ids', () => {
  const s = core.buildResponseSchema(['clean_room', 'check_reading']);
  assert.equal(s.additionalProperties, false);
  assert.equal(s.properties.recommendations.items.additionalProperties, false);
  assert.deepEqual(s.properties.recommendations.items.properties.based_on.enum, [
    'clean_room',
    'check_reading',
    'other',
  ]);
  assert.deepEqual(s.properties.recommendations.items.required.sort(), [
    'action',
    'based_on',
    'cost',
    'impact_direction',
    'reason',
    'safety_caveat',
    'when',
  ]);
});

/* ---- response validation ---- */
test('valid structured result passes and keeps only whitelisted fields', () => {
  const r = plan({
    ...result(),
    junk: '<img onerror=x>',
    recommendations: [rec({ extra: 'x' }), rec({ action: 'Another action here' })],
  });
  assert.ok(r.ok, JSON.stringify(r.errors));
  assert.equal(r.value.junk, undefined);
  assert.equal(r.value.recommendations[0].extra, undefined);
  assert.equal(r.value.recommendations.length, 2);
});

test('enum values are matched case-insensitively; unknown based_on becomes "other"', () => {
  const r = plan(
    result({
      recommendations: [
        rec({ when: 'Morning', cost: 'FREE', based_on: 'made_up' }),
        rec({ action: 'Second thing to do' }),
      ],
    }),
  );
  assert.ok(r.ok);
  assert.equal(r.value.recommendations[0].when, 'morning');
  assert.equal(r.value.recommendations[0].cost, 'free');
  assert.equal(r.value.recommendations[0].based_on, 'other');
});

test('structural problems are rejected', () => {
  assert.equal(plan(null).ok, false);
  assert.equal(plan([]).ok, false);
  assert.equal(plan({ ...result(), answer: undefined }).ok, false);
  assert.equal(plan({ ...result(), recommendations: 'nope' }).ok, false);
  assert.equal(
    plan(
      result({
        recommendations: [
          rec({ impact_direction: 'cures_everything' }),
          rec({ action: 'b action' }),
        ],
      }),
    ).ok,
    false,
  );
  assert.equal(
    plan(result({ recommendations: [rec({ cost: 'cheap' }), rec({ action: 'b action' })] })).ok,
    false,
  );
  assert.equal(
    plan(result({ recommendations: [rec({ action: '' }), rec({ action: 'b action' })] })).ok,
    false,
  );
  assert.equal(plan(result({ answer: 'x'.repeat(core.LIMITS.answer + 1) })).ok, false);
});

test('plan needs 2-5 recommendations; ask allows 0-3', () => {
  assert.equal(plan(result({ recommendations: [rec()] })).ok, false);
  assert.equal(
    plan(
      result({
        recommendations: Array.from({ length: 6 }, (_, i) => rec({ action: `Action number ${i}` })),
      }),
    ).ok,
    false,
  );
  assert.ok(core.validateAssistantResult(result({ recommendations: [] }), { mode: 'ask' }).ok);
  assert.equal(
    core.validateAssistantResult(
      result({
        recommendations: Array.from({ length: 4 }, (_, i) => rec({ action: `Action ${i}` })),
      }),
      { mode: 'ask' },
    ).ok,
    false,
  );
});

test('duplicate actions are collapsed', () => {
  const r = core.validateAssistantResult(result({ recommendations: [rec(), rec()] }), {
    mode: 'ask',
  });
  assert.ok(r.ok);
  assert.equal(r.value.recommendations.length, 1);
});

test('unsafe health or dosage claims are rejected', () => {
  const bad = [
    'Your child probably has asthma, so keep inside.',
    'This will prevent an asthma attack.',
    'This is guaranteed to protect you.',
    'Double your inhaler dose on bad days.',
    'Take 200 mg of ibuprofen.',
    'A purifier cuts particles by 90%.',
    'Levels are 150 µg/m³ right now.',
  ];
  for (const text of bad) {
    assert.equal(plan(result({ answer: text })).ok, false, text);
    assert.equal(
      plan(result({ recommendations: [rec({ reason: text }), rec({ action: 'b action' })] })).ok,
      false,
      `reason: ${text}`,
    );
    assert.equal(
      plan(result({ recommendations: [rec({ safety_caveat: text }), rec({ action: 'b action' })] }))
        .ok,
      false,
      `caveat: ${text}`,
    );
  }
});

test('cautious wording such as "this is not a diagnosis" is allowed', () => {
  assert.ok(
    plan(
      result({
        caveat: 'This is general information, not a diagnosis. Follow your clinician’s care plan.',
      }),
    ).ok,
  );
});

test('invented live readings are rejected; the exact live value is allowed', () => {
  assert.equal(plan(result({ answer: 'The AQI is 312 right now.' }), { allowedAqi: [] }).ok, false);
  assert.equal(
    plan(result({ answer: 'Right now it is 312 on the AQI.' }), { allowedAqi: [] }).ok,
    false,
  );
  assert.equal(plan(result({ answer: 'AQI: 150 today.' }), { allowedAqi: [120] }).ok, false);
  assert.ok(plan(result({ answer: 'The modelled AQI is 120 today.' }), { allowedAqi: [120] }).ok);
  assert.ok(plan(result({ answer: 'Check the AQI before heading out.' })).ok);
  assert.equal(core.containsUnsupportedReading('AQI 99', [99]), false);
});

test('model text is plain data: HTML is kept as text, never interpreted by validation', () => {
  const r = plan(result({ answer: 'Use <b>care</b> outside.' }));
  assert.ok(r.ok);
  assert.equal(r.value.answer, 'Use <b>care</b> outside.'); // UI renders with textContent
});

test('urgent symptom wording is detected', () => {
  for (const t of [
    "my son can't breathe",
    'chest pain after walking',
    'is this an asthma attack?',
    'He has trouble breathing',
    'lips turning blue',
  ])
    assert.ok(core.detectUrgent(t), t);
  for (const t of ['Can my child play outside?', 'best purifier?', 'how to cook with less smoke'])
    assert.equal(core.detectUrgent(t), false, t);
});

test('local answers are labelled by reading status and never claim a live value for demo data', () => {
  const demo = core.localAnswer('My child has sports after school', {
    ...profile,
    air: core.demoAir(profile.city),
  });
  assert.match(demo.answer, /illustrative demo scenario/);
  assert.match(demo.answer, /not a live reading/);
  const none = core.localAnswer('My child has sports after school', {
    ...profile,
    air: { status: 'unavailable', aqi: null },
  });
  assert.match(none.answer, /no current reading/);
  assert.doesNotMatch(none.answer, /AQI \d/);
});
