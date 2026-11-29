/* Shared request and model-response validation for browser and server. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports)
    module.exports = factory(require('./catalog.js'));
  else root.ClearSkiesContract = factory(root.ClearSkiesCatalog);
})(typeof self !== 'undefined' ? self : this, function (catalog) {
  'use strict';
  const {
    CITIES,
    LABELS,
    DEFAULT_PROFILE,
    PROFILE_KEYS,
    DIRECTIONS,
    WHEN,
    COSTS,
    LIMITS,
    ACTION_IDS,
  } = catalog;

  /* ---------- Input validation ---------- */

  const CONTROL_CHARS =
    /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
  function sanitizeText(s) {
    return String(s).replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim();
  }

  function profileOptions(key) {
    return key === 'city' ? Object.keys(CITIES) : Object.keys(LABELS[key]);
  }

  // Keeps only valid, known profile fields; falls back to defaults. Used for stored data and rank inputs.
  function normalizeProfile(input) {
    const out = {};
    for (const k of PROFILE_KEYS) {
      const v = input && input[k] !== undefined && input[k] !== null ? String(input[k]) : '';
      out[k] = profileOptions(k).includes(v) ? v : DEFAULT_PROFILE[k];
    }
    return out;
  }

  // Strict validation of an API request body. Rejects unknown keys and invalid values.
  function validateRequest(body) {
    const errors = [];
    const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
    if (!isObj(body)) return { ok: false, errors: ['Body must be a JSON object.'] };
    for (const k of Object.keys(body))
      if (!['mode', 'question', 'profile'].includes(k))
        errors.push(`Unknown field: ${k.slice(0, 40)}`);
    const mode = body.mode;
    if (mode !== 'plan' && mode !== 'ask') errors.push('mode must be "plan" or "ask".');
    let question = '';
    if (body.question !== undefined && body.question !== null) {
      if (typeof body.question !== 'string') errors.push('question must be a string.');
      else question = sanitizeText(body.question);
    }
    if (question.length > LIMITS.question)
      errors.push(`question must be at most ${LIMITS.question} characters.`);
    if (mode === 'ask' && !question) errors.push('question is required for mode "ask".');
    if (mode === 'plan' && question) errors.push('question is only allowed for mode "ask".');
    const profile = {};
    if (!isObj(body.profile)) errors.push('profile must be an object.');
    else {
      for (const k of Object.keys(body.profile))
        if (!PROFILE_KEYS.includes(k)) errors.push(`Unknown profile field: ${k.slice(0, 40)}`);
      for (const k of PROFILE_KEYS) {
        const raw = body.profile[k];
        if (raw === undefined) {
          profile[k] = DEFAULT_PROFILE[k];
          continue;
        }
        if (typeof raw !== 'string' && typeof raw !== 'number') {
          errors.push(`profile.${k} is invalid.`);
          continue;
        }
        if (!profileOptions(k).includes(String(raw)))
          errors.push(`profile.${k} is not an allowed value.`);
        else profile[k] = String(raw);
      }
    }
    if (errors.length) return { ok: false, errors };
    return { ok: true, value: { mode, question, profile } };
  }

  const REC_FIELDS = [
    'based_on',
    'action',
    'reason',
    'when',
    'impact_direction',
    'cost',
    'safety_caveat',
  ];

  // JSON Schema subset supported by the Anthropic structured-outputs feature (no length/number constraints).
  function buildResponseSchema(candidateIds) {
    return {
      type: 'object',
      properties: {
        answer: {
          type: 'string',
          description: 'Short, plain-language reply (about 90 words max).',
        },
        recommendations: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              based_on: { type: 'string', enum: [...candidateIds, 'other'] },
              action: {
                type: 'string',
                description: 'One concrete action, imperative, under 20 words.',
              },
              reason: {
                type: 'string',
                description: 'Why it helps this household, under 40 words.',
              },
              when: { type: 'string', enum: Object.keys(WHEN) },
              impact_direction: { type: 'string', enum: Object.keys(DIRECTIONS) },
              cost: { type: 'string', enum: Object.keys(COSTS) },
              safety_caveat: {
                type: 'string',
                description: 'One short caution, or an empty string if none applies.',
              },
            },
            required: REC_FIELDS,
            additionalProperties: false,
          },
        },
        caveat: {
          type: 'string',
          description: 'Optional short general caveat, or an empty string.',
        },
      },
      required: ['answer', 'recommendations', 'caveat'],
      additionalProperties: false,
    };
  }

  // Heuristic content guards for model text. Not a guarantee — complements prompt rules and UI disclaimers.
  const UNSAFE_PATTERNS = [
    [
      /\byou(?:r child| or your child)? (?:probably |likely |may well )?(?:have|has|are suffering from|are developing|will develop|will get|are going to (?:get|develop))\b.{0,40}\b(?:asthma|copd|bronchitis|infection|condition|disease|cancer)/i,
      'diagnosis_claim',
    ],
    [
      /\b(?:will|would|can) (?:prevent|cure|stop) (?:an? )?(?:asthma|attack|illness|disease|infection)/i,
      'health_outcome_claim',
    ],
    [/\bguarantee[sd]?\b|\bcures?\b/i, 'guarantee_claim'],
    [
      /\b(?:increase|decrease|double|skip|stop|reduce|change|take)\b.{0,25}\b(?:dose|dosage|medication|medicine|inhaler|steroid)/i,
      'medication_advice',
    ],
    [/\b\d+(?:\.\d+)?\s?(?:mg|mcg|ml|puffs?)\b/i, 'dosage'],
    [/\d\s?%|\bpercent\b/i, 'invented_statistic'],
    [/\d+(?:\.\d+)?\s?(?:µg|μg|ug)\s?\/?\s?m/i, 'invented_concentration'],
  ];

  function containsUnsupportedReading(text, allowedNumbers) {
    const allowed = new Set((allowedNumbers || []).map(Number));
    const found = [];
    const re1 = /\bAQI\b[^0-9\n]{0,15}(\d{1,3})/gi;
    const re2 = /(\d{1,3})\s*(?:on the\s+)?(?:US\s+|U\.S\.\s+)?AQI\b/gi;
    for (const re of [re1, re2]) {
      let m;
      while ((m = re.exec(text))) found.push(Number(m[1]));
    }
    return found.some((n) => !allowed.has(n));
  }

  function textProblems(text, allowedAqi) {
    const problems = [];
    for (const [re, code] of UNSAFE_PATTERNS) if (re.test(text)) problems.push(code);
    if (containsUnsupportedReading(text, allowedAqi)) problems.push('unsupported_reading');
    return problems;
  }

  const lowerEnum = (v, table) => {
    const k = typeof v === 'string' ? v.trim().toLowerCase() : '';
    return Object.prototype.hasOwnProperty.call(table, k) ? k : null;
  };

  /*
   * Validates and normalises an assistant result (model output or server payload).
   * opts: { mode, candidateIds, allowedAqi:[numbers], strictText:boolean }
   * Returns { ok, value } or { ok:false, errors:[codes] }. Output contains only whitelisted fields.
   */
  function validateAssistantResult(raw, opts) {
    const o = opts || {};
    const errors = [];
    const strictText = o.strictText !== false;
    const candidateIds = o.candidateIds || ACTION_IDS;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      return { ok: false, errors: ['not_an_object'] };
    const clean = (v, max, field, allowEmpty) => {
      if (typeof v !== 'string') {
        errors.push(`${field}_type`);
        return '';
      }
      const t = sanitizeText(v);
      if (t.length > max) {
        errors.push(`${field}_too_long`);
        return '';
      }
      if (!t && !allowEmpty) {
        errors.push(`${field}_empty`);
        return '';
      }
      if (strictText) for (const p of textProblems(t, o.allowedAqi)) errors.push(`${field}_${p}`);
      return t;
    };
    const answer = clean(raw.answer, LIMITS.answer, 'answer', false);
    const caveat = clean(raw.caveat === undefined ? '' : raw.caveat, LIMITS.caveat, 'caveat', true);
    const recsIn = Array.isArray(raw.recommendations)
      ? raw.recommendations
      : (errors.push('recommendations_type'), []);
    const max = o.mode === 'plan' ? LIMITS.maxPlanRecs : LIMITS.maxAskRecs;
    if (recsIn.length > max) errors.push('too_many_recommendations');
    if (o.mode === 'plan' && recsIn.length < LIMITS.minPlanRecs)
      errors.push('too_few_recommendations');
    const recs = [];
    const seen = new Set();
    recsIn.slice(0, max).forEach((r, i) => {
      if (!r || typeof r !== 'object' || Array.isArray(r)) {
        errors.push(`rec${i}_type`);
        return;
      }
      const f = (name) => `rec${i}_${name}`;
      const action = clean(r.action, LIMITS.action, f('action'), false);
      const reason = clean(r.reason, LIMITS.reason, f('reason'), false);
      const safety = clean(
        r.safety_caveat === undefined ? '' : r.safety_caveat,
        LIMITS.caveat,
        f('safety_caveat'),
        true,
      );
      const when = lowerEnum(r.when, WHEN);
      if (!when) errors.push(f('when'));
      const dir = lowerEnum(r.impact_direction, DIRECTIONS);
      if (!dir) errors.push(f('impact_direction'));
      const cost = lowerEnum(r.cost, COSTS);
      if (!cost) errors.push(f('cost'));
      let based = typeof r.based_on === 'string' ? r.based_on.trim().toLowerCase() : '';
      if (!candidateIds.includes(based)) based = 'other';
      const key = action.toLowerCase();
      if (action && !seen.has(key)) {
        seen.add(key);
        recs.push({
          based_on: based,
          action,
          reason,
          when,
          impact_direction: dir,
          cost,
          safety_caveat: safety,
        });
      }
    });
    if (errors.length) return { ok: false, errors };
    return { ok: true, value: { answer, recommendations: recs, caveat } };
  }

  return {
    sanitizeText,
    normalizeProfile,
    validateRequest,
    buildResponseSchema,
    containsUnsupportedReading,
    validateAssistantResult,
  };
});
