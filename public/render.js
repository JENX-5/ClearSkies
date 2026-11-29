/* Browser presentation for the household plan, air card, and AI answers. */
(function (root, factory) {
  root.ClearSkiesRenderer = factory;
})(typeof self !== 'undefined' ? self : this, function createRenderer(core, state, helpers) {
  'use strict';
  const { $, h, ctx, saveDone, syncDoneDay, fallbackText } = helpers;
  const L = core.LABELS;
  const slug = (value) =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 40);
  const fmtTime = (iso) =>
    new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(iso),
    );

  /* ---------- Rendering ---------- */
  function renderLabels() {
    const p = state.profile;
    $('locationLabel').textContent = p.city;
    $('householdLabel').textContent = L.size[p.size];
    $('needsLabel').textContent = L.care[p.care];
    $('commuteLabel').textContent = L.routine[p.routine];
    $('travelLabel').textContent = L.travel[p.travel];
    $('homeLabel').textContent = `${L.purifier[p.purifier]} · ${L.cooking[p.cooking]}`;
  }

  function renderAir() {
    const a = state.air || core.demoAir(state.profile.city);
    const hasNumber =
      (a.status === 'demo' || a.status === 'live' || a.status === 'stale') &&
      Number.isFinite(a.aqi);
    const headings = {
      demo: 'ILLUSTRATIVE OUTDOOR AIR',
      live: 'OUTDOOR AIR · MODELLED',
      stale: 'OUTDOOR AIR · OUT OF DATE',
      unavailable: 'OUTDOOR AIR · NOT AVAILABLE',
      loading: 'OUTDOOR AIR · CHECKING…',
    };
    $('airHeading').textContent = headings[a.status] || headings.unavailable;
    $('aqiNumber').textContent = hasNumber ? String(a.aqi) : '—';
    $('aqiNumber').classList.toggle('muted-number', a.status === 'stale' || !hasNumber);
    $('aqiStatus').textContent = hasNumber
      ? a.status === 'stale'
        ? `${a.band} (old value)`
        : a.band
      : a.status === 'loading'
        ? 'Checking latest reading'
        : 'No current reading';
    $('aqiSub').textContent =
      {
        demo: 'US AQI · illustrative demo',
        live: 'US AQI · modelled estimate',
        stale: 'US AQI · too old to use',
      }[a.status] || '';
    const showMeter = a.status === 'demo' || a.status === 'live';
    $('meter').hidden = !showMeter;
    document.querySelector('.meter-labels').hidden = !showMeter;
    if (showMeter) {
      $('meterFill').style.left = `${Math.min(94, Math.max(8, (a.aqi / 350) * 100))}%`;
      $('meter').setAttribute(
        'aria-label',
        `Scale from Good to Hazardous. Current value ${a.aqi}, ${a.band}.`,
      );
    }
    $('airNote').textContent =
      a.status === 'demo'
        ? core.bandNote(a.bandIndex)
        : a.note || core.bandNote(a.status === 'live' ? a.bandIndex : null);
    const src = $('airSource');
    src.textContent = '';
    if (a.status === 'demo')
      src.append(
        'Illustrative demo scenario — not a live reading. Check your local air-quality service.',
      );
    else if (a.status === 'live' || a.status === 'stale') {
      const when = a.updatedAt
        ? `${fmtTime(a.updatedAt)}${Number.isFinite(a.ageMinutes) ? ` (${a.ageMinutes} min ago)` : ''}`
        : 'unknown time';
      src.append(
        `Source: `,
        a.source && a.source.url
          ? h(
              'a',
              { href: a.source.url, target: '_blank', rel: 'noopener noreferrer' },
              a.source.name,
            )
          : a.source
            ? a.source.name
            : '',
        `. Model estimate for a wide grid cell, not a street-level sensor. ${a.status === 'stale' ? 'Last updated' : 'Updated'} ${when}. ${a.attribution || ''}`,
      );
    }
    $('liveDot').classList.toggle('on', a.status === 'live');
  }

  function recKey(r) {
    return r.based_on && r.based_on !== 'other' ? r.based_on : `x-${slug(r.action)}`;
  }

  function recCard(r, index) {
    const key = recKey(r);
    const isDone = state.done.has(key);
    const dirLabel = core.DIRECTIONS[r.impact_direction] || core.DIRECTIONS.uncertain;
    const body = h(
      'div',
      { class: 'rec-body' },
      h('div', { class: 'rec-tag', text: r.tag || 'FOR YOUR HOUSEHOLD' }),
      h('h3', { text: r.action }),
      h('p', { text: r.details || r.reason }),
      h(
        'div',
        { class: 'chips' },
        h('span', { class: 'impact-label', text: dirLabel }),
        h('span', { class: 'cost-label', text: core.COSTS[r.cost] || '' }),
        r.when && r.when !== 'anytime'
          ? h('span', { class: 'cost-label', text: core.WHEN[r.when] })
          : null,
      ),
      r.safety_caveat
        ? h('p', { class: 'caveat' }, h('strong', { text: 'Safety note: ' }), r.safety_caveat)
        : null,
      r.details
        ? h(
            'details',
            { class: 'why' },
            h('summary', { text: 'Why this?' }),
            h('p', {
              text: `${r.reason} Tailored to ${state.profile.city}, ${core.CARE_SENTENCE[state.profile.care]}, and a ${L.routine[state.profile.routine].toLowerCase()} routine.`,
            }),
            r.notes && r.notes.length
              ? h(
                  'ul',
                  {},
                  r.notes.map((n) => h('li', { text: n })),
                )
              : null,
            h('p', { class: 'fine', text: 'This is general guidance, not a health prediction.' }),
          )
        : null,
    );
    const btn = h('button', {
      type: 'button',
      class: `done-button${isDone ? ' done' : ''}`,
      'aria-pressed': String(isDone),
      'aria-label': `${r.action}: ${isDone ? 'remove from completed actions' : 'mark as done'}`,
      text: isDone ? '✓ Done' : '+ Plan',
    });
    btn.addEventListener('click', () => {
      syncDoneDay();
      if (state.done.has(key)) state.done.delete(key);
      else state.done.add(key);
      saveDone();
      renderCards();
      renderImpact();
      $('recommendations').querySelectorAll('.done-button')[index]?.focus();
    });
    return h(
      'li',
      { class: 'rec-card', 'data-index': index },
      h('div', { class: 'rec-icon', 'aria-hidden': 'true', text: r.icon || '✳' }),
      body,
      btn,
    );
  }

  function builtInRecs() {
    return core.rankActions(ctx(), { limit: 4 }).map((r) => core.actionToRec(r.action, r.notes));
  }

  // Enrich validated recommendations with cosmetic library fields (icon, tag; details only for built-in guidance).
  function enrich(recs, source) {
    return recs.map((r) => {
      const lib = core.ACTION_BY_ID[r.based_on];
      const out = { ...r, icon: lib ? lib.icon : '✳', tag: lib ? lib.tag : 'FOR YOUR HOUSEHOLD' };
      if (source === 'local' && lib) {
        out.details = lib.desc;
        out.notes =
          core.rankActions(ctx(), { limit: 20 }).find((x) => x.action.id === lib.id)?.notes || [];
      }
      return out;
    });
  }

  function renderBadge() {
    const badge = $('sourceBadge');
    let text;
    let cls = 'source-badge';
    if (state.plan && state.plan.source === 'ai') {
      text = `AI-generated plan${state.plan.model ? ` · ${state.plan.model}` : ''}`;
      cls += ' ai';
    } else if (state.plan)
      text = `Built-in guidance — ${fallbackText[state.plan.fallbackReason] || 'AI not used'}`;
    else if (!state.caps.server) text = 'Built-in guidance (offline mode)';
    else if (!state.caps.ai) text = 'Built-in guidance (no AI model configured)';
    else text = 'Built-in guidance';
    badge.className = cls;
    badge.textContent = text;
  }

  function renderCards() {
    syncDoneDay();
    const recs = state.plan
      ? enrich(state.plan.result.recommendations, state.plan.source)
      : builtInRecs();
    const list = $('recommendations');
    list.replaceChildren(...recs.map(recCard));
    renderBadge();
  }

  function renderImpact() {
    $('impactGrid').replaceChildren(
      ...core
        .impactTiles(state.profile, state.done, state.air)
        .map(([v, p]) =>
          h(
            'li',
            { class: 'impact-tile' },
            h('div', { class: 'impact-value', text: v }),
            h('p', { text: p }),
          ),
        ),
    );
  }

  function renderAbout() {
    $('aboutAi').textContent = state.caps.ai
      ? `AI is enabled on this server${state.caps.model ? ` (model: ${state.caps.model})` : ''}. When you tap “Personalize with AI” or ask a question, your household selections and question text are sent to this app’s server, which forwards only the details needed to the configured AI provider. Replies must match a strict format and pass safety checks; otherwise built-in guidance is shown and labelled.`
      : 'No AI model is configured, so everything is produced by the built-in guidance. Your selections and questions are not sent to any AI service.';
    $('aboutAir').textContent =
      state.caps.aqiMode === 'live'
        ? 'Outdoor readings come from the Open-Meteo Air Quality API, which provides Copernicus (CAMS) model estimates on a wide grid rather than local sensor readings. If a reading is missing or old, it is not used.'
        : 'The outdoor reading is an illustrative demo scenario for the chosen city. It is not live data.';
  }

  function renderAll() {
    renderLabels();
    renderAir();
    renderCards();
    renderImpact();
    renderAbout();
    $('aiPlanButton').hidden = !state.caps.ai;
    $('safetyNote').textContent = core.SAFETY_NOTE;
  }

  function showAnswer(res) {
    const box = $('answer');
    box.hidden = false;
    box.removeAttribute('aria-busy');
    const label =
      res.source === 'ai'
        ? `AI-generated${res.model ? ` · ${res.model}` : ''}`
        : res.urgent
          ? 'Safety information'
          : `Built-in guidance${res.fallbackReason && res.fallbackReason !== 'not_configured' && state.caps.ai ? ` — ${fallbackText[res.fallbackReason] || ''}` : ''}`;
    const recs = enrich(res.result.recommendations, res.source);
    box.replaceChildren(
      h('span', { class: `source-badge${res.source === 'ai' ? ' ai' : ''}`, text: label }),
      h('p', { class: 'answer-text', text: res.result.answer }),
      recs.length
        ? h(
            'ul',
            { class: 'answer-recs' },
            recs.map((r) =>
              h(
                'li',
                {},
                h('strong', { text: r.action }),
                ' — ',
                r.reason,
                h(
                  'span',
                  { class: 'chips' },
                  h('span', { class: 'impact-label', text: core.DIRECTIONS[r.impact_direction] }),
                  h('span', { class: 'cost-label', text: core.COSTS[r.cost] }),
                ),
                r.safety_caveat
                  ? h(
                      'span',
                      { class: 'caveat' },
                      h('strong', { text: 'Safety note: ' }),
                      r.safety_caveat,
                    )
                  : null,
              ),
            ),
          )
        : null,
      res.result.caveat ? h('p', { class: 'caveat', text: res.result.caveat }) : null,
      h('p', { class: 'fine', text: core.SAFETY_NOTE }),
    );
  }

  return { renderAll, renderAir, showAnswer };
});
