/*
 * ClearSkies core — shared by the browser (offline fallback) and the Node server.
 * Pure functions only: no DOM, no network, no secrets. Loadable as a classic
 * <script> (window.ClearSkiesCore) or via require() in Node and tests.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ClearSkiesCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------- Reference data ---------- */

  // City-centre coordinates are public geographic facts, used only for the optional AQI provider.
  // Demo AQI values are ILLUSTRATIVE scenarios (kept from the original project), never live data.
  const CITIES = {
    'New Delhi, India': { lat: 28.6139, lon: 77.209, demoAqi: 286 },
    'Mumbai, India': { lat: 19.076, lon: 72.8777, demoAqi: 142 },
    'Lahore, Pakistan': { lat: 31.5204, lon: 74.3587, demoAqi: 248 },
    'Beijing, China': { lat: 39.9042, lon: 116.4074, demoAqi: 158 },
    'London, UK': { lat: 51.5074, lon: -0.1278, demoAqi: 76 },
  };

  const LABELS = {
    size: { 1: '1 person', 2: '2 people', 3: '3 people', 4: '4 people', 5: '5+ people' },
    care: { child: 'Child · asthma', older: 'Older adult', pregnant: 'Pregnant person', none: 'No specific needs' },
    routine: { commute: 'School + work commute', home: 'Mostly staying home', outdoor: 'Outdoor work or exercise' },
    travel: { walk_cycle: 'Walk or cycle', two_wheeler: 'Two-wheeler', transit: 'Public transit', car: 'Car', mostly_home: 'Rarely travel' },
    purifier: { has: 'Has an air purifier', none: 'No air purifier' },
    cooking: { gas: 'Gas stove', electric: 'Electric or induction', solid_fuel: 'Wood, charcoal or biomass', other: 'Other / not sure' },
    budget: { free: 'No spending', low: 'Small purchases OK', flexible: 'Could buy a purifier' },
  };
  const CARE_SENTENCE = {
    child: 'a household with a child who has asthma',
    older: 'a household with an older adult',
    pregnant: 'a household with a pregnant person',
    none: 'a household with no specific extra-care needs',
  };

  const DEFAULT_PROFILE = {
    city: 'New Delhi, India', size: '4', care: 'child', routine: 'commute',
    travel: 'transit', purifier: 'none', cooking: 'gas', budget: 'low',
  };
  const PROFILE_KEYS = Object.keys(DEFAULT_PROFILE);

  const DIRECTIONS = {
    lower_exposure: 'Likely lowers your exposure',
    lower_indoor_particles: 'Likely lowers indoor particles',
    lower_emissions: 'Likely lowers emissions',
    community_benefit: 'Shared community benefit',
    supports_preparedness: 'Helps you stay prepared',
    uncertain: 'Effect uncertain',
  };
  const WHEN = { anytime: 'Any time', morning: 'Morning', daytime: 'Daytime', evening: 'Evening' };
  const COSTS = { free: 'No cost', low: 'Low cost', moderate: 'Some cost' };
  const COST_RANK = { free: 0, low: 1, moderate: 2 };
  const BUDGET_RANK = { free: 0, low: 1, flexible: 2 };

  const LIMITS = { question: 500, answer: 800, action: 160, reason: 400, caveat: 300, maxPlanRecs: 5, maxAskRecs: 3, minPlanRecs: 2 };

  const SAFETY_NOTE =
    'General information only — not medical advice or a diagnosis. Follow your clinician’s care plan and your local public-health guidance, and seek urgent medical help for severe symptoms.';
  const URGENT_MESSAGE =
    'This may be urgent. If someone is struggling to breathe, has chest pain, or seems very unwell, contact your local emergency number or medical services right away and follow the care plan your clinician gave you. ClearSkies cannot assess symptoms or give medical advice.';

  /* ---------- Air quality helpers ---------- */

  // US AQI categories, as documented by Open-Meteo / US EPA.
  function aqiBand(aqi) {
    if (!Number.isFinite(aqi)) return null;
    const bands = [
      [50, 'Good'], [100, 'Moderate'], [150, 'Unhealthy for sensitive groups'],
      [200, 'Unhealthy'], [300, 'Very unhealthy'], [Infinity, 'Hazardous'],
    ];
    const index = bands.findIndex(([max]) => aqi <= max);
    return { index, label: bands[index][1] };
  }

  function bandNote(index) {
    if (index === null || index === undefined) return 'No current reading is available. Check a trusted local air-quality source before outdoor plans.';
    if (index >= 4) return 'Keep outdoor exertion brief today. Fresh-air breaks are best after checking local readings.';
    if (index >= 2) return 'Sensitive family members may benefit from shorter outdoor exertion. Check local readings before heading out.';
    return 'A more flexible outdoor day may be possible. Check local readings and adjust if anyone feels unwell.';
  }

  function demoAir(city) {
    const c = CITIES[city] || CITIES[DEFAULT_PROFILE.city];
    const band = aqiBand(c.demoAqi);
    return { status: 'demo', aqi: c.demoAqi, band: band.label, bandIndex: band.index, updatedAt: null, source: { name: 'Illustrative demo scenario', url: null }, note: bandNote(band.index) };
  }

  // Only demo or fresh live readings may influence ranking or be shown to a model as a number.
  function usableAqi(air) {
    return air && (air.status === 'live' || air.status === 'demo') && Number.isFinite(air.aqi) ? air.aqi : null;
  }

  /* ---------- Action library & ranking ---------- */

  const A = (o) => o;
  const ACTIONS = [
    A({ id: 'clean_room', icon: '⌂', tag: 'START AT HOME', title: 'Make one room your clean-air corner',
      desc: 'Choose a room with a closable door. Keep windows shut during a poor-air spell and avoid candles and incense. If you have a correctly sized HEPA purifier, run it there.',
      reason: 'A smaller, closed room is easier to keep cleaner; filtration can reduce particles indoors.',
      impact: 'Lower indoor particle exposure', direction: 'lower_indoor_particles', cost: 'free', when: 'anytime', base: 9,
      caveat: 'Never use ozone-generating “air cleaners”; they can irritate the lungs.',
      tune(c, s, add) {
        if (s !== null && s >= 4) add(4, 'Outdoor air is in a high band, so a cleaner indoor refuge matters more');
        if (s !== null && s <= 1) add(-4, 'Outdoor air is in a lower band');
        if (c.care === 'child' || c.care === 'older') add(2, 'Children and older adults are generally more sensitive to particles');
      } }),
    A({ id: 'combine_trips', icon: '↗', tag: 'GETTING AROUND', title: 'Combine trips or choose a cleaner ride',
      desc: 'For the school run, try one shared carpool, a low-emission transit option, or combining errands. Skip outdoor cycling or brisk walking during high readings.',
      reason: 'Fewer separate vehicle trips can reduce fuel use and time spent beside traffic.',
      impact: 'Fewer solo trips', direction: 'lower_emissions', cost: 'free', when: 'morning', base: 8,
      tune(c, s, add) {
        if (c.routine === 'commute') add(3, 'Your day includes a commute');
        if (c.routine === 'home' || c.travel === 'mostly_home') add(-5, 'You rarely travel');
        if (c.travel === 'car') add(1, 'Sharing car trips cuts the most fuel use');
      } }),
    A({ id: 'shift_activity', icon: '☼', tag: 'A LITTLE LATER', title: 'Move outdoor activity to a better window',
      desc: 'Shift exercise indoors or reschedule it. Check your local monitor again before heading out; AQI can change through the day.',
      reason: 'Shorter outdoor exertion during a pollution spike means less time breathing polluted air.',
      impact: 'Less outdoor exposure', direction: 'lower_exposure', cost: 'free', when: 'daytime', base: 7,
      tune(c, s, add) {
        if (c.routine === 'outdoor') add(3, 'Your day includes outdoor work or exercise');
        if (c.care !== 'none') add(2, 'Someone in the household may be more sensitive');
        if (s !== null && s <= 1) add(-4, 'Outdoor air is in a lower band');
        if (s !== null && s >= 3) add(2, 'Outdoor air is in a higher band');
        if (c.routine === 'home') add(-3, 'You expect to stay home');
      } }),
    A({ id: 'vent_cooking', icon: '♨', tag: 'IN THE KITCHEN', title: 'Vent cooking smoke outside',
      desc: 'Use a range hood that vents outdoors and cook with lids when practical. Avoid frying or burning food when the room is closed up.',
      reason: 'Cooking can add fine particles indoors, especially with high-heat frying or gas burners.',
      impact: 'Fewer indoor particles', direction: 'lower_indoor_particles', cost: 'free', when: 'evening', base: 6,
      caveat: 'Only open a window briefly if outdoor air is better than indoor air.',
      tune(c, s, add) {
        if (c.routine === 'home') add(2, 'You will be home more, so more time near cooking');
        if (c.cooking === 'solid_fuel') add(3, 'Solid-fuel cooking produces a lot of smoke');
        if (c.cooking === 'gas') add(2, 'Gas burners add particles and gases indoors');
        if (c.cooking === 'electric') add(-2, 'Electric cooking produces fewer combustion emissions');
      } }),
    A({ id: 'share_ride', icon: '✿', tag: 'A SMALL COMMUNITY WIN', title: 'Share a ride or a clean-air room',
      desc: 'Ask a neighbor to combine a school trip, or coordinate a cleaner shared indoor space with your building or school.',
      reason: 'A shared plan can make a low-emission choice easier for several households.',
      impact: 'Community-wide benefit', direction: 'community_benefit', cost: 'free', when: 'anytime', base: 5,
      tune(c, s, add) {
        if (c.routine === 'commute') add(3, 'Your day includes a commute that neighbors may share');
        if (c.travel === 'mostly_home') add(-3, 'You rarely travel');
      } }),
    A({ id: 'check_reading', icon: '◎', tag: 'BEFORE YOU GO OUT', title: 'Check a trusted local reading first',
      desc: 'Look at your national or city air-quality service before outdoor plans, and again later in the day. Readings can differ between nearby areas.',
      reason: 'Air can change through the day, and the reading on this page may not match your street.',
      impact: 'Better-timed outdoor plans', direction: 'lower_exposure', cost: 'free', when: 'morning', base: 7,
      tune(c, s, add) { if (s === null) add(4, 'There is no current reading on this page, so a local check matters'); } }),
    A({ id: 'seal_windows', icon: '▣', tag: 'START AT HOME', title: 'Close windows and block obvious gaps',
      desc: 'Keep windows and vents you do not need shut during poor-air spells. Towels or draught strips on door and window gaps are inexpensive.',
      reason: 'Less outdoor air leaking in can mean fewer outdoor particles indoors.',
      impact: 'Fewer outdoor particles indoors', direction: 'lower_indoor_particles', cost: 'low', when: 'anytime', base: 6,
      caveat: 'Keep some ventilation if you use gas appliances or heaters, and air the home briefly when outdoor air improves.',
      tune(c, s, add) {
        if (s !== null && s >= 3) add(2, 'Outdoor air is in a higher band');
        if (s !== null && s <= 1) add(-4, 'Outdoor air is in a lower band');
      } }),
    A({ id: 'damp_clean', icon: '◌', tag: 'START AT HOME', title: 'Damp-dust instead of dry sweeping',
      desc: 'Wipe surfaces with a damp cloth and wet-mop floors rather than sweeping, so settled dust is not stirred back into the air.',
      reason: 'Dry sweeping can lift settled particles back into the air you breathe.',
      impact: 'Fewer indoor particles', direction: 'lower_indoor_particles', cost: 'free', when: 'daytime', base: 3,
      tune(c, s, add) { if (c.care === 'child') add(1, 'Children spend a lot of time near floors'); } }),
    A({ id: 'reduce_smoke_sources', icon: '≈', tag: 'AT THE SOURCE', title: 'Cut indoor smoke sources',
      desc: 'Skip candles, incense and indoor smoking. Where you have a safe alternative, avoid burning wood, charcoal or waste for heat or cooking.',
      reason: 'Smoke you create indoors adds directly to the particles you are trying to avoid.',
      impact: 'Fewer indoor particles', direction: 'lower_indoor_particles', cost: 'free', when: 'anytime', base: 5,
      caveat: 'Do not give up heating in cold weather without a safe alternative; ventilate briefly instead if you must burn fuel.',
      tune(c, s, add) { if (c.cooking === 'solid_fuel') add(7, 'You cook with solid fuel, a major indoor smoke source'); } }),
    A({ id: 'run_purifier', icon: '❖', tag: 'USE WHAT YOU HAVE', title: 'Run your purifier in the clean-air room',
      desc: 'Keep the door closed and run the purifier on a steady setting in the room where the family spends most time, such as the bedroom at night.',
      reason: 'Filtration works best in a smaller closed space sized to the purifier.',
      impact: 'Lower indoor particle exposure', direction: 'lower_indoor_particles', cost: 'free', when: 'anytime', base: 8,
      caveat: 'Use a purifier that is not an ozone generator, and follow the maker’s filter-change advice.',
      requires: (c) => c.purifier === 'has',
      tune(c, s, add) {
        if (s !== null && s >= 3) add(5, 'Outdoor air is in a higher band, so using the purifier you already own matters');
        if (s !== null && s <= 1) add(-4, 'Outdoor air is in a lower band');
      } }),
    A({ id: 'consider_purifier', icon: '❖', tag: 'IF IT’S IN BUDGET', title: 'Consider a true-HEPA purifier for one room',
      desc: 'If buying one is feasible, look for a true-HEPA unit sized for the room, and avoid ozone-generating devices. The no-cost steps above still matter most.',
      reason: 'A correctly sized HEPA purifier can lower indoor particle levels in a closed room.',
      impact: 'Lower indoor particle exposure', direction: 'lower_indoor_particles', cost: 'moderate', when: 'anytime', base: 4,
      requires: (c) => c.purifier === 'none',
      tune(c, s, add) { if (s !== null && s >= 4) add(2, 'Outdoor air is in a high band'); } }),
    A({ id: 'respirator', icon: '◔', tag: 'IF YOU MUST GO OUT', title: 'Consider a well-fitting particulate respirator',
      desc: 'For unavoidable time outdoors on poor-air days, an N95, FFP2 or KN95-type respirator that seals well on the face may reduce the particles you breathe in.',
      reason: 'Respirators that fit closely filter fine particles; loose cloth masks do much less.',
      impact: 'Less particle inhalation outdoors', direction: 'lower_exposure', cost: 'low', when: 'daytime', base: 5,
      caveat: 'May not suit young children or people with breathing difficulties—ask a clinician. It does not replace limiting time outside.',
      requires: (c, s) => c.routine !== 'home' && (s === null || s >= 2),
      tune(c, s, add) {
        if (c.routine === 'outdoor') add(2, 'You spend time outdoors');
        if (c.travel === 'two_wheeler' || c.travel === 'walk_cycle') add(1, 'Open-air travel means direct exposure');
        if (s !== null && s >= 4) add(2, 'Outdoor air is in a high band');
      } }),
    A({ id: 'quieter_route', icon: '↝', tag: 'GETTING AROUND', title: 'Pick a quieter route and time',
      desc: 'If you walk, cycle or ride a two-wheeler, choose side streets or green routes away from heavy traffic, and avoid the busiest rush-hour stretch if you can.',
      reason: 'Particle and gas levels are often higher right beside busy roads.',
      impact: 'Less traffic-fume exposure', direction: 'lower_exposure', cost: 'free', when: 'morning', base: 6,
      requires: (c) => (c.travel === 'walk_cycle' || c.travel === 'two_wheeler') && c.routine !== 'home',
      tune(c, s, add) { add(2, 'You travel in the open air'); if (s !== null && s >= 3) add(1, 'Outdoor air is in a higher band'); } }),
    A({ id: 'care_plan', icon: '♡', tag: 'BE PREPARED', title: 'Keep the care plan and medicines within reach',
      desc: 'Have your clinician’s care plan, any prescribed medicines, and emergency contacts easy to find, and agree who will check in on the person who needs extra care.',
      reason: 'Poor-air days are easier to manage when the usual care plan is ready to follow.',
      impact: 'Helps you stay prepared', direction: 'supports_preparedness', cost: 'free', when: 'morning', base: 5,
      caveat: 'Follow your clinician’s advice. Seek urgent medical help for severe symptoms such as trouble breathing.',
      requires: (c) => c.care !== 'none',
      tune(c, s, add) { add(3, 'Someone in the household may need extra care'); } }),
  ];
  const ACTION_BY_ID = Object.fromEntries(ACTIONS.map((a) => [a.id, a]));
  const ACTION_IDS = ACTIONS.map((a) => a.id);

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
      const add = (pts, note) => { score += pts; if (pts > 0 && note) notes.push(note); };
      if (a.tune) a.tune(profile, s, add);
      if (s !== null && s >= 3 && a.direction === 'lower_exposure') add(2, 'Outdoor air is in a higher band');
      ranked.push({ action: a, score, notes });
    }
    ranked.sort((x, y) => y.score - x.score || (x.action.id < y.action.id ? -1 : 1));
    return ranked.slice(0, limit);
  }

  function actionToRec(a, notes) {
    return {
      based_on: a.id, action: a.title, reason: a.reason, details: a.desc, when: a.when,
      impact_direction: a.direction, impact_label: a.impact, cost: a.cost, safety_caveat: a.caveat || '',
      icon: a.icon, tag: a.tag, notes: notes || [],
    };
  }

  function airSentence(air) {
    switch (air && air.status) {
      case 'live': return 'It uses the latest modelled outdoor reading shown on this page.';
      case 'demo': return 'It assumes the illustrative demo scenario shown on this page, which is not a live reading.';
      case 'stale': return 'The last outdoor reading is out of date, so this plan does not rely on it—check a trusted local source.';
      default: return 'No current outdoor reading is available, so check a trusted local source before going out.';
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
    return /can(?:'|’)?t breathe|cannot breathe|trouble breathing|struggling to breathe|difficulty breathing|short(?:ness)? of breath|chest pain|blue lips|turning blue|asthma attack|unconscious|passed out|fainted|choking/i.test(text || '');
  }

  function localAnswer(question, ctx) {
    const p = normalizeProfile(ctx);
    const low = String(question || '').toLowerCase();
    const aqi = usableAqi(ctx.air);
    const reading = !ctx.air ? 'no current reading'
      : ctx.air.status === 'demo' ? `the illustrative demo scenario (AQI ${aqi}, not a live reading)`
      : ctx.air.status === 'live' ? `the latest modelled reading (AQI ${aqi})`
      : 'no current reading';
    const pick = (ids) => ids.filter((id) => ACTION_BY_ID[id]).map((id) => actionToRec(ACTION_BY_ID[id]));
    let answer; let ids;
    if (detectUrgent(low)) return { answer: URGENT_MESSAGE, recommendations: [], caveat: '', urgent: true };
    if (/\b(sports?|exercise|outdoors?|outside|run|running|play|playing|football|cricket|cycling)\b/.test(low)) {
      answer = `With ${reading}, consider moving strenuous play indoors or rescheduling, especially for ${LABELS.care[p.care].toLowerCase()}. Check your local live reading before deciding.`;
      ids = ['shift_activity', 'check_reading', 'respirator'];
    } else if (/\b(mask|masks|respirator|n95|kn95|ffp2)\b/.test(low)) {
      answer = 'A well-fitting particulate respirator (such as N95, FFP2 or KN95) can reduce the particles you breathe in outdoors, but fit matters and it may not suit young children or people with breathing difficulties. It is not a substitute for limiting time outside on poor-air days.';
      ids = ['respirator', 'shift_activity'];
    } else if (/\b(purifier|purifiers|filter|filters|hepa)\b|no air/.test(low)) {
      answer = 'You can still reduce particles without buying anything: close windows during a pollution spike, choose one room with a closable door, avoid smoking, incense and candles, and ventilate cooking smoke outdoors. If buying a purifier is feasible, look for a true-HEPA unit sized for the room, and avoid ozone-generating devices.';
      ids = ['clean_room', 'seal_windows', 'consider_purifier'];
    } else if (/\b(cook|cooking|kitchen|smoke|fry|frying|stove)\b/.test(low)) {
      answer = 'Turn on an outdoor-venting range hood before cooking and keep it running afterward. Use lids, choose lower-smoke cooking when practical, and avoid burning food. If there is no hood, open a window briefly only when outdoor air is better.';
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
    const completed = [...doneIds].filter((id) => Object.prototype.hasOwnProperty.call(ACTION_BY_ID, id));
    const actions = completed.length
      ? completed.map((id) => ACTION_BY_ID[id])
      : rankActions({ ...p, air: air || demoAir(p.city) }, { limit: 4 }).map((item) => item.action);
    return actions.slice(0, 4).map((action) => [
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

  /* ---------- Input validation ---------- */

  const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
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
    for (const k of Object.keys(body)) if (!['mode', 'question', 'profile'].includes(k)) errors.push(`Unknown field: ${k.slice(0, 40)}`);
    const mode = body.mode;
    if (mode !== 'plan' && mode !== 'ask') errors.push('mode must be "plan" or "ask".');
    let question = '';
    if (body.question !== undefined && body.question !== null) {
      if (typeof body.question !== 'string') errors.push('question must be a string.');
      else question = sanitizeText(body.question);
    }
    if (question.length > LIMITS.question) errors.push(`question must be at most ${LIMITS.question} characters.`);
    if (mode === 'ask' && !question) errors.push('question is required for mode "ask".');
    if (mode === 'plan' && question) errors.push('question is only allowed for mode "ask".');
    const profile = {};
    if (!isObj(body.profile)) errors.push('profile must be an object.');
    else {
      for (const k of Object.keys(body.profile)) if (!PROFILE_KEYS.includes(k)) errors.push(`Unknown profile field: ${k.slice(0, 40)}`);
      for (const k of PROFILE_KEYS) {
        const raw = body.profile[k];
        if (raw === undefined) { profile[k] = DEFAULT_PROFILE[k]; continue; }
        if (typeof raw !== 'string' && typeof raw !== 'number') { errors.push(`profile.${k} is invalid.`); continue; }
        if (!profileOptions(k).includes(String(raw))) errors.push(`profile.${k} is not an allowed value.`);
        else profile[k] = String(raw);
      }
    }
    if (errors.length) return { ok: false, errors };
    return { ok: true, value: { mode, question, profile } };
  }

  /* ---------- Model context & response contract ---------- */

  // The ONLY household data a model ever sees. No free text except the user's question (sent separately).
  function buildModelContext(profileIn, air, candidates) {
    const p = normalizeProfile(profileIn);
    const aqi = usableAqi(air);
    return {
      region: p.city,
      household: {
        size: p.size === '5' ? '5 or more' : p.size, extra_care: p.care, routine_today: p.routine,
        travel_mode: p.travel, has_air_purifier: p.purifier === 'has', cooking_fuel: p.cooking, budget: p.budget,
      },
      air: {
        status: air && air.status ? air.status : 'unavailable',
        us_aqi: air && air.status === 'live' ? aqi : null,
        us_aqi_band: aqi === null ? null : aqiBand(aqi).label,
        source: air && air.status === 'live' ? 'Open-Meteo Air Quality API (modelled)' : (air && air.status === 'demo' ? 'illustrative demo scenario, not a live reading' : 'none'),
        updated_at: air && air.status === 'live' ? air.updatedAt : null,
      },
      candidate_actions: (candidates || []).map((c) => ({ id: c.action.id, title: c.action.title, summary: c.action.reason, cost: c.action.cost })),
    };
  }

  const REC_FIELDS = ['based_on', 'action', 'reason', 'when', 'impact_direction', 'cost', 'safety_caveat'];

  // JSON Schema subset supported by the Anthropic structured-outputs feature (no length/number constraints).
  function buildResponseSchema(candidateIds) {
    return {
      type: 'object',
      properties: {
        answer: { type: 'string', description: 'Short, plain-language reply (about 90 words max).' },
        recommendations: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              based_on: { type: 'string', enum: [...candidateIds, 'other'] },
              action: { type: 'string', description: 'One concrete action, imperative, under 20 words.' },
              reason: { type: 'string', description: 'Why it helps this household, under 40 words.' },
              when: { type: 'string', enum: Object.keys(WHEN) },
              impact_direction: { type: 'string', enum: Object.keys(DIRECTIONS) },
              cost: { type: 'string', enum: Object.keys(COSTS) },
              safety_caveat: { type: 'string', description: 'One short caution, or an empty string if none applies.' },
            },
            required: REC_FIELDS,
            additionalProperties: false,
          },
        },
        caveat: { type: 'string', description: 'Optional short general caveat, or an empty string.' },
      },
      required: ['answer', 'recommendations', 'caveat'],
      additionalProperties: false,
    };
  }

  // Heuristic content guards for model text. Not a guarantee — complements prompt rules and UI disclaimers.
  const UNSAFE_PATTERNS = [
    [/\byou(?:r child| or your child)? (?:probably |likely |may well )?(?:have|has|are suffering from|are developing|will develop|will get|are going to (?:get|develop))\b.{0,40}\b(?:asthma|copd|bronchitis|infection|condition|disease|cancer)/i, 'diagnosis_claim'],
    [/\b(?:will|would|can) (?:prevent|cure|stop) (?:an? )?(?:asthma|attack|illness|disease|infection)/i, 'health_outcome_claim'],
    [/\bguarantee[sd]?\b|\bcures?\b/i, 'guarantee_claim'],
    [/\b(?:increase|decrease|double|skip|stop|reduce|change|take)\b.{0,25}\b(?:dose|dosage|medication|medicine|inhaler|steroid)/i, 'medication_advice'],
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
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: ['not_an_object'] };
    const clean = (v, max, field, allowEmpty) => {
      if (typeof v !== 'string') { errors.push(`${field}_type`); return ''; }
      const t = sanitizeText(v);
      if (t.length > max) { errors.push(`${field}_too_long`); return ''; }
      if (!t && !allowEmpty) { errors.push(`${field}_empty`); return ''; }
      if (strictText) for (const p of textProblems(t, o.allowedAqi)) errors.push(`${field}_${p}`);
      return t;
    };
    const answer = clean(raw.answer, LIMITS.answer, 'answer', false);
    const caveat = clean(raw.caveat === undefined ? '' : raw.caveat, LIMITS.caveat, 'caveat', true);
    const recsIn = Array.isArray(raw.recommendations) ? raw.recommendations : (errors.push('recommendations_type'), []);
    const max = o.mode === 'plan' ? LIMITS.maxPlanRecs : LIMITS.maxAskRecs;
    if (recsIn.length > max) errors.push('too_many_recommendations');
    if (o.mode === 'plan' && recsIn.length < LIMITS.minPlanRecs) errors.push('too_few_recommendations');
    const recs = []; const seen = new Set();
    recsIn.slice(0, max).forEach((r, i) => {
      if (!r || typeof r !== 'object' || Array.isArray(r)) { errors.push(`rec${i}_type`); return; }
      const f = (name) => `rec${i}_${name}`;
      const action = clean(r.action, LIMITS.action, f('action'), false);
      const reason = clean(r.reason, LIMITS.reason, f('reason'), false);
      const safety = clean(r.safety_caveat === undefined ? '' : r.safety_caveat, LIMITS.caveat, f('safety_caveat'), true);
      const when = lowerEnum(r.when, WHEN); if (!when) errors.push(f('when'));
      const dir = lowerEnum(r.impact_direction, DIRECTIONS); if (!dir) errors.push(f('impact_direction'));
      const cost = lowerEnum(r.cost, COSTS); if (!cost) errors.push(f('cost'));
      let based = typeof r.based_on === 'string' ? r.based_on.trim().toLowerCase() : '';
      if (!candidateIds.includes(based)) based = 'other';
      const key = action.toLowerCase();
      if (action && !seen.has(key)) { seen.add(key); recs.push({ based_on: based, action, reason, when, impact_direction: dir, cost, safety_caveat: safety }); }
    });
    if (errors.length) return { ok: false, errors };
    return { ok: true, value: { answer, recommendations: recs, caveat } };
  }

  return {
    CITIES, LABELS, CARE_SENTENCE, DEFAULT_PROFILE, PROFILE_KEYS, DIRECTIONS, WHEN, COSTS, LIMITS,
    SAFETY_NOTE, URGENT_MESSAGE, ACTIONS, ACTION_IDS, ACTION_BY_ID,
    aqiBand, bandNote, demoAir, usableAqi, rankActions, actionToRec, localPlan, localAnswer, detectUrgent, impactTiles,
    localDayKey, restoreDailyDone,
    sanitizeText, normalizeProfile, validateRequest, buildModelContext, buildResponseSchema,
    containsUnsupportedReading, validateAssistantResult,
  };
});
