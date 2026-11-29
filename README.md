# ClearSkies

**A calm, accessible, GenAI-assisted household guide for families navigating winter smog and urban air pollution.** It turns a household's situation into a prioritised daily plan, explains why each action is suggested, and answers questions in plain language.

Primary persona: a caregiver coordinating school and work travel for a household that includes a child with asthma. It also adapts to older adults, pregnancy, households with no specific extra-care need, different travel routines (walk/cycle, two-wheeler, transit, car), indoor conditions (air purifier, cooking fuel) and budgets (no spending → could buy a purifier).

## What's new in this version

- **Server-side AI endpoint** (`POST /api/assistant`) for questions and personalised daily plans, using Gemini (preferred) or Anthropic with schema-constrained JSON output. API keys stay on the server.
- **Structured, validated recommendations**: each has an *action*, *reason*, *expected direction of impact*, *safety caveat*, cost and time of day. Replies are validated on the server and re-checked in the browser before display.
- **Built-in guidance remains** (ranked rules + templated answers) and is clearly labelled whenever it is what you are seeing: no model configured, offline, service error, or a reply that failed checks.
- **Choice-specific impact**: the impact section explains the likely effect and reason for the current recommended actions, then shows completed library actions when marked done. It never claims to measure an AQI change.
- **Optional live air quality** from the Open-Meteo Air Quality API, with source, update time, and explicit *out of date* / *unavailable* states. Off by default; otherwise the original **illustrative demo** label is kept.
- Accessibility and mobile improvements (see below), more household inputs, and an automated test suite.

## Quick start

Requires **Node.js 20 or newer**. The app has no runtime dependencies; `npm ci` installs development tools for checks.

```bash
cp .env.example .env        # optional; edit to enable AI and/or live AQI
npm ci                      # install test, browser, lint, and formatting tools
npm start                   # http://127.0.0.1:3000
npm test                    # run the test suite
npm run lint                # check JavaScript correctness and unused code
npm run format:check        # check consistent formatting
```

### Deploy on Vercel

Import the GitHub repository with the repository root as the project root. The checked-in `vercel.json` serves `public/` as the website and exposes the three API routes as Vercel Functions. The local `npm start` command is for development; Vercel does not run a persistent server.

In Vercel Project Settings → Environment Variables, set `GEMINI_API_KEY` for Production (and Preview if you use preview deployments). The local `.env` file is git-ignored and is not uploaded. The app still serves built-in guidance without a key, but the AI button needs the key. After deploying, check `/api/config`: it should report `"configured":true` and `"provider":"gemini"`. Keep the key out of Git and the browser.

With no `.env` the app runs fully in **built-in mode**: illustrative demo AQI, rule-based guidance, nothing sent anywhere. You can also open `public/index.html` directly in a browser for this offline mode (AI and live AQI need the server).

### Enable the AI assistant

1. Create a key in [Google AI Studio](https://aistudio.google.com/apikey) or the [Anthropic Console](https://platform.claude.com/).
2. Put it in `.env` as `GEMINI_API_KEY=...` (preferred) or `ANTHROPIC_API_KEY=...` (the file is git-ignored); host environment variables also work. Gemini is selected when both keys are configured.
3. Restart. The startup log reports the provider and model, and a **Personalize with AI** button appears.

### Enable live air quality (optional)

Set `ENABLE_LIVE_AQI=true`. Read the [Open-Meteo terms](https://open-meteo.com/en/terms) first: the free API is **for non-commercial use only**, and attribution to CAMS and Open-Meteo is required (the UI shows it). Commercial deployments need an Open-Meteo plan.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `GEMINI_API_KEY` | *(empty)* | Enables Gemini AI. Server-side only; never sent to the browser. |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Gemini model ID. Chosen for fast, cost-efficient assistant replies; the server also retries transient 429/503 responses with this model when another Gemini model is selected. |
| `ANTHROPIC_API_KEY` | *(empty)* | Optional alternative provider if Gemini is not configured. |
| `ANTHROPIC_MODEL` | `claude-sonnet-5-5` | Model ID. Must support structured outputs ([models](https://platform.claude.com/docs/en/models/overview)). |
| `ANTHROPIC_VERSION` | `2026-10-21` | `anthropic-version` header, matching the current structured-outputs docs. Update if the docs change. |
| `AI_TIMEOUT_MS` | `20000` | Per-request model timeout. |
| `ENABLE_LIVE_AQI` | `false` | `true` = fetch modelled readings from Open-Meteo. `false` = illustrative demo scenarios. |
| `AQI_MAX_AGE_MINUTES` | `180` | Older readings are labelled out of date and never used for guidance. |
| `AQI_CACHE_MINUTES` | `10` | Server-side cache per city, to respect provider rate limits. |
| `PORT` / `HOST` | `3000` / `127.0.0.1` | Listens on localhost by default. Put HTTPS and a reverse proxy in front before exposing it. |
| `RATE_LIMIT_PER_MINUTE` | `20` | Per-client limit on `/api/assistant` (in-memory, per process). |
| `MAX_BODY_BYTES` | `8192` | Request size cap (413 above this). |
| `TRUST_PROXY` | `false` | Use `X-Forwarded-For` for rate limiting only behind a trusted proxy. |

## How it works

1. **Household context** (city, size, extra-care need, routine, travel mode, purifier, cooking fuel, budget) is chosen from fixed lists and stored in browser local storage.
2. **Ranking** (`public/core.js → rankActions`): a transparent, deterministic scoring function over a library of 14 vetted actions. It filters by budget and applicability (e.g. "run your purifier" only if you own one), boosts by outdoor air band, care need, routine, travel and cooking fuel, and records plain-language notes shown under **Why this?**.
3. **AI path** (`src/assistant.js`): the server takes the top ranked candidates, builds a *minimal* context, and asks the model to choose and tailor 3–5 actions (plan) or answer with 0–3 actions (question). The reply must match a closed JSON schema.
4. **Validation** (`validateAssistantResult`): enums, lengths, counts and field whitelisting, plus heuristic guards that reject diagnosis-style claims, medication or dose advice, invented percentages or concentrations, and any AQI number that is not the real live reading. Anything failing falls back to built-in guidance.
5. **Display**: all model text is rendered with `textContent` (never `innerHTML`). A fixed safety note, not model-written, is always shown.

### Context minimisation

The model receives only: city name, household size, extra-care category, routine, travel mode, purifier yes/no, cooking fuel, budget, the air status (and an AQI number only when it is a fresh live reading), a short list of candidate actions, and, for questions, the question text. The app does not ask for names, street addresses or precise coordinates, and does not send client IP addresses or browser storage to the AI provider. The server sees a network address for HTTP requests, uses it in memory for assistant rate limiting, and does not log it. Free text is limited to the question (500 characters, control characters stripped); the UI asks people not to include personal or medical details.

### Air-quality data

- **Default:** illustrative demo scenarios per city, labelled as such everywhere (card heading, subtitle, source line, About dialog). They are **not** readings and are never presented to the model as measurements.
- **Live (opt-in):** [Open-Meteo Air Quality API](https://open-meteo.com/en/docs/air-quality-api), `current=us_aqi`, using city-centre coordinates. This is **CAMS model output on a wide grid (~11 km Europe / ~45 km global), not a ground sensor**, so it can differ from your street or the nearest monitor. The UI shows the source, the update time and its age.
- **Missing or stale:** if the provider fails or returns malformed data, the card shows "No current reading". If the data is older than `AQI_MAX_AGE_MINUTES`, it is shown as out of date. In both cases the value is **not** used for ranking or sent to the model, and guidance prompts a check of a trusted local source. A demo value is never silently substituted for a failed live fetch.

## Data handling

| Data | Where it goes |
|---|---|
| Household selections, "done" ticks | Saved in browser local storage, with no persistent server copy. Completed actions are never sent to the server, reset on a new local calendar day, and can be cleared with "Clear data saved in this browser". |
| Selected city for optional live AQI | Sent to this app's server when live AQI is enabled; the server uses fixed city coordinates to request modelled air data from Open-Meteo. |
| Selections + question | Sent to the ClearSkies server **only** when you use *Personalize with AI* or ask a question **and** a model is configured. The server forwards the minimal context above to the selected provider. With no model configured, questions are answered in the browser and nothing is sent. |
| Server logs | Method, path, status and duration only. No bodies, questions, query strings or IP addresses. |
| Storage | No persistent server storage. The AQI cache holds city → reading in memory, and the rate limiter holds client network addresses and counts in memory. Neither is written to logs or a database. |
| Secrets | Read from environment variables on the server. Static files are served only from `public/`; dotfiles and source are not reachable. A test asserts no key material appears in browser-delivered files. |

Review your model provider's data-retention terms before deploying for real users.

## Assumptions and limitations

- Guidance is **general** and cautious. It is not diagnosis, treatment, or a personal health prediction, and does not replace a clinician's care plan or local public-health advice. Impact notes are directions ("likely lowers indoor particles"), never numbers or guarantees. Questions mentioning urgent symptoms (for example trouble breathing, chest pain) get fixed safety information and are never sent to a model.
- Heuristic output filters reduce, but cannot eliminate, the chance of unsuitable model text. Treat the AI path as assistive, and review prompts and filters for your jurisdiction before wide release.
- Only five cities are supported (a fixed list, so users cannot request arbitrary coordinates). To add one, add it to `CITIES` in `public/catalog.js`.
- Live AQI is modelled, coarse, and may lag. The US AQI scale is used for both bands and labels, so some demo labels differ from the earlier version (for example 286 is now "Very unhealthy", and Beijing's 158 is "Unhealthy").
- Rate limiting is per process and in memory. There is no authentication, so keep the service on localhost or behind your own access control, and set a spend limit on your model account.
- Provider model IDs should be checked against current provider documentation. If the provider rejects a request, the app falls back to built-in guidance and the server log shows the failure kind (for example `http_400`).
- **Verification status:** tests use stubbed `fetch`; external AI and Open-Meteo endpoints are not called by the automated test suite.

## Accessibility and mobile

- Skip link, landmarks, one `h1`, labelled controls, a polite live region for status changes, native `<dialog>` focus handling, `aria-pressed` toggles, native `<details>` for "Why this?".
- Keyboard focus stays on a completed-action control when cards refresh; dialog focus returns to its opener. Question errors are visible, announced, and linked to the input. Section headings follow a consistent hierarchy.
- Text is 12.5–16px and above (was 9–11px); touch targets are at least 44px; form fields use 16px to avoid iOS zoom; colour pairs were checked against WCAG AA contrast; visible focus rings; reduced-motion and forced-colors support.
- The main navigation, previously hidden on phones, is now a scrollable row. The layout stacks on narrow screens and dialogs scroll.
- Source and status are always text (not colour alone), and the AQI meter has a text alternative.

## Tests

`npm test` (Node's built-in runner) covers:

- `test/ranking.test.js`: AQI bands, determinism, budget and purifier eligibility, travel/cooking/care tailoring, stale or missing readings.
- `test/validation.test.js`: request validation (enums, unknown fields, size), model-context minimisation, response schema and validator (unsafe claims, invented readings, structure), urgent-symptom detection.
- `test/fallback.test.js`: no-key fallback, request shape sent to the model, every failure mode (HTTP errors, timeout, refusal, truncation, bad JSON, unsafe content) falling back with a label, AQI fresh/stale/unavailable/cached and concurrent-fetch deduplication, HTTP errors (400/405/413/415/429), static-file and secret-exposure checks.
- `test/ratelimit.test.js`: per-client limits, retry timing, and reset at the next window.
- `test/config.test.js`: `.env` parsing, host-environment precedence, and a missing file.
- `test/vercel.test.js`: Vercel configuration and all three API function entry points.
- `browser/app.test.js`: real-browser offline and AI flows, browser rejection of unsafe AI text, keyboard focus, mobile width, axe-core WCAG checks, reduced motion, forced colors, malformed live data, and late-response races after a profile change. Run `npx playwright install chromium` once, then `npm run test:browser` (local Chrome can also be used).

GitHub Actions runs unit tests, lint, and formatting checks on Node 20 and 24, plus browser and accessibility checks on Node 24.

## Code map

- `server.js`: HTTP server, routes, security headers, static files
- `src/config.js` environment loading · `src/llm.js` model prompt and API call · `src/assistant.js` orchestration and fallback · `src/air.js` AQI provider · `src/ratelimit.js`
- `public/catalog.js`: city, household, and vetted-action data shared by browser and server
- `public/contract.js`: request validation, model response schema, and output safety checks
- `public/core.js`: air-status helpers, transparent ranking, and built-in guidance
- `public/render.js`: browser presentation; `public/app.js`: browser state, persistence, and API calls
- `public/index.html`, `public/styles.css`: the interface
- `test/`, `browser/`: unit, HTTP, browser, and accessibility tests

## Evaluation evidence

| Focus area | Evidence in this repository |
|---|---|
| Code quality | Separate catalog, validation, guidance, rendering, and request modules; pinned ESLint and Prettier checks run in CI. |
| Security | Keys stay server-side; request limits, strict model-output checks on server and browser, CSP on local and Vercel responses, and static-file boundaries are covered by tests. |
| Efficiency | No runtime npm dependencies; outdoor readings are cached and concurrent requests for one city share an upstream fetch; model and request timeouts bound external work. |
| Testing | `npm test` and `npm run test:browser` cover API, fallback, full browser flows, unsafe replies, and request races; CI runs on Node 20 and 24. |
| Accessibility | Keyboard and dialog focus, visible errors, mobile width, reduced motion, forced colors, and interactive states are checked in Chromium with axe-core. |
| Problem alignment | Household, city, routine, travel, cooking, and budget tailor low-emission actions and indoor-air advice; every recommendation explains its likely impact. |
