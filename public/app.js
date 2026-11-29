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
    air: null, // current air object (demo | live | stale | unavailable | loading)
    plan: null, // validated AI/server plan payload, or null to show built-in ranking
    busy: false,
    profileVersion: 0,
  };
  let latestAirRequest = 0;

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
  const announce = (msg) => {
    const s = $('liveStatus');
    s.textContent = '';
    setTimeout(() => {
      s.textContent = msg;
    }, 50);
  };
  const ctx = () => ({ ...state.profile, air: state.air });

  function loadSaved() {
    try {
      const saved = JSON.parse(localStorage.getItem('clearskies-profile') || 'null');
      if (saved) state.profile = core.normalizeProfile(saved);
      const done = JSON.parse(localStorage.getItem('clearskies-done') || 'null');
      state.done = new Set(core.restoreDailyDone(done, state.doneDay));
    } catch {
      /* storage unavailable or corrupted: use defaults */
    }
  }
  const saveProfile = () => {
    try {
      localStorage.setItem('clearskies-profile', JSON.stringify(state.profile));
    } catch {
      /* ignore */
    }
  };
  const saveDone = () => {
    try {
      localStorage.setItem(
        'clearskies-done',
        JSON.stringify({ day: state.doneDay, actions: [...state.done] }),
      );
    } catch {
      /* ignore */
    }
  };
  function syncDoneDay() {
    const today = core.localDayKey();
    if (state.doneDay !== today) {
      state.doneDay = today;
      state.done.clear();
      saveDone();
    }
  }

  /* ---------- Server calls (optional) ---------- */
  async function api(path, options) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 35000);
    try {
      const res = await fetch(path, { ...options, signal: ctl.signal });
      const data = await res.json().catch(() => null);
      return { ok: res.ok, status: res.status, data };
    } finally {
      clearTimeout(timer);
    }
  }

  async function detectCapabilities() {
    if (location.protocol === 'file:') {
      state.caps.checked = true;
      return;
    }
    try {
      const { ok, data } = await api('/api/config');
      if (ok && data && data.ai && data.aqi) {
        state.caps = {
          checked: true,
          server: true,
          ai: Boolean(data.ai.configured),
          model: typeof data.ai.model === 'string' ? data.ai.model.slice(0, 60) : null,
          aqiMode: data.aqi.mode === 'live' ? 'live' : 'demo',
        };
      }
    } catch {
      /* static hosting or offline: built-in mode */
    }
    state.caps.checked = true;
  }

  function safeAir(a) {
    const unexpected = () => ({
      status: 'unavailable',
      aqi: null,
      note: 'The air-quality service returned an unexpected reply.',
    });
    if (!a || !['live', 'stale', 'unavailable', 'demo'].includes(a.status)) return unexpected();
    const hasReading = a.status === 'live' || a.status === 'stale' || a.status === 'demo';
    const aqi =
      hasReading &&
      typeof a.aqi === 'number' &&
      Number.isFinite(a.aqi) &&
      a.aqi >= 0 &&
      a.aqi <= 1500
        ? a.aqi
        : null;
    const updatedAt =
      typeof a.updatedAt === 'string' && !Number.isNaN(Date.parse(a.updatedAt))
        ? a.updatedAt
        : null;
    if (hasReading && (aqi === null || (a.status !== 'demo' && !updatedAt))) return unexpected();
    const band = core.aqiBand(aqi);
    const src =
      a.source && typeof a.source.name === 'string'
        ? a.source
        : {
            name: 'Open-Meteo Air Quality API · CAMS model data',
            url: 'https://open-meteo.com/en/docs/air-quality-api',
          };
    return {
      status: a.status,
      aqi,
      band: band ? band.label : null,
      bandIndex: band ? band.index : null,
      updatedAt,
      ageMinutes: Number.isFinite(a.ageMinutes) ? a.ageMinutes : null,
      source: {
        name: String(src.name).slice(0, 120),
        url: src.url === 'https://open-meteo.com/en/docs/air-quality-api' ? src.url : null,
      },
      attribution:
        typeof a.source?.attribution === 'string' ? a.source.attribution.slice(0, 200) : '',
      note: typeof a.note === 'string' ? a.note.slice(0, 300) : '',
    };
  }

  async function refreshAir() {
    const requestId = ++latestAirRequest;
    const city = state.profile.city;
    if (state.caps.aqiMode !== 'live') {
      state.air = core.demoAir(city);
      renderAll();
      return;
    }
    state.air = { status: 'loading', aqi: null };
    renderAll();
    let nextAir;
    try {
      const { ok, data } = await api(`/api/aqi?city=${encodeURIComponent(city)}`);
      nextAir = ok
        ? safeAir(data)
        : {
            status: 'unavailable',
            aqi: null,
            note: 'The air-quality service could not be reached. Check a trusted local source.',
          };
    } catch {
      nextAir = {
        status: 'unavailable',
        aqi: null,
        note: 'The air-quality service could not be reached. Check a trusted local source.',
      };
    }
    if (requestId !== latestAirRequest || city !== state.profile.city) return;
    state.air = nextAir;
    renderAll();
    announce(
      state.air.status === 'live' ? 'Air reading updated.' : 'No current air reading is available.',
    );
  }

  // Calls the server assistant, validates the reply, and falls back to built-in guidance on any problem.
  async function askAssistant(mode, question) {
    const body = { mode, profile: { ...state.profile }, ...(mode === 'ask' ? { question } : {}) };
    let payload = null;
    let failure = 'offline';
    try {
      const res = await api('/api/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.ok && res.data && (res.data.source === 'ai' || res.data.source === 'local'))
        payload = res.data;
      else if (res.status === 429) failure = 'unavailable';
      else if (res.status === 400) failure = 'invalid_response';
    } catch {
      /* network error or timeout */
    }
    if (payload) {
      const air = payload.air ? safeAir(payload.air) : null;
      const checked = core.validateAssistantResult(payload.result, {
        mode,
        strictText: payload.source === 'ai',
        allowedAqi: air?.status === 'live' ? [air.aqi] : [],
      });
      if (checked.ok) {
        return {
          source: payload.source,
          model: typeof payload.model === 'string' ? payload.model.slice(0, 60) : null,
          fallbackReason: payload.fallbackReason || null,
          result: checked.value,
          urgent: payload.fallbackReason === 'urgent_safety',
          air,
        };
      }
      failure = 'invalid_response';
    }
    const result = mode === 'plan' ? core.localPlan(ctx()) : core.localAnswer(question, ctx());
    return {
      source: 'local',
      model: null,
      fallbackReason: failure,
      result,
      urgent: Boolean(result.urgent),
    };
  }

  const { renderAll, showAnswer } = window.ClearSkiesRenderer(core, state, {
    $,
    h,
    ctx,
    saveDone,
    syncDoneDay,
    fallbackText: FALLBACK_TEXT,
  });

  /* ---------- Profile dialog ---------- */
  function fillSelect(id, options, selected) {
    const sel = $(id);
    sel.replaceChildren(
      ...options.map(([v, t]) => h('option', { value: v, text: t, selected: v === selected })),
    );
    sel.value = selected;
  }
  const dlg = $('profileDialog');
  function openProfile() {
    const p = state.profile;
    const L2 = L;
    fillSelect(
      'citySelect',
      Object.keys(core.CITIES).map((c) => [c, c]),
      p.city,
    );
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
      city: $('citySelect').value,
      size: $('sizeSelect').value,
      care: $('careSelect').value,
      routine: $('routineSelect').value,
      travel: $('travelSelect').value,
      purifier: $('purifierSelect').value,
      cooking: $('cookingSelect').value,
      budget: $('budgetSelect').value,
    });
    state.profileVersion += 1;
    saveProfile();
    state.plan = null;
    $('answer').hidden = true;
    if (before !== state.profile.city) refreshAir();
    else {
      state.air =
        state.air && state.air.status !== 'demo' ? state.air : core.demoAir(state.profile.city);
      renderAll();
    }
    announce('Your plan has been updated.');
  });
  $('clearData').addEventListener('click', () => {
    try {
      localStorage.removeItem('clearskies-profile');
      localStorage.removeItem('clearskies-done');
    } catch {
      /* ignore */
    }
    state.profile = { ...core.DEFAULT_PROFILE };
    state.profileVersion += 1;
    state.done = new Set();
    state.plan = null;
    $('answer').hidden = true;
    dlg.close();
    refreshAir();
    announce('Saved data cleared from this browser.');
  });
  $('aboutButton').addEventListener('click', () => $('aboutDialog').showModal());

  /* ---------- AI plan & questions ---------- */
  $('aiPlanButton').addEventListener('click', async () => {
    if (state.busy) return;
    const profileVersion = state.profileVersion;
    state.busy = true;
    const btn = $('aiPlanButton');
    btn.disabled = true;
    btn.textContent = 'Preparing your plan…';
    $('planStatus').textContent = 'Preparing a personalized plan…';
    const res = await askAssistant('plan');
    state.busy = false;
    btn.disabled = false;
    btn.textContent = '✳ Personalize with AI';
    if (profileVersion !== state.profileVersion) {
      $('planStatus').textContent =
        'Your household details changed. Request a new AI plan for this profile.';
      return;
    }
    state.plan = res;
    if (res.air && res.air.status !== 'demo' && state.caps.aqiMode === 'live') state.air = res.air;
    renderAll();
    $('planStatus').textContent =
      res.source === 'ai'
        ? 'Plan updated with AI-generated recommendations.'
        : `Showing built-in guidance because ${FALLBACK_TEXT[res.fallbackReason] || 'AI was not used'}.`;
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
    const input = $('question');
    const q = core.sanitizeText(input.value);
    if (!q) return showQuestionError('Enter a question before asking.');
    if (q.length > core.LIMITS.question)
      return showQuestionError(`Keep your question under ${core.LIMITS.question} characters.`);
    if (state.busy) return;
    const profileVersion = state.profileVersion;
    clearQuestionError();
    state.busy = true;
    const btn = $('askButton');
    btn.disabled = true;
    const box = $('answer');
    box.hidden = false;
    box.setAttribute('aria-busy', 'true');
    box.textContent = state.caps.ai ? 'Thinking…' : '';
    let res;
    if (state.caps.ai) res = await askAssistant('ask', q);
    else {
      const result = core.localAnswer(q, ctx());
      res = {
        source: 'local',
        fallbackReason: 'not_configured',
        result,
        urgent: Boolean(result.urgent),
      };
    }
    state.busy = false;
    btn.disabled = false;
    if (profileVersion !== state.profileVersion) {
      box.removeAttribute('aria-busy');
      box.hidden = true;
      announce('Your household details changed. Ask again for an updated answer.');
      return;
    }
    showAnswer(res);
  });
  document.querySelectorAll('[data-prompt]').forEach((b) =>
    b.addEventListener('click', () => {
      const input = $('question');
      input.value = b.dataset.prompt;
      clearQuestionError();
      input.focus();
    }),
  );

  $('shareTip').addEventListener('click', async () => {
    const text =
      'Winter smog tip: check local air readings before outdoor activity, ventilate cooking smoke outside, and consider sharing school rides to reduce solo trips. Small neighborhood choices add up.';
    const btn = $('shareTip');
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = 'Copied — share with a neighbor ✓';
      announce('Community tip copied.');
    } catch {
      const box = $('answer');
      box.hidden = false;
      box.textContent = text;
    }
  });

  /* ---------- Nav highlighting ---------- */
  const links = [...document.querySelectorAll('.topbar nav a')];
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(
      (entries) => {
        for (const en of entries)
          if (en.isIntersecting)
            links.forEach((a) => {
              if (a.getAttribute('href') === `#${en.target.id}`)
                a.setAttribute('aria-current', 'true');
              else a.removeAttribute('aria-current');
            });
      },
      { rootMargin: '-30% 0px -60% 0px' },
    );
    ['today', 'plan', 'ask', 'impact'].forEach((id) => io.observe($(id)));
  }

  /* ---------- Init ---------- */
  loadSaved();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) renderAll();
  });
  state.air = core.demoAir(state.profile.city);
  renderAll();
  detectCapabilities().then(() => {
    renderAll();
    if (state.caps.aqiMode === 'live') {
      refreshAir();
      setInterval(refreshAir, 15 * 60 * 1000);
    }
  });
})();
