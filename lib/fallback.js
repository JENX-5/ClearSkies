/**
 * Local fallback answer engine — preserved and extended from the original app.js.
 *
 * Returns a structured response matching the AI response schema so the
 * frontend can render either source identically.
 */

const careNames = {
  child: 'Child · asthma',
  older: 'Older adult',
  pregnant: 'Pregnant person',
  none: 'No specific needs',
};

const routineNames = {
  commute: 'School + work commute',
  home: 'Mostly staying home',
  outdoor: 'Outdoor work or exercise',
};

/**
 * @param {string} question
 * @param {{ city:string, aqi:number, aqiLabel:string, size:string, care:string, routine:string }} ctx
 * @returns {{ summary:string, recommendations:Array }}
 */
export function localFallbackAnswer(question, ctx) {
  const q = question.toLowerCase();
  const careName = careNames[ctx.care] || 'your household';
  const routineName = routineNames[ctx.routine] || 'your day';

  if (/sport|exercise|outdoor|run|play|jog|walk/.test(q)) {
    return {
      summary: `With the illustrative ${ctx.aqi} AQI scenario, consider moving strenuous play indoors or rescheduling, especially for ${careName.toLowerCase()}. Check your local live reading before deciding.`,
      recommendations: [
        {
          action: 'Move strenuous activity indoors or reschedule to a lower-AQI window',
          reason: 'Shorter outdoor exertion during a pollution spike means less time breathing polluted air.',
          impact_direction: 'Reduces outdoor exposure time',
          safety_caveat: 'A well-fitting particulate respirator may reduce exposure outdoors when needed, but it does not replace medical advice.',
        },
        {
          action: 'Check your local air-quality monitor again before heading out',
          reason: 'AQI can change through the day; a later window may be significantly better.',
          impact_direction: 'Better timing of outdoor activities',
          safety_caveat: null,
        },
      ],
    };
  }

  if (/purifier|filter|no air|clean.*air/.test(q)) {
    return {
      summary: 'You can still reduce particles without a purifier: close windows during a pollution spike, choose one room with a closable door, and avoid indoor smoke sources.',
      recommendations: [
        {
          action: 'Close windows and designate one room as a clean-air space',
          reason: 'A smaller, closed room is easier to keep cleaner even without a purifier.',
          impact_direction: 'Lower indoor particle exposure',
          safety_caveat: null,
        },
        {
          action: 'Avoid candles, incense, and indoor smoking',
          reason: 'These add fine particles indoors on top of outdoor pollution.',
          impact_direction: 'Fewer indoor particle sources',
          safety_caveat: null,
        },
        {
          action: 'If buying a purifier is feasible, look for a true HEPA unit sized for the room',
          reason: 'HEPA filtration can meaningfully reduce indoor PM2.5.',
          impact_direction: 'Significant particle reduction when running',
          safety_caveat: 'Avoid ozone-generating devices.',
        },
      ],
    };
  }

  if (/cook|kitchen|smoke|fry|stove/.test(q)) {
    return {
      summary: 'Cooking can add fine particles indoors. Ventilating cooking smoke outside and using lids can help.',
      recommendations: [
        {
          action: 'Turn on an outdoor-venting range hood before cooking and keep it running afterward',
          reason: 'Venting smoke directly outside prevents indoor particle buildup.',
          impact_direction: 'Fewer indoor particles from cooking',
          safety_caveat: null,
        },
        {
          action: 'Use lids and choose lower-smoke cooking methods when practical',
          reason: 'High-heat frying generates more fine particles than simmering or steaming.',
          impact_direction: 'Reduced particle generation',
          safety_caveat: 'If there is no hood, open a window briefly only when outdoor air is better.',
        },
      ],
    };
  }

  if (/commut|school|traffic|ride|travel|bus|metro|car/.test(q)) {
    return {
      summary: `For your ${routineName.toLowerCase()}, combine errands or coordinate a shared ride where practical. Avoid strenuous travel beside busy roads during poor readings.`,
      recommendations: [
        {
          action: 'Combine trips or coordinate a shared ride',
          reason: 'Fewer separate vehicle trips reduce fuel use and time spent beside traffic.',
          impact_direction: 'Fewer solo trips and less traffic exposure',
          safety_caveat: null,
        },
        {
          action: 'Avoid walking or cycling beside busy roads when AQI is high',
          reason: 'Roadside particle concentrations are higher, and exercise increases breathing rate.',
          impact_direction: 'Lower exposure during commute',
          safety_caveat: 'Check current conditions before leaving.',
        },
      ],
    };
  }

  if (/mask|respirator|n95/.test(q)) {
    return {
      summary: 'A well-fitting particulate respirator (such as N95 or FFP2) can reduce fine particle inhalation outdoors, but fit and comfort matter.',
      recommendations: [
        {
          action: 'Use a well-fitting N95 or FFP2 respirator for unavoidable outdoor time during high AQI',
          reason: 'These masks filter a significant fraction of fine particles when properly fitted.',
          impact_direction: 'Reduced particle inhalation outdoors',
          safety_caveat: 'Masks are harder for young children and people with breathing difficulties. Follow your clinician\'s advice on suitability.',
        },
        {
          action: 'Prioritize reducing time outdoors over relying on a mask alone',
          reason: 'Even a good mask is imperfect; less exposure time compounds the benefit.',
          impact_direction: 'Lower total exposure',
          safety_caveat: null,
        },
      ],
    };
  }

  // General fallback
  return {
    summary: `For ${ctx.city}, start with your clean-air room and reduce strenuous outdoor time during poor readings. For a ${careName.toLowerCase()} household, follow your clinician's care plan and check local air-quality updates.`,
    recommendations: [
      {
        action: 'Designate one room as a clean-air space with windows closed',
        reason: 'Focusing filtration and reducing leakage in one room gives the best indoor improvement.',
        impact_direction: 'Lower indoor particle exposure',
        safety_caveat: null,
      },
      {
        action: 'Reduce strenuous outdoor time and check local readings before going out',
        reason: 'AQI varies through the day; timing matters.',
        impact_direction: 'Less outdoor exposure during peaks',
        safety_caveat: 'Follow your clinician\'s care plan for anyone with respiratory conditions.',
      },
      {
        action: 'Ventilate cooking smoke outside and avoid indoor smoke sources',
        reason: 'Indoor sources add to the particle load from outdoor pollution.',
        impact_direction: 'Fewer indoor particles',
        safety_caveat: null,
      },
    ],
  };
}
