/* Shared air-quality guidance and ranking for browser and server. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./catalog.js'), require('./contract.js'));
  } else {
    root.ClearSkiesCore = factory(root.ClearSkiesCatalog, root.ClearSkiesContract);
  }
})(typeof self !== 'undefined' ? self : this, function (catalog, contract) {
  'use strict';
  const {
    CITIES,
    LABELS,
    CARE_SENTENCE,
    DEFAULT_PROFILE,
    PROFILE_KEYS,
    DIRECTIONS,
    WHEN,
    COSTS,
    COST_RANK,
    BUDGET_RANK,
    LIMITS,
    SAFETY_NOTE,
    URGENT_MESSAGE,
    ACTIONS,
    ACTION_IDS,
    ACTION_BY_ID,
  } = catalog;
  const {
    sanitizeText,
    normalizeProfile,
    validateRequest,
    buildResponseSchema,
    containsUnsupportedReading,
    validateAssistantResult,
  } = contract;

  /* ---------- Air quality helpers ---------- */

  // US AQI categories, as documented by Open-Meteo / US EPA.
  function aqiBand(aqi) {
    if (!Number.isFinite(aqi)) return null;
    const bands = [
      [50, 'Good'],
      [100, 'Moderate'],
      [150, 'Unhealthy for sensitive groups'],
      [200, 'Unhealthy'],
      [300, 'Very unhealthy'],
      [Infinity, 'Hazardous'],
    ];
    const index = bands.findIndex(([max]) => aqi <= max);
    return { index, label: bands[index][1] };
  }

  function bandNote(index) {
    if (index === null || index === undefined)
      return 'No current reading is available. Check a trusted local air-quality source before outdoor plans.';
    if (index >= 4)
      return 'Keep outdoor exertion brief today. Fresh-air breaks are best after checking local readings.';
    if (index >= 2)
      return 'Sensitive family members may benefit from shorter outdoor exertion. Check local readings before heading out.';
    return 'A more flexible outdoor day may be possible. Check local readings and adjust if anyone feels unwell.';
  }

  function demoAir(city) {
    const c = CITIES[city] || CITIES[DEFAULT_PROFILE.city];
    const band = aqiBand(c.demoAqi);
    return {
      status: 'demo',
      aqi: c.demoAqi,
      band: band.label,
      bandIndex: band.index,
      updatedAt: null,
      source: { name: 'Illustrative demo scenario', url: null },
      note: bandNote(band.index),
    };
  }

  // Only demo or fresh live readings may influence ranking or be shown to a model as a number.
  function usableAqi(air) {
    return air && (air.status === 'live' || air.status === 'demo') && Number.isFinite(air.aqi)
      ? air.aqi
      : null;
  }

  // Returns candidate actions ordered by transparent, deterministic scoring.
  function rankActions(ctx, opts) {
    const limit = (opts && opts.limit) || 4;
    const profile = normalizeProfile(ctx);
    const aqi = usableAqi(ctx && ctx.air);
    const s = aqi === null ? null : aqiBand(aqi).index;
    const budget = BUDGET_RANK[profile.budget];
    const ranked = [];
    for (const a of ACTIONS) {
      if (COST_RANK[a.cost] > budget) continue;
      if (a.requires && !a.requires(profile, s)) continue;
      let score = a.base;
      const notes = [];
      const add = (pts, note) => {
        score += pts;
        if (pts > 0 && note) notes.push(note);
      };
      if (a.tune) a.tune(profile, s, add);
      if (s !== null && s >= 3 && a.direction === 'lower_exposure')
        add(2, 'Outdoor air is in a higher band');
      ranked.push({ action: a, score, notes });
    }
    ranked.sort((x, y) => y.score - x.score || (x.action.id < y.action.id ? -1 : 1));
    return ranked.slice(0, limit);
  }

  function actionToRec(a, notes) {
    return {
      based_on: a.id,
      action: a.title,
      reason: a.reason,
      details: a.desc,
      when: a.when,
      impact_direction: a.direction,
      impact_label: a.impact,
      cost: a.cost,
      safety_caveat: a.caveat || '',
      icon: a.icon,
      tag: a.tag,
      notes: notes || [],
    };
  }

  function airSentence(air) {
    switch (air && air.status) {
      case 'live':
        return 'It uses the latest modelled outdoor reading shown on this page.';
      case 'demo':
        return 'It assumes the illustrative demo scenario shown on this page, which is not a live reading.';
      case 'stale':
        return 'The last outdoor reading is out of date, so this plan does not rely on it—check a trusted local source.';
      default:
        return 'No current outdoor reading is available, so check a trusted local source before going out.';
    }
  }

  /* ---------- Local (no-model) guidance ---------- */

  function localPlan(ctx, limit) {
    const p = normalizeProfile(ctx);
    const ranked = rankActions(ctx, { limit: limit || 4 });
    return {
      answer: `A general plan for ${CARE_SENTENCE[p.care]} in ${p.city}, built from the household details you chose. ${airSentence(ctx.air)}`,
      recommendations: ranked.map((r) => actionToRec(r.action, r.notes)),
      caveat: '',
    };
  }

  function detectUrgent(text) {
    return /can(?:'|’)?t breathe|cannot breathe|trouble breathing|struggling to breathe|difficulty breathing|short(?:ness)? of breath|chest pain|blue lips|turning blue|asthma attack|unconscious|passed out|fainted|choking/i.test(
      text || '',
    );
  }

  function localAnswer(question, ctx) {
    const p = normalizeProfile(ctx);
    const low = String(question || '').toLowerCase();
    const aqi = usableAqi(ctx.air);
    const reading = !ctx.air
      ? 'no current reading'
      : ctx.air.status === 'demo'
        ? `the illustrative demo scenario (AQI ${aqi}, not a live reading)`
        : ctx.air.status === 'live'
          ? `the latest modelled reading (AQI ${aqi})`
          : 'no current reading';
    const pick = (ids) =>
      ids.filter((id) => ACTION_BY_ID[id]).map((id) => actionToRec(ACTION_BY_ID[id]));
    let answer;
    let ids;
    if (detectUrgent(low))
      return { answer: URGENT_MESSAGE, recommendations: [], caveat: '', urgent: true };
    if (
      /\b(sports?|exercise|outdoors?|outside|run|running|play|playing|football|cricket|cycling)\b/.test(
        low,
      )
    ) {
      answer = `With ${reading}, consider moving strenuous play indoors or rescheduling, especially for ${LABELS.care[p.care].toLowerCase()}. Check your local live reading before deciding.`;
      ids = ['shift_activity', 'check_reading', 'respirator'];
    } else if (/\b(mask|masks|respirator|n95|kn95|ffp2)\b/.test(low)) {
      answer =
        'A well-fitting particulate respirator (such as N95, FFP2 or KN95) can reduce the particles you breathe in outdoors, but fit matters and it may not suit young children or people with breathing difficulties. It is not a substitute for limiting time outside on poor-air days.';
      ids = ['respirator', 'shift_activity'];
    } else if (/\b(purifier|purifiers|filter|filters|hepa)\b|no air/.test(low)) {
      answer =
        'You can still reduce particles without buying anything: close windows during a pollution spike, choose one room with a closable door, avoid smoking, incense and candles, and ventilate cooking smoke outdoors. If buying a purifier is feasible, look for a true-HEPA unit sized for the room, and avoid ozone-generating devices.';
      ids = ['clean_room', 'seal_windows', 'consider_purifier'];
    } else if (/\b(cook|cooking|kitchen|smoke|fry|frying|stove)\b/.test(low)) {
      answer =
        'Turn on an outdoor-venting range hood before cooking and keep it running afterward. Use lids, choose lower-smoke cooking when practical, and avoid burning food. If there is no hood, open a window briefly only when outdoor air is better.';
      ids = ['vent_cooking', 'reduce_smoke_sources'];
    } else if (/\b(commute|commuting|school|traffic|ride|travel|bus|metro|bike)\b/.test(low)) {
      answer = `For your ${LABELS.routine[p.routine].toLowerCase()}, combine errands or coordinate a shared ride where practical. Avoid strenuous travel beside busy roads during poor readings; check current conditions before leaving.`;
      ids = ['combine_trips', 'quieter_route', 'share_ride'];
    } else {
      answer = `For ${p.city}, start with your clean-air room and reduce strenuous outdoor time during poor readings. For ${CARE_SENTENCE[p.care]}, follow your clinician’s care plan and check local air-quality updates. I can help with indoor air, cooking, exercise, masks, or commuting.`;
      ids = rankActions(ctx, { limit: 2 }).map((r) => r.action.id);
    }
    return { answer, recommendations: pick(ids).slice(0, LIMITS.maxAskRecs), caveat: '' };
  }

  function impactTiles(profileIn, doneIds = [], air = null) {
    const p = normalizeProfile(profileIn);
    const completed = [...doneIds].filter((id) =>
      Object.prototype.hasOwnProperty.call(ACTION_BY_ID, id),
    );
    const actions = completed.length
      ? completed.map((id) => ACTION_BY_ID[id])
      : rankActions({ ...p, air: air || demoAir(p.city) }, { limit: 4 }).map((item) => item.action);
    return actions
      .slice(0, 4)
      .map((action) => [
        `${completed.length ? 'Done' : 'Consider'}: ${action.title}`,
        `${DIRECTIONS[action.direction]}. ${action.reason}`,
      ]);
  }

  function localDayKey(date = new Date()) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function restoreDailyDone(saved, today = localDayKey()) {
    return saved && saved.day === today && Array.isArray(saved.actions)
      ? saved.actions.filter((id) => typeof id === 'string').slice(0, 100)
      : [];
  }

  /* ---------- Model context & response contract ---------- */

  // The ONLY household data a model ever sees. No free text except the user's question (sent separately).
  function buildModelContext(profileIn, air, candidates) {
    const p = normalizeProfile(profileIn);
    const aqi = usableAqi(air);
    return {
      region: p.city,
      household: {
        size: p.size === '5' ? '5 or more' : p.size,
        extra_care: p.care,
        routine_today: p.routine,
        travel_mode: p.travel,
        has_air_purifier: p.purifier === 'has',
        cooking_fuel: p.cooking,
        budget: p.budget,
      },
      air: {
        status: air && air.status ? air.status : 'unavailable',
        us_aqi: air && air.status === 'live' ? aqi : null,
        us_aqi_band: aqi === null ? null : aqiBand(aqi).label,
        source:
          air && air.status === 'live'
            ? 'Open-Meteo Air Quality API (modelled)'
            : air && air.status === 'demo'
              ? 'illustrative demo scenario, not a live reading'
              : 'none',
        updated_at: air && air.status === 'live' ? air.updatedAt : null,
      },
      candidate_actions: (candidates || []).map((c) => ({
        id: c.action.id,
        title: c.action.title,
        summary: c.action.reason,
        cost: c.action.cost,
      })),
    };
  }

  return {
    CITIES,
    LABELS,
    CARE_SENTENCE,
    DEFAULT_PROFILE,
    PROFILE_KEYS,
    DIRECTIONS,
    WHEN,
    COSTS,
    LIMITS,
    SAFETY_NOTE,
    URGENT_MESSAGE,
    ACTIONS,
    ACTION_IDS,
    ACTION_BY_ID,
    aqiBand,
    bandNote,
    demoAir,
    usableAqi,
    rankActions,
    actionToRec,
    localPlan,
    localAnswer,
    detectUrgent,
    impactTiles,
    localDayKey,
    restoreDailyDone,
    sanitizeText,
    normalizeProfile,
    validateRequest,
    buildModelContext,
    buildResponseSchema,
    containsUnsupportedReading,
    validateAssistantResult,
  };
});
