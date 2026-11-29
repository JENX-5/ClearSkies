/* ClearSkies client. Built-in guidance always works offline; AI and live AQI are optional server features. */
(function () {
  'use strict';
  const core = window.ClearSkiesCore;
  const $ = (id) => document.getElementById(id);
  const L = core.LABELS;

  /* ---------- State ---------- */
  const state = {
    profile: { ...core.DEFAULT_PROFILE },
    done: new Set(),
    doneDay: core.localDayKey(),
    caps: { checked: false, server: false, ai: false, model: null, aqiMode: 'demo' },
    air: null,          // current air object (demo | live | stale | unavailable | loading)
    plan: null,         // validated AI/server plan payload, or null to show built-in ranking
    busy: false,
  };

  const FALLBACK_TEXT = {
    not_configured: 'no AI model is configured',
    unavailable: 'the AI service is unavailable',
    invalid_response: 'the AI reply did not pass safety checks',
    refused: 'the AI service declined this request',
    urgent_safety: 'safety information is shown instead',
    offline: 'the server could not be reached',
  };

  /* ---------- Helpers ---------- */
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [name, value] of Object.entries(attrs || {})) {
      if (value === false || value === null || value === undefined) continue;
      if (name === 'class') el.className = value;
      else if (name === 'text') el.textContent = value;
      else el.setAttribute(name, value === true ? '' : value);
    }
    for (const kid of kids.flat()) {
      if (kid === null || kid === undefined || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }
  const announce = (msg) => { const s = $('liveStatus'); s.textContent = ''; setTimeout(() => { s.textContent = msg; }, 50); };
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
  const fmtTime = (iso) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
  const ctx = () => ({ ...state.profile, air: state.air });

  function loadSaved() {
    try {
      const saved = JSON.parse(localStorage.getItem('clearskies-profile') || 'null');
      if (saved) state.profile = core.normalizeProfile(saved);
      const done = JSON.parse(localStorage.getItem('clearskies-done') || 'null');
      state.done = new Set(core.restoreDailyDone(done, state.doneDay));
    } catch { /* storage unavailable or corrupted: use defaults */ }
  }
  const saveProfile = () => { try { localStorage.setItem('clearskies-profile', JSON.stringify(state.profile)); } catch { /* ignore */ } };
  const saveDone = () => { try { localStorage.setItem('clearskies-done', JSON.stringify({ day: state.doneDay, actions: [...state.done] })); } catch { /* ignore */ } };
  function syncDoneDay() {
    const today = core.localDayKey();
    if (state.doneDay !== today) { state.doneDay = today; state.done.clear(); saveDone(); }
  }

  /* ---------- Server calls (optional) ---------- */
  async function api(path, options) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 35000);
    try {
      const res = await fetch(path, { ...options, signal: ctl.signal });
      const data = await res.json().catch(() => null);
      return { ok: res.ok, status: res.status, data };
    } finally { clearTimeout(timer); }
  }

  async function detectCapabilities() {
    if (location.protocol === 'file:') { state.caps.checked = true; return; }
    try {
      const { ok, data } = await api('/api/config');
      if (ok && data && data.ai && data.aqi) {
        state.caps = { checked: true, server: true, ai: Boolean(data.ai.configured), model: typeof data.ai.model === 'string' ? data.ai.model.slice(0, 60) : null, aqiMode: data.aqi.mode === 'live' ? 'live' : 'demo' };
      }
    } catch { /* static hosting or offline: built-in mode */ }
    state.caps.checked = true;
  }

  function safeAir(a) {
    if (!a || !['live', 'stale', 'unavailable', 'demo'].includes(a.status)) return { status: 'unavailable', aqi: null, note: 'The air-quality service returned an unexpected reply.' };
    const aqi = Number(a.aqi);
    const band = core.aqiBand(aqi);
    const src = a.source && typeof a.source.name === 'string' ? a.source : { name: 'Open-Meteo Air Quality API · CAMS model data', url: 'https://open-meteo.com/en/docs/air-quality-api' };
    return {
      status: a.status, aqi: Number.isFinite(aqi) ? aqi : null, band: band ? band.label : null, bandIndex: band ? band.index : null,
      updatedAt: typeof a.updatedAt === 'string' && !Number.isNaN(Date.parse(a.updatedAt)) ? a.updatedAt : null,
      ageMinutes: Number.isFinite(a.ageMinutes) ? a.ageMinutes : null, source: { name: String(src.name).slice(0, 120), url: src.url === 'https://open-meteo.com/en/docs/air-quality-api' ? src.url : null },
      attribution: typeof a.source?.attribution === 'string' ? a.source.attribution.slice(0, 200) : '', note: typeof a.note === 'string' ? a.note.slice(0, 300) : '',
    };
  }

  async function refreshAir() {
    if (state.caps.aqiMode !== 'live') { state.air = core.demoAir(state.profile.city); renderAll(); return; }
    state.air = { status: 'loading', aqi: null };
    renderAir();
    try {
      const { ok, data } = await api(`/api/aqi?city=${encodeURIComponent(state.profile.city)}`);
      state.air = ok ? safeAir(data) : { status: 'unavailable', aqi: null, note: 'The air-quality service could not be reached. Check a trusted local source.' };
    } catch {
      state.air = { status: 'unavailable', aqi: null, note: 'The air-quality service could not be reached. Check a trusted local source.' };
    }
    renderAll();
    announce(state.air.status === 'live' ? 'Air reading updated.' : 'No current air reading is available.');
  }

  // Calls the server assistant, validates the reply, and falls back to built-in guidance on any problem.
  async function askAssistant(mode, question) {
    const body = { mode, profile: state.profile, ...(mode === 'ask' ? { question } : {}) };
    let payload = null; let failure = 'offline';
    try {
      const res = await api('/api/assistant', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (res.ok && res.data && (res.data.source === 'ai' || res.data.source === 'local')) payload = res.data;
      else if (res.status === 429) failure = 'unavailable';
      else if (res.status === 400) failure = 'invalid_response';
    } catch { /* network error or timeout */ }
    if (payload) {
      const checked = core.validateAssistantResult(payload.result, { mode, strictText: false });
      if (checked.ok) {
        return {
          source: payload.source, model: typeof payload.model === 'string' ? payload.model.slice(0, 60) : null,
          fallbackReason: payload.fallbackReason || null, result: checked.value, urgent: payload.fallbackReason === 'urgent_safety',
          air: payload.air ? safeAir(payload.air) : null,
        };
      }
      failure = 'invalid_response';
    }
    const result = mode === 'plan' ? core.localPlan(ctx()) : core.localAnswer(question, ctx());
    return { source: 'local', model: null, fallbackReason: failure, result, urgent: Boolean(result.urgent) };
  }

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
    const hasNumber = (a.status === 'demo' || a.status === 'live' || a.status === 'stale') && Number.isFinite(a.aqi);
    const headings = { demo: 'ILLUSTRATIVE OUTDOOR AIR', live: 'OUTDOOR AIR · MODELLED', stale: 'OUTDOOR AIR · OUT OF DATE', unavailable: 'OUTDOOR AIR · NOT AVAILABLE', loading: 'OUTDOOR AIR · CHECKING…' };
    $('airHeading').textContent = headings[a.status] || headings.unavailable;
    $('aqiNumber').textContent = hasNumber ? String(a.aqi) : '—';
    $('aqiNumber').classList.toggle('muted-number', a.status === 'stale' || !hasNumber);
    $('aqiStatus').textContent = hasNumber ? (a.status === 'stale' ? `${a.band} (old value)` : a.band) : (a.status === 'loading' ? 'Checking latest reading' : 'No current reading');
    $('aqiSub').textContent = { demo: 'US AQI · illustrative demo', live: 'US AQI · modelled estimate', stale: 'US AQI · too old to use' }[a.status] || '';
    const showMeter = a.status === 'demo' || a.status === 'live';
    $('meter').hidden = !showMeter;
    document.querySelector('.meter-labels').hidden = !showMeter;
    if (showMeter) {
      $('meterFill').style.left = `${Math.min(94, Math.max(8, a.aqi / 350 * 100))}%`;
      $('meter').setAttribute('aria-label', `Scale from Good to Hazardous. Current value ${a.aqi}, ${a.band}.`);
    }
    $('airNote').textContent = a.status === 'demo' ? core.bandNote(a.bandIndex) : (a.note || core.bandNote(a.status === 'live' ? a.bandIndex : null));
    const src = $('airSource'); src.textContent = '';
    if (a.status === 'demo') src.append('Illustrative demo scenario — not a live reading. Check your local air-quality service.');
    else if (a.status === 'live' || a.status === 'stale') {
      const when = a.updatedAt ? `${fmtTime(a.updatedAt)}${Number.isFinite(a.ageMinutes) ? ` (${a.ageMinutes} min ago)` : ''}` : 'unknown time';
      src.append(`Source: `, a.source && a.source.url ? h('a', { href: a.source.url, target: '_blank', rel: 'noopener noreferrer' }, a.source.name) : (a.source ? a.source.name : ''),
        `. Model estimate for a wide grid cell, not a street-level sensor. ${a.status === 'stale' ? 'Last updated' : 'Updated'} ${when}. ${a.attribution || ''}`);
    }
    $('liveDot').classList.toggle('on', a.status === 'live');
  }

  function recKey(r) { return r.based_on && r.based_on !== 'other' ? r.based_on : `x-${slug(r.action)}`; }

  function recCard(r, index) {
    const key = recKey(r);
    const isDone = state.done.has(key);
    const dirLabel = core.DIRECTIONS[r.impact_direction] || core.DIRECTIONS.uncertain;
    const body = h('div', { class: 'rec-body' },
      h('div', { class: 'rec-tag', text: r.tag || 'FOR YOUR HOUSEHOLD' }),
      h('h3', { text: r.action }),
      h('p', { text: r.details || r.reason }),
      h('div', { class: 'chips' },
        h('span', { class: 'impact-label', text: dirLabel }),
        h('span', { class: 'cost-label', text: core.COSTS[r.cost] || '' }),
        r.when && r.when !== 'anytime' ? h('span', { class: 'cost-label', text: core.WHEN[r.when] }) : null),
      r.safety_caveat ? h('p', { class: 'caveat' }, h('strong', { text: 'Safety note: ' }), r.safety_caveat) : null,
      r.details ? h('details', { class: 'why' },
        h('summary', { text: 'Why this?' }),
        h('p', { text: `${r.reason} Tailored to ${state.profile.city}, ${core.CARE_SENTENCE[state.profile.care]}, and a ${L.routine[state.profile.routine].toLowerCase()} routine.` }),
        r.notes && r.notes.length ? h('ul', {}, r.notes.map((n) => h('li', { text: n }))) : null,
        h('p', { class: 'fine', text: 'This is general guidance, not a health prediction.' })) : null);
    const btn = h('button', { type: 'button', class: `done-button${isDone ? ' done' : ''}`, 'aria-pressed': String(isDone), 'aria-label': `${r.action}: ${isDone ? 'remove from completed actions' : 'mark as done'}`, text: isDone ? '✓ Done' : '+ Plan' });
    btn.addEventListener('click', () => {
      syncDoneDay();
      if (state.done.has(key)) state.done.delete(key);
      else state.done.add(key);
      saveDone();
      renderCards();
      renderImpact();
      $('recommendations').querySelectorAll('.done-button')[index]?.focus();
    });
    return h('li', { class: 'rec-card', 'data-index': index }, h('div', { class: 'rec-icon', 'aria-hidden': 'true', text: r.icon || '✳' }), body, btn);
  }

  function builtInRecs() {
    return core.rankActions(ctx(), { limit: 4 }).map((r) => core.actionToRec(r.action, r.notes));
  }

  // Enrich validated recommendations with cosmetic library fields (icon, tag; details only for built-in guidance).
  function enrich(recs, source) {
    return recs.map((r) => {
      const lib = core.ACTION_BY_ID[r.based_on];
      const out = { ...r, icon: lib ? lib.icon : '✳', tag: lib ? lib.tag : 'FOR YOUR HOUSEHOLD' };
      if (source === 'local' && lib) { out.details = lib.desc; out.notes = core.rankActions(ctx(), { limit: 20 }).find((x) => x.action.id === lib.id)?.notes || []; }
      return out;
    });
  }

  function renderBadge() {
    const badge = $('sourceBadge');
    let text; let cls = 'source-badge';
    if (state.plan && state.plan.source === 'ai') { text = `AI-generated plan${state.plan.model ? ` · ${state.plan.model}` : ''}`; cls += ' ai'; }
    else if (state.plan) text = `Built-in guidance — ${FALLBACK_TEXT[state.plan.fallbackReason] || 'AI not used'}`;
    else if (!state.caps.server) text = 'Built-in guidance (offline mode)';
    else if (!state.caps.ai) text = 'Built-in guidance (no AI model configured)';
    else text = 'Built-in guidance';
    badge.className = cls; badge.textContent = text;
  }

  function renderCards() {
    syncDoneDay();
    const recs = state.plan ? enrich(state.plan.result.recommendations, state.plan.source) : builtInRecs();
    const list = $('recommendations'); list.replaceChildren(...recs.map(recCard));
    renderBadge();
  }

  function renderImpact() {
    $('impactGrid').replaceChildren(...core.impactTiles(state.profile, state.done, state.air).map(([v, p]) => h('li', { class: 'impact-tile' }, h('div', { class: 'impact-value', text: v }), h('p', { text: p }))));
  }

  function renderAbout() {
    $('aboutAi').textContent = state.caps.ai
      ? `AI is enabled on this server${state.caps.model ? ` (model: ${state.caps.model})` : ''}. When you tap “Personalize with AI” or ask a question, your household selections and question text are sent to this app’s server, which forwards only the details needed to the configured AI provider. Replies must match a strict format and pass safety checks; otherwise built-in guidance is shown and labelled.`
      : 'No AI model is configured, so everything is produced by the built-in guidance. Your selections and questions are not sent to any AI service.';
    $('aboutAir').textContent = state.caps.aqiMode === 'live'
      ? 'Outdoor readings come from the Open-Meteo Air Quality API, which provides Copernicus (CAMS) model estimates on a wide grid rather than local sensor readings. If a reading is missing or old, it is not used.'
      : 'The outdoor reading is an illustrative demo scenario for the chosen city. It is not live data.';
  }

  function renderAll() {
    renderLabels(); renderAir(); renderCards(); renderImpact(); renderAbout();
    $('aiPlanButton').hidden = !state.caps.ai;
    $('safetyNote').textContent = core.SAFETY_NOTE;
  }

  function showAnswer(res) {
    const box = $('answer'); box.hidden = false; box.removeAttribute('aria-busy');
    const label = res.source === 'ai' ? `AI-generated${res.model ? ` · ${res.model}` : ''}`
      : res.urgent ? 'Safety information' : `Built-in guidance${res.fallbackReason && res.fallbackReason !== 'not_configured' && state.caps.ai ? ` — ${FALLBACK_TEXT[res.fallbackReason] || ''}` : ''}`;
    const recs = enrich(res.result.recommendations, res.source);
    box.replaceChildren(
      h('span', { class: `source-badge${res.source === 'ai' ? ' ai' : ''}`, text: label }),
      h('p', { class: 'answer-text', text: res.result.answer }),
      recs.length ? h('ul', { class: 'answer-recs' }, recs.map((r) => h('li', {},
        h('strong', { text: r.action }), ' — ', r.reason,
        h('span', { class: 'chips' }, h('span', { class: 'impact-label', text: core.DIRECTIONS[r.impact_direction] }), h('span', { class: 'cost-label', text: core.COSTS[r.cost] })),
        r.safety_caveat ? h('span', { class: 'caveat' }, h('strong', { text: 'Safety note: ' }), r.safety_caveat) : null))) : null,
      res.result.caveat ? h('p', { class: 'caveat', text: res.result.caveat }) : null,
      h('p', { class: 'fine', text: core.SAFETY_NOTE }));
  }

  /* ---------- Profile dialog ---------- */
  function fillSelect(id, options, selected) {
    const sel = $(id); sel.replaceChildren(...options.map(([v, t]) => h('option', { value: v, text: t, selected: v === selected })));
    sel.value = selected;
  }
  const dlg = $('profileDialog');
  function openProfile() {
    const p = state.profile; const L2 = L;
    fillSelect('citySelect', Object.keys(core.CITIES).map((c) => [c, c]), p.city);
    fillSelect('sizeSelect', Object.entries(L2.size), p.size);
    fillSelect('careSelect', Object.entries(L2.care), p.care);
    fillSelect('routineSelect', Object.entries(L2.routine), p.routine);
    fillSelect('travelSelect', Object.entries(L2.travel), p.travel);
    fillSelect('purifierSelect', Object.entries(L2.purifier), p.purifier);
    fillSelect('cookingSelect', Object.entries(L2.cooking), p.cooking);
    fillSelect('budgetSelect', Object.entries(L2.budget), p.budget);
    dlg.showModal();
  }
  $('profileButton').addEventListener('click', openProfile);
  $('editProfile').addEventListener('click', openProfile);
  $('locationButton').addEventListener('click', openProfile);
  $('profileForm').addEventListener('submit', (e) => {
    if (e.submitter && e.submitter.value !== 'save') return;
    const before = state.profile.city;
    state.profile = core.normalizeProfile({
      city: $('citySelect').value, size: $('sizeSelect').value, care: $('careSelect').value, routine: $('routineSelect').value,
      travel: $('travelSelect').value, purifier: $('purifierSelect').value, cooking: $('cookingSelect').value, budget: $('budgetSelect').value,
    });
    saveProfile(); state.plan = null; $('answer').hidden = true;
    if (before !== state.profile.city) refreshAir(); else { state.air = state.air && state.air.status !== 'demo' ? state.air : core.demoAir(state.profile.city); renderAll(); }
    announce('Your plan has been updated.');
  });
  $('clearData').addEventListener('click', () => {
    try { localStorage.removeItem('clearskies-profile'); localStorage.removeItem('clearskies-done'); } catch { /* ignore */ }
    state.profile = { ...core.DEFAULT_PROFILE }; state.done = new Set(); state.plan = null; $('answer').hidden = true;
    dlg.close(); refreshAir(); announce('Saved data cleared from this browser.');
  });
  $('aboutButton').addEventListener('click', () => $('aboutDialog').showModal());

  /* ---------- AI plan & questions ---------- */
  $('aiPlanButton').addEventListener('click', async () => {
    if (state.busy) return;
    state.busy = true; const btn = $('aiPlanButton'); btn.disabled = true; btn.textContent = 'Preparing your plan…';
    $('planStatus').textContent = 'Preparing a personalized plan…';
    const res = await askAssistant('plan');
    state.plan = res; if (res.air && res.air.status !== 'demo' && state.caps.aqiMode === 'live') state.air = res.air;
    state.busy = false; btn.disabled = false; btn.textContent = '✳ Personalize with AI';
    renderAll();
    $('planStatus').textContent = res.source === 'ai' ? 'Plan updated with AI-generated recommendations.' : `Showing built-in guidance because ${FALLBACK_TEXT[res.fallbackReason] || 'AI was not used'}.`;
  });

  function clearQuestionError() {
    $('questionError').textContent = '';
    $('questionError').hidden = true;
    $('question').removeAttribute('aria-invalid');
  }

  function showQuestionError(message) {
    const input = $('question');
    const error = $('questionError');
    error.hidden = false;
    error.textContent = message;
    input.setAttribute('aria-invalid', 'true');
    input.focus();
  }

  $('question').addEventListener('input', clearQuestionError);

  $('askForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('question'); const q = core.sanitizeText(input.value);
    if (!q) return showQuestionError('Enter a question before asking.');
    if (q.length > core.LIMITS.question) return showQuestionError(`Keep your question under ${core.LIMITS.question} characters.`);
    if (state.busy) return;
    clearQuestionError();
    state.busy = true; const btn = $('askButton'); btn.disabled = true;
    const box = $('answer'); box.hidden = false; box.setAttribute('aria-busy', 'true'); box.textContent = state.caps.ai ? 'Thinking…' : '';
    let res;
    if (state.caps.ai) res = await askAssistant('ask', q);
    else { const result = core.localAnswer(q, ctx()); res = { source: 'local', fallbackReason: 'not_configured', result, urgent: Boolean(result.urgent) }; }
    showAnswer(res);
    state.busy = false; btn.disabled = false;
  });
  document.querySelectorAll('[data-prompt]').forEach((b) => b.addEventListener('click', () => {
    const input = $('question');
    input.value = b.dataset.prompt;
    clearQuestionError();
    input.focus();
  }));

  $('shareTip').addEventListener('click', async () => {
    const text = 'Winter smog tip: check local air readings before outdoor activity, ventilate cooking smoke outside, and consider sharing school rides to reduce solo trips. Small neighborhood choices add up.';
    const btn = $('shareTip');
    try { await navigator.clipboard.writeText(text); btn.textContent = 'Copied — share with a neighbor ✓'; announce('Community tip copied.'); }
    catch { const box = $('answer'); box.hidden = false; box.textContent = text; }
  });

  /* ---------- Nav highlighting ---------- */
  const links = [...document.querySelectorAll('.topbar nav a')];
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      for (const en of entries) if (en.isIntersecting) links.forEach((a) => { if (a.getAttribute('href') === `#${en.target.id}`) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); });
    }, { rootMargin: '-30% 0px -60% 0px' });
    ['today', 'plan', 'ask', 'impact'].forEach((id) => io.observe($(id)));
  }

  /* ---------- Init ---------- */
  loadSaved();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) renderAll(); });
  state.air = core.demoAir(state.profile.city);
  renderAll();
  detectCapabilities().then(() => {
    renderAll();
    if (state.caps.aqiMode === 'live') { refreshAir(); setInterval(refreshAir, 15 * 60 * 1000); }
  });
})();
