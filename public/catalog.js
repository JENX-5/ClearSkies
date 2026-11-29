/* Shared reference data and vetted action library for browser and server. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ClearSkiesCatalog = factory();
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
    care: {
      child: 'Child · asthma',
      older: 'Older adult',
      pregnant: 'Pregnant person',
      none: 'No specific needs',
    },
    routine: {
      commute: 'School + work commute',
      home: 'Mostly staying home',
      outdoor: 'Outdoor work or exercise',
    },
    travel: {
      walk_cycle: 'Walk or cycle',
      two_wheeler: 'Two-wheeler',
      transit: 'Public transit',
      car: 'Car',
      mostly_home: 'Rarely travel',
    },
    purifier: { has: 'Has an air purifier', none: 'No air purifier' },
    cooking: {
      gas: 'Gas stove',
      electric: 'Electric or induction',
      solid_fuel: 'Wood, charcoal or biomass',
      other: 'Other / not sure',
    },
    budget: { free: 'No spending', low: 'Small purchases OK', flexible: 'Could buy a purifier' },
  };
  const CARE_SENTENCE = {
    child: 'a household with a child who has asthma',
    older: 'a household with an older adult',
    pregnant: 'a household with a pregnant person',
    none: 'a household with no specific extra-care needs',
  };

  const DEFAULT_PROFILE = {
    city: 'New Delhi, India',
    size: '4',
    care: 'child',
    routine: 'commute',
    travel: 'transit',
    purifier: 'none',
    cooking: 'gas',
    budget: 'low',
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

  const LIMITS = {
    question: 500,
    answer: 800,
    action: 160,
    reason: 400,
    caveat: 300,
    maxPlanRecs: 5,
    maxAskRecs: 3,
    minPlanRecs: 2,
  };

  const SAFETY_NOTE =
    'General information only — not medical advice or a diagnosis. Follow your clinician’s care plan and your local public-health guidance, and seek urgent medical help for severe symptoms.';
  const URGENT_MESSAGE =
    'This may be urgent. If someone is struggling to breathe, has chest pain, or seems very unwell, contact your local emergency number or medical services right away and follow the care plan your clinician gave you. ClearSkies cannot assess symptoms or give medical advice.';

  /* ---------- Action library & ranking ---------- */

  const A = (o) => o;
  const ACTIONS = [
    A({
      id: 'clean_room',
      icon: '⌂',
      tag: 'START AT HOME',
      title: 'Make one room your clean-air corner',
      desc: 'Choose a room with a closable door. Keep windows shut during a poor-air spell and avoid candles and incense. If you have a correctly sized HEPA purifier, run it there.',
      reason:
        'A smaller, closed room is easier to keep cleaner; filtration can reduce particles indoors.',
      impact: 'Lower indoor particle exposure',
      direction: 'lower_indoor_particles',
      cost: 'free',
      when: 'anytime',
      base: 9,
      caveat: 'Never use ozone-generating “air cleaners”; they can irritate the lungs.',
      tune(c, s, add) {
        if (s !== null && s >= 4)
          add(4, 'Outdoor air is in a high band, so a cleaner indoor refuge matters more');
        if (s !== null && s <= 1) add(-4, 'Outdoor air is in a lower band');
        if (c.care === 'child' || c.care === 'older')
          add(2, 'Children and older adults are generally more sensitive to particles');
      },
    }),
    A({
      id: 'combine_trips',
      icon: '↗',
      tag: 'GETTING AROUND',
      title: 'Combine trips or choose a cleaner ride',
      desc: 'For the school run, try one shared carpool, a low-emission transit option, or combining errands. Skip outdoor cycling or brisk walking during high readings.',
      reason: 'Fewer separate vehicle trips can reduce fuel use and time spent beside traffic.',
      impact: 'Fewer solo trips',
      direction: 'lower_emissions',
      cost: 'free',
      when: 'morning',
      base: 8,
      tune(c, s, add) {
        if (c.routine === 'commute') add(3, 'Your day includes a commute');
        if (c.routine === 'home' || c.travel === 'mostly_home') add(-5, 'You rarely travel');
        if (c.travel === 'car') add(1, 'Sharing car trips cuts the most fuel use');
      },
    }),
    A({
      id: 'shift_activity',
      icon: '☼',
      tag: 'A LITTLE LATER',
      title: 'Move outdoor activity to a better window',
      desc: 'Shift exercise indoors or reschedule it. Check your local monitor again before heading out; AQI can change through the day.',
      reason:
        'Shorter outdoor exertion during a pollution spike means less time breathing polluted air.',
      impact: 'Less outdoor exposure',
      direction: 'lower_exposure',
      cost: 'free',
      when: 'daytime',
      base: 7,
      tune(c, s, add) {
        if (c.routine === 'outdoor') add(3, 'Your day includes outdoor work or exercise');
        if (c.care !== 'none') add(2, 'Someone in the household may be more sensitive');
        if (s !== null && s <= 1) add(-4, 'Outdoor air is in a lower band');
        if (s !== null && s >= 3) add(2, 'Outdoor air is in a higher band');
        if (c.routine === 'home') add(-3, 'You expect to stay home');
      },
    }),
    A({
      id: 'vent_cooking',
      icon: '♨',
      tag: 'IN THE KITCHEN',
      title: 'Vent cooking smoke outside',
      desc: 'Use a range hood that vents outdoors and cook with lids when practical. Avoid frying or burning food when the room is closed up.',
      reason:
        'Cooking can add fine particles indoors, especially with high-heat frying or gas burners.',
      impact: 'Fewer indoor particles',
      direction: 'lower_indoor_particles',
      cost: 'free',
      when: 'evening',
      base: 6,
      caveat: 'Only open a window briefly if outdoor air is better than indoor air.',
      tune(c, s, add) {
        if (c.routine === 'home') add(2, 'You will be home more, so more time near cooking');
        if (c.cooking === 'solid_fuel') add(3, 'Solid-fuel cooking produces a lot of smoke');
        if (c.cooking === 'gas') add(2, 'Gas burners add particles and gases indoors');
        if (c.cooking === 'electric')
          add(-2, 'Electric cooking produces fewer combustion emissions');
      },
    }),
    A({
      id: 'share_ride',
      icon: '✿',
      tag: 'A SMALL COMMUNITY WIN',
      title: 'Share a ride or a clean-air room',
      desc: 'Ask a neighbor to combine a school trip, or coordinate a cleaner shared indoor space with your building or school.',
      reason: 'A shared plan can make a low-emission choice easier for several households.',
      impact: 'Community-wide benefit',
      direction: 'community_benefit',
      cost: 'free',
      when: 'anytime',
      base: 5,
      tune(c, s, add) {
        if (c.routine === 'commute') add(3, 'Your day includes a commute that neighbors may share');
        if (c.travel === 'mostly_home') add(-3, 'You rarely travel');
      },
    }),
    A({
      id: 'check_reading',
      icon: '◎',
      tag: 'BEFORE YOU GO OUT',
      title: 'Check a trusted local reading first',
      desc: 'Look at your national or city air-quality service before outdoor plans, and again later in the day. Readings can differ between nearby areas.',
      reason:
        'Air can change through the day, and the reading on this page may not match your street.',
      impact: 'Better-timed outdoor plans',
      direction: 'lower_exposure',
      cost: 'free',
      when: 'morning',
      base: 7,
      tune(c, s, add) {
        if (s === null)
          add(4, 'There is no current reading on this page, so a local check matters');
      },
    }),
    A({
      id: 'seal_windows',
      icon: '▣',
      tag: 'START AT HOME',
      title: 'Close windows and block obvious gaps',
      desc: 'Keep windows and vents you do not need shut during poor-air spells. Towels or draught strips on door and window gaps are inexpensive.',
      reason: 'Less outdoor air leaking in can mean fewer outdoor particles indoors.',
      impact: 'Fewer outdoor particles indoors',
      direction: 'lower_indoor_particles',
      cost: 'low',
      when: 'anytime',
      base: 6,
      caveat:
        'Keep some ventilation if you use gas appliances or heaters, and air the home briefly when outdoor air improves.',
      tune(c, s, add) {
        if (s !== null && s >= 3) add(2, 'Outdoor air is in a higher band');
        if (s !== null && s <= 1) add(-4, 'Outdoor air is in a lower band');
      },
    }),
    A({
      id: 'damp_clean',
      icon: '◌',
      tag: 'START AT HOME',
      title: 'Damp-dust instead of dry sweeping',
      desc: 'Wipe surfaces with a damp cloth and wet-mop floors rather than sweeping, so settled dust is not stirred back into the air.',
      reason: 'Dry sweeping can lift settled particles back into the air you breathe.',
      impact: 'Fewer indoor particles',
      direction: 'lower_indoor_particles',
      cost: 'free',
      when: 'daytime',
      base: 3,
      tune(c, s, add) {
        if (c.care === 'child') add(1, 'Children spend a lot of time near floors');
      },
    }),
    A({
      id: 'reduce_smoke_sources',
      icon: '≈',
      tag: 'AT THE SOURCE',
      title: 'Cut indoor smoke sources',
      desc: 'Skip candles, incense and indoor smoking. Where you have a safe alternative, avoid burning wood, charcoal or waste for heat or cooking.',
      reason: 'Smoke you create indoors adds directly to the particles you are trying to avoid.',
      impact: 'Fewer indoor particles',
      direction: 'lower_indoor_particles',
      cost: 'free',
      when: 'anytime',
      base: 5,
      caveat:
        'Do not give up heating in cold weather without a safe alternative; ventilate briefly instead if you must burn fuel.',
      tune(c, s, add) {
        if (c.cooking === 'solid_fuel')
          add(7, 'You cook with solid fuel, a major indoor smoke source');
      },
    }),
    A({
      id: 'run_purifier',
      icon: '❖',
      tag: 'USE WHAT YOU HAVE',
      title: 'Run your purifier in the clean-air room',
      desc: 'Keep the door closed and run the purifier on a steady setting in the room where the family spends most time, such as the bedroom at night.',
      reason: 'Filtration works best in a smaller closed space sized to the purifier.',
      impact: 'Lower indoor particle exposure',
      direction: 'lower_indoor_particles',
      cost: 'free',
      when: 'anytime',
      base: 8,
      caveat:
        'Use a purifier that is not an ozone generator, and follow the maker’s filter-change advice.',
      requires: (c) => c.purifier === 'has',
      tune(c, s, add) {
        if (s !== null && s >= 3)
          add(5, 'Outdoor air is in a higher band, so using the purifier you already own matters');
        if (s !== null && s <= 1) add(-4, 'Outdoor air is in a lower band');
      },
    }),
    A({
      id: 'consider_purifier',
      icon: '❖',
      tag: 'IF IT’S IN BUDGET',
      title: 'Consider a true-HEPA purifier for one room',
      desc: 'If buying one is feasible, look for a true-HEPA unit sized for the room, and avoid ozone-generating devices. The no-cost steps above still matter most.',
      reason: 'A correctly sized HEPA purifier can lower indoor particle levels in a closed room.',
      impact: 'Lower indoor particle exposure',
      direction: 'lower_indoor_particles',
      cost: 'moderate',
      when: 'anytime',
      base: 4,
      requires: (c) => c.purifier === 'none',
      tune(c, s, add) {
        if (s !== null && s >= 4) add(2, 'Outdoor air is in a high band');
      },
    }),
    A({
      id: 'respirator',
      icon: '◔',
      tag: 'IF YOU MUST GO OUT',
      title: 'Consider a well-fitting particulate respirator',
      desc: 'For unavoidable time outdoors on poor-air days, an N95, FFP2 or KN95-type respirator that seals well on the face may reduce the particles you breathe in.',
      reason: 'Respirators that fit closely filter fine particles; loose cloth masks do much less.',
      impact: 'Less particle inhalation outdoors',
      direction: 'lower_exposure',
      cost: 'low',
      when: 'daytime',
      base: 5,
      caveat:
        'May not suit young children or people with breathing difficulties—ask a clinician. It does not replace limiting time outside.',
      requires: (c, s) => c.routine !== 'home' && (s === null || s >= 2),
      tune(c, s, add) {
        if (c.routine === 'outdoor') add(2, 'You spend time outdoors');
        if (c.travel === 'two_wheeler' || c.travel === 'walk_cycle')
          add(1, 'Open-air travel means direct exposure');
        if (s !== null && s >= 4) add(2, 'Outdoor air is in a high band');
      },
    }),
    A({
      id: 'quieter_route',
      icon: '↝',
      tag: 'GETTING AROUND',
      title: 'Pick a quieter route and time',
      desc: 'If you walk, cycle or ride a two-wheeler, choose side streets or green routes away from heavy traffic, and avoid the busiest rush-hour stretch if you can.',
      reason: 'Particle and gas levels are often higher right beside busy roads.',
      impact: 'Less traffic-fume exposure',
      direction: 'lower_exposure',
      cost: 'free',
      when: 'morning',
      base: 6,
      requires: (c) =>
        (c.travel === 'walk_cycle' || c.travel === 'two_wheeler') && c.routine !== 'home',
      tune(c, s, add) {
        add(2, 'You travel in the open air');
        if (s !== null && s >= 3) add(1, 'Outdoor air is in a higher band');
      },
    }),
    A({
      id: 'care_plan',
      icon: '♡',
      tag: 'BE PREPARED',
      title: 'Keep the care plan and medicines within reach',
      desc: 'Have your clinician’s care plan, any prescribed medicines, and emergency contacts easy to find, and agree who will check in on the person who needs extra care.',
      reason: 'Poor-air days are easier to manage when the usual care plan is ready to follow.',
      impact: 'Helps you stay prepared',
      direction: 'supports_preparedness',
      cost: 'free',
      when: 'morning',
      base: 5,
      caveat:
        'Follow your clinician’s advice. Seek urgent medical help for severe symptoms such as trouble breathing.',
      requires: (c) => c.care !== 'none',
      tune(c, s, add) {
        add(3, 'Someone in the household may need extra care');
      },
    }),
  ];
  const ACTION_BY_ID = Object.fromEntries(ACTIONS.map((a) => [a.id, a]));
  const ACTION_IDS = ACTIONS.map((a) => a.id);

  return {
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
  };
});
