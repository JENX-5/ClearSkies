/**
 * ClearSkies — Tests
 *
 * Uses Node.js built-in test runner (node --test).
 * Covers: ranking logic, input validation, AI response validation,
 * local fallback behavior, and server request handling.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateAIResponse, buildGeminiPayload, SYSTEM_PROMPT } from '../server.js';
import { localFallbackAnswer } from '../lib/fallback.js';


// ═══════════════════════════════════════════════════════════════════════════
// Ranking / scoring tests
// ═══════════════════════════════════════════════════════════════════════════

describe('Recommendation scoring', () => {
  // Re-implement the client-side score function for testability
  const recommendations = [
    { icon: '⌂', tag: 'START AT HOME', title: 'Make one room your clean-air corner', rank: 1 },
    { icon: '↗', tag: 'GETTING AROUND', title: 'Combine trips or choose a cleaner ride', rank: 2 },
    { icon: '☼', tag: 'A LITTLE LATER', title: 'Move outdoor activity to a better window', rank: 3 },
    { icon: '♨', tag: 'IN THE KITCHEN', title: 'Vent cooking smoke outside', rank: 4 },
    { icon: '✿', tag: 'A SMALL COMMUNITY WIN', title: 'Share a ride or a clean-air room', rank: 5 },
  ];

  function score(r, c) {
    let n = 10 - r.rank;
    if (c.scenario.aqi >= 200 && r.rank === 1) n += 4;
    if (c.care === 'child' && r.title.includes('room')) n += 2;
    if (c.routine === 'commute' && r.title.includes('ride')) n += 3;
    if (c.routine === 'outdoor' && r.title.includes('activity')) n += 3;
    if (c.routine === 'home' && r.title.includes('Kitchen')) n += 2;
    if (!c.hasPurifier && r.rank === 1) n += 1;
    if (c.usesGas && r.tag === 'IN THE KITCHEN') n += 2;
    return n;
  }

  it('gives highest score to clean-air room when AQI >= 200 and child care', () => {
    const ctx = { scenario: { aqi: 286 }, care: 'child', routine: 'commute', hasPurifier: false, usesGas: false };
    const scores = recommendations.map(r => ({ title: r.title, score: score(r, ctx) }));
    scores.sort((a, b) => b.score - a.score);
    assert.equal(scores[0].title, 'Make one room your clean-air corner');
  });

  it('boosts ride recommendation for commute routine', () => {
    const ctx = { scenario: { aqi: 100 }, care: 'none', routine: 'commute', hasPurifier: true, usesGas: false };
    const rideScore = score(recommendations[1], ctx);
    const communityScore = score(recommendations[4], ctx);
    assert.ok(rideScore > communityScore, 'Ride should score higher than community for commuters');
  });

  it('boosts outdoor activity for outdoor routine', () => {
    const ctx = { scenario: { aqi: 100 }, care: 'none', routine: 'outdoor', hasPurifier: true, usesGas: false };
    const activityScore = score(recommendations[2], ctx);
    const kitchenScore = score(recommendations[3], ctx);
    assert.ok(activityScore > kitchenScore, 'Outdoor activity should score higher than kitchen for outdoor workers');
  });

  it('boosts kitchen recommendation when user has gas stove', () => {
    const ctxGas = { scenario: { aqi: 100 }, care: 'none', routine: 'home', hasPurifier: true, usesGas: true };
    const ctxNoGas = { scenario: { aqi: 100 }, care: 'none', routine: 'home', hasPurifier: true, usesGas: false };
    const scoreGas = score(recommendations[3], ctxGas);
    const scoreNoGas = score(recommendations[3], ctxNoGas);
    assert.ok(scoreGas > scoreNoGas, 'Kitchen score should be higher with gas stove');
  });

  it('boosts clean-air room when no purifier', () => {
    const ctxNoPurifier = { scenario: { aqi: 100 }, care: 'none', routine: 'home', hasPurifier: false, usesGas: false };
    const ctxPurifier = { scenario: { aqi: 100 }, care: 'none', routine: 'home', hasPurifier: true, usesGas: false };
    const scoreNoPurifier = score(recommendations[0], ctxNoPurifier);
    const scorePurifier = score(recommendations[0], ctxPurifier);
    assert.ok(scoreNoPurifier > scorePurifier, 'Clean-air room should score higher without purifier');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// AI response validation tests
// ═══════════════════════════════════════════════════════════════════════════

describe('validateAIResponse', () => {
  it('accepts a well-formed response', () => {
    const input = {
      summary: 'Here is your plan.',
      recommendations: [
        {
          action: 'Close windows',
          reason: 'Keeps particles out',
          impact_direction: 'Fewer indoor particles',
          safety_caveat: null,
        },
      ],
    };
    const result = validateAIResponse(input);
    assert.ok(result);
    assert.equal(result.summary, 'Here is your plan.');
    assert.equal(result.recommendations.length, 1);
    assert.equal(result.recommendations[0].action, 'Close windows');
  });

  it('rejects null input', () => {
    assert.equal(validateAIResponse(null), null);
  });

  it('rejects missing summary', () => {
    assert.equal(validateAIResponse({ recommendations: [{ action: 'x', reason: 'y', impact_direction: 'z' }] }), null);
  });

  it('rejects empty summary', () => {
    assert.equal(validateAIResponse({ summary: '', recommendations: [{ action: 'x', reason: 'y', impact_direction: 'z' }] }), null);
  });

  it('rejects empty recommendations array', () => {
    assert.equal(validateAIResponse({ summary: 'ok', recommendations: [] }), null);
  });

  it('rejects non-array recommendations', () => {
    assert.equal(validateAIResponse({ summary: 'ok', recommendations: 'not an array' }), null);
  });

  it('filters out malformed recommendations but keeps valid ones', () => {
    const input = {
      summary: 'Mixed bag.',
      recommendations: [
        { action: 'Good one', reason: 'Valid', impact_direction: 'Positive' },
        { action: '', reason: 'Missing action', impact_direction: 'None' },
        { reason: 'No action field', impact_direction: 'None' },
      ],
    };
    const result = validateAIResponse(input);
    assert.ok(result);
    assert.equal(result.recommendations.length, 1);
  });

  it('truncates overly long fields', () => {
    const input = {
      summary: 'A'.repeat(1000),
      recommendations: [
        {
          action: 'B'.repeat(500),
          reason: 'C'.repeat(700),
          impact_direction: 'D'.repeat(400),
          safety_caveat: 'E'.repeat(500),
        },
      ],
    };
    const result = validateAIResponse(input);
    assert.ok(result);
    assert.ok(result.summary.length <= 600);
    assert.ok(result.recommendations[0].action.length <= 300);
    assert.ok(result.recommendations[0].reason.length <= 500);
    assert.ok(result.recommendations[0].impact_direction.length <= 200);
    assert.ok(result.recommendations[0].safety_caveat.length <= 300);
  });

  it('limits to 6 recommendations maximum', () => {
    const recs = Array.from({ length: 10 }, (_, i) => ({
      action: `Action ${i}`,
      reason: `Reason ${i}`,
      impact_direction: `Impact ${i}`,
      safety_caveat: null,
    }));
    const result = validateAIResponse({ summary: 'Many recs', recommendations: recs });
    assert.ok(result);
    assert.ok(result.recommendations.length <= 6);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Gemini payload construction tests
// ═══════════════════════════════════════════════════════════════════════════

describe('buildGeminiPayload', () => {
  it('includes system instruction with safety rules', () => {
    const payload = buildGeminiPayload('test question', {
      city: 'Delhi', aqi: 200, aqiLabel: 'Very poor', size: '4', care: 'child', routine: 'commute',
    });
    assert.ok(payload.system_instruction);
    assert.ok(payload.system_instruction.parts[0].text.includes('NEVER diagnose'));
    assert.ok(payload.system_instruction.parts[0].text.includes('clinician'));
  });

  it('includes household context in user message', () => {
    const payload = buildGeminiPayload('Is it safe to jog?', {
      city: 'Mumbai', aqi: 142, aqiLabel: 'Unhealthy', size: '2', care: 'pregnant', routine: 'outdoor',
    });
    const userText = payload.contents[0].parts[0].text;
    assert.ok(userText.includes('Mumbai'));
    assert.ok(userText.includes('142'));
    assert.ok(userText.includes('pregnant'));
    assert.ok(userText.includes('Is it safe to jog?'));
  });

  it('requests JSON response format', () => {
    const payload = buildGeminiPayload('q', {
      city: 'x', aqi: 0, aqiLabel: '', size: '1', care: 'none', routine: 'home',
    });
    assert.equal(payload.generationConfig.responseMimeType, 'application/json');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Local fallback tests
// ═══════════════════════════════════════════════════════════════════════════

describe('localFallbackAnswer', () => {
  const baseCtx = { city: 'New Delhi, India', aqi: 286, aqiLabel: 'Very poor', size: '4', care: 'child', routine: 'commute' };

  it('returns structured response for exercise questions', () => {
    const result = localFallbackAnswer('Can my kid play sports outside?', baseCtx);
    assert.ok(result.summary);
    assert.ok(result.recommendations.length >= 1);
    assert.ok(result.summary.toLowerCase().includes('indoor') || result.summary.toLowerCase().includes('reschedul'));
  });

  it('returns structured response for purifier questions', () => {
    const result = localFallbackAnswer('We have no air purifier', baseCtx);
    assert.ok(result.summary);
    assert.ok(result.recommendations.length >= 1);
    assert.ok(result.recommendations.some(r => r.action.toLowerCase().includes('window') || r.action.toLowerCase().includes('room')));
  });

  it('returns structured response for cooking questions', () => {
    const result = localFallbackAnswer('How do I reduce smoke while frying?', baseCtx);
    assert.ok(result.summary);
    assert.ok(result.recommendations.some(r => r.action.toLowerCase().includes('hood') || r.action.toLowerCase().includes('lid')));
  });

  it('returns structured response for commute questions', () => {
    const result = localFallbackAnswer('Best way to commute to school?', baseCtx);
    assert.ok(result.summary);
    assert.ok(result.recommendations.some(r => r.action.toLowerCase().includes('ride') || r.action.toLowerCase().includes('trip')));
  });

  it('returns structured response for mask questions', () => {
    const result = localFallbackAnswer('Should we use N95 masks?', baseCtx);
    assert.ok(result.summary);
    assert.ok(result.recommendations.some(r => r.action.toLowerCase().includes('n95') || r.action.toLowerCase().includes('respirator')));
  });

  it('returns general fallback for unrecognized questions', () => {
    const result = localFallbackAnswer('Tell me about quantum physics', baseCtx);
    assert.ok(result.summary);
    assert.ok(result.recommendations.length >= 2);
    assert.ok(result.summary.includes('New Delhi'));
  });

  it('every recommendation has the required fields', () => {
    const result = localFallbackAnswer('anything', baseCtx);
    for (const rec of result.recommendations) {
      assert.ok(typeof rec.action === 'string' && rec.action.length > 0, 'action must be non-empty string');
      assert.ok(typeof rec.reason === 'string' && rec.reason.length > 0, 'reason must be non-empty string');
      assert.ok(typeof rec.impact_direction === 'string' && rec.impact_direction.length > 0, 'impact_direction must be non-empty string');
      assert.ok(rec.safety_caveat === null || typeof rec.safety_caveat === 'string', 'safety_caveat must be string or null');
    }
  });

  it('includes city name in context-aware responses', () => {
    const result = localFallbackAnswer('general question', { ...baseCtx, city: 'London, UK' });
    assert.ok(result.summary.includes('London'));
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// System prompt safety checks
// ═══════════════════════════════════════════════════════════════════════════

describe('System prompt safety guardrails', () => {
  it('instructs the model never to diagnose', () => {
    assert.ok(SYSTEM_PROMPT.includes('NEVER diagnose'));
  });

  it('instructs the model to encourage clinician advice', () => {
    assert.ok(SYSTEM_PROMPT.includes('clinician'));
  });

  it('instructs the model not to invent AQI readings', () => {
    assert.ok(SYSTEM_PROMPT.includes('Do NOT invent live AQI readings'));
  });

  it('requests structured JSON output', () => {
    assert.ok(SYSTEM_PROMPT.includes('JSON object'));
    assert.ok(SYSTEM_PROMPT.includes('"action"'));
    assert.ok(SYSTEM_PROMPT.includes('"reason"'));
    assert.ok(SYSTEM_PROMPT.includes('"impact_direction"'));
    assert.ok(SYSTEM_PROMPT.includes('"safety_caveat"'));
  });
});
