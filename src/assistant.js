'use strict';
const core = require('../public/core.js');
const { callModel, LlmError } = require('./llm.js');

const FALLBACK_REASON = (e) => {
  if (e instanceof LlmError) {
    if (e.kind === 'refusal') return 'refused';
    if (e.kind === 'bad_json' || e.kind === 'no_text' || e.kind === 'truncated')
      return 'invalid_response';
  }
  return 'unavailable';
};

// Orchestrates one assistant request. `request` must already be validated by core.validateRequest.
async function runAssistant(config, request, air, deps = {}) {
  const { mode, question, profile } = request;
  const ctx = { ...profile, air };
  const base = {
    generatedAt: new Date(deps.now ? deps.now() : Date.now()).toISOString(),
    air,
    disclaimer: core.SAFETY_NOTE,
  };
  const local = () => (mode === 'plan' ? core.localPlan(ctx) : core.localAnswer(question, ctx));

  if (mode === 'ask' && core.detectUrgent(question)) {
    return { ...base, source: 'local', fallbackReason: 'urgent_safety', result: local() };
  }
  if (!config.provider) {
    return { ...base, source: 'local', fallbackReason: 'not_configured', result: local() };
  }

  const candidates = core.rankActions(ctx, { limit: 7 });
  const candidateIds = candidates.map((c) => c.action.id);
  const allowedAqi = air && air.status === 'live' ? [air.aqi] : [];
  try {
    const raw = await callModel(
      config,
      {
        mode,
        question,
        context: core.buildModelContext(profile, air, candidates),
        schema: core.buildResponseSchema(candidateIds),
      },
      deps,
    );
    const checked = core.validateAssistantResult(raw, {
      mode,
      candidateIds,
      allowedAqi,
      strictText: true,
    });
    if (!checked.ok) throw new LlmError('invalid_output');
    const recommendations = checked.value.recommendations.map((r) => {
      const lib = core.ACTION_BY_ID[r.based_on];
      return { ...r, icon: lib ? lib.icon : '✳', tag: lib ? lib.tag : 'FOR YOUR HOUSEHOLD' };
    });
    return {
      ...base,
      source: 'ai',
      model: raw.__model || config.model,
      result: { ...checked.value, recommendations },
    };
  } catch (e) {
    if (deps.onError) deps.onError(e); // logs error kind only, never content
    return {
      ...base,
      source: 'local',
      fallbackReason:
        e instanceof LlmError && e.kind === 'invalid_output'
          ? 'invalid_response'
          : FALLBACK_REASON(e),
      result: local(),
    };
  }
}

module.exports = { runAssistant };
