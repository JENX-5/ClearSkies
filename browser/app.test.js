'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { before, after } = require('node:test');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const core = require('../public/core.js');
const { createApp } = require('../server.js');
const { loadConfig } = require('../src/config.js');

let server;
let browser;
let baseUrl;

before(async () => {
  server = createApp(loadConfig({ PORT: '0' }), { log: () => {} });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (error) {
    if (process.env.CI) throw error;
    browser = await chromium.launch({ headless: true, channel: 'chrome' });
  }
});

after(async () => {
  await browser?.close();
  if (server) await new Promise((resolve) => server.close(resolve));
});

async function openPage(options = {}, initScript) {
  const page = await browser.newPage(options);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  if (initScript) await page.addInitScript({ path: initScript });
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.locator('#recommendations > li').first().waitFor();
  return { page, errors };
}

async function axeViolations(page) {
  return page.evaluate(async () => {
    const report = await window.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
    });
    return report.violations.map((item) => ({
      id: item.id,
      impact: item.impact,
      targets: item.nodes.map((node) => node.target),
    }));
  });
}

function pendingRequest() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function mockConfig(page, { ai = false, aqiMode = 'demo' } = {}) {
  await page.route('**/api/config', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ai: { configured: ai, model: ai ? 'test-model' : null },
        aqi: { mode: aqiMode },
      }),
    }),
  );
}

function liveReading(aqi) {
  return {
    status: 'live',
    aqi,
    updatedAt: new Date().toISOString(),
    source: {
      name: 'Open-Meteo Air Quality API',
      url: 'https://open-meteo.com/en/docs/air-quality-api',
    },
    note: 'Modelled outdoor reading.',
  };
}

test('offline guidance renders and keyboard focus survives dynamic updates', async () => {
  const { page, errors } = await openPage();
  try {
    assert.match(await page.locator('#sourceBadge').textContent(), /Built-in guidance/);
    assert.equal(await page.locator('#recommendations > li').count(), 4);
    assert.match(await page.locator('#airSource').textContent(), /Illustrative demo scenario/);

    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.className), 'skip-link');
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'main');

    const profile = page.getByRole('button', { name: 'Edit household profile' });
    await profile.click();
    assert.equal(await page.locator('#profileDialog').evaluate((dialog) => dialog.open), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'profileButton');

    const done = page.locator('.done-button').first();
    await done.focus();
    await page.keyboard.press('Space');
    assert.deepEqual(
      await page.evaluate(() => ({
        focused: document.activeElement.classList.contains('done-button'),
        pressed: document.activeElement.getAttribute('aria-pressed'),
      })),
      { focused: true, pressed: 'true' },
    );
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('the packaged page works directly from a file without a server', async () => {
  const page = await browser.newPage();
  try {
    const fileUrl = pathToFileURL(path.join(__dirname, '..', 'public', 'index.html')).href;
    await page.goto(fileUrl, { waitUntil: 'domcontentloaded' });
    await page.locator('#recommendations > li').first().waitFor();
    assert.match(await page.locator('#sourceBadge').textContent(), /offline mode/);
    assert.equal(await page.locator('#recommendations > li').count(), 4);
    assert.equal(await page.locator('#aiPlanButton').isHidden(), true);
  } finally {
    await page.close();
  }
});

test('question errors are announced and clear when an example prompt is chosen', async () => {
  const { page, errors } = await openPage({}, require.resolve('axe-core/axe.min.js'));
  try {
    await page.locator('#askButton').click();
    assert.equal(
      await page.locator('#questionError').textContent(),
      'Enter a question before asking.',
    );
    assert.equal(await page.locator('#question').getAttribute('aria-invalid'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'question');
    assert.deepEqual(await axeViolations(page), []);

    await page.getByRole('button', { name: 'Outdoor sports today' }).click();
    assert.equal(await page.locator('#questionError').isHidden(), true);
    assert.equal(await page.locator('#question').getAttribute('aria-invalid'), null);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('AI plan and question render validated server responses', async () => {
  const page = await browser.newPage();
  try {
    await page.addInitScript({ path: require.resolve('axe-core/axe.min.js') });
    await mockConfig(page, { ai: true });
    await page.route('**/api/assistant', (route) => {
      const request = route.request().postDataJSON();
      const context = { ...request.profile, air: core.demoAir(request.profile.city) };
      const result =
        request.mode === 'plan'
          ? core.localPlan(context)
          : core.localAnswer(request.question, context);
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ source: 'ai', model: 'test-model', result }),
      });
    });
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Personalize with AI/ }).click();
    await page.waitForFunction(() =>
      document.querySelector('#sourceBadge')?.textContent.includes('AI-generated'),
    );
    assert.match(await page.locator('#sourceBadge').textContent(), /test-model/);

    await page.locator('#question').fill('How can we reduce cooking smoke?');
    await page.locator('#askButton').click();
    await page.locator('#answer .answer-text').waitFor();
    assert.match(await page.locator('#answer .source-badge').textContent(), /AI-generated/);
    assert.match(await page.locator('#answer .answer-text').textContent(), /range hood/i);
    assert.deepEqual(await axeViolations(page), []);
  } finally {
    await page.close();
  }
});

test('unsafe AI text is rejected by the browser before display', async () => {
  const page = await browser.newPage();
  try {
    await mockConfig(page, { ai: true });
    await page.route('**/api/assistant', (route) => {
      const plan = core.localPlan({
        ...core.DEFAULT_PROFILE,
        air: core.demoAir('New Delhi, India'),
      });
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          source: 'ai',
          model: 'test-model',
          result: { ...plan, answer: 'Take 20 mg of medicine before school.' },
        }),
      });
    });
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Personalize with AI/ }).click();
    await page.waitForFunction(() =>
      document.querySelector('#planStatus')?.textContent.includes('did not pass safety checks'),
    );
    assert.match(await page.locator('#sourceBadge').textContent(), /Built-in guidance/);
    assert.doesNotMatch(await page.locator('main').textContent(), /20 mg/);
  } finally {
    await page.close();
  }
});

test('malformed live AQI never appears as a zero reading', async () => {
  const page = await browser.newPage();
  try {
    await mockConfig(page, { aqiMode: 'live' });
    await page.route('**/api/aqi?*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ...liveReading(null), aqi: null }),
      }),
    );
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() =>
      document.querySelector('#airHeading')?.textContent.includes('NOT AVAILABLE'),
    );
    assert.equal(await page.locator('#aqiNumber').textContent(), '—');
    assert.match(await page.locator('#airNote').textContent(), /unexpected reply/i);
  } finally {
    await page.close();
  }
});

test('a late air reply cannot replace the reading for a newly selected city', async () => {
  const page = await browser.newPage();
  const oldRequest = pendingRequest();
  const newRequest = pendingRequest();
  try {
    await mockConfig(page, { aqiMode: 'live' });
    await page.route('**/api/aqi?*', (route) => {
      const city = new URL(route.request().url()).searchParams.get('city');
      (city === 'New Delhi, India' ? oldRequest : newRequest).resolve(route);
    });
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    const oldRoute = await oldRequest.promise;
    await page.getByRole('button', { name: 'Edit household profile' }).click();
    await page.locator('#citySelect').selectOption('London, UK');
    await page.getByRole('button', { name: /Update my plan/ }).click();
    const newRoute = await newRequest.promise;
    assert.equal(await page.locator('#locationLabel').textContent(), 'London, UK');

    await newRoute.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(liveReading(42)),
    });
    await page.waitForFunction(() => document.querySelector('#aqiNumber')?.textContent === '42');
    await oldRoute.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(liveReading(286)),
    });
    await page.waitForTimeout(100);
    assert.equal(await page.locator('#aqiNumber').textContent(), '42');
  } finally {
    await page.close();
  }
});

test('an AI plan for an old profile is discarded after household details change', async () => {
  const page = await browser.newPage();
  const pending = pendingRequest();
  try {
    await mockConfig(page, { ai: true });
    await page.route('**/api/assistant', (route) => pending.resolve(route));
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Personalize with AI/ }).click();
    const route = await pending.promise;

    await page.getByRole('button', { name: 'Edit household profile' }).click();
    await page.locator('#careSelect').selectOption('older');
    await page.getByRole('button', { name: /Update my plan/ }).click();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        source: 'ai',
        model: 'test-model',
        result: core.localPlan({ ...core.DEFAULT_PROFILE, air: core.demoAir('New Delhi, India') }),
      }),
    });
    await page.waitForFunction(() =>
      document.querySelector('#planStatus')?.textContent.includes('details changed'),
    );
    assert.equal(await page.locator('#needsLabel').textContent(), 'Older adult');
    assert.match(await page.locator('#sourceBadge').textContent(), /Built-in guidance/);
  } finally {
    await page.close();
  }
});

test('an AI answer for an old profile is discarded after household details change', async () => {
  const page = await browser.newPage();
  const pending = pendingRequest();
  try {
    await mockConfig(page, { ai: true });
    await page.route('**/api/assistant', (route) => pending.resolve(route));
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.locator('#question').fill('How can we reduce cooking smoke?');
    await page.locator('#askButton').click();
    const route = await pending.promise;

    await page.getByRole('button', { name: 'Edit household profile' }).click();
    await page.locator('#careSelect').selectOption('older');
    await page.getByRole('button', { name: /Update my plan/ }).click();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        source: 'ai',
        model: 'test-model',
        result: core.localAnswer('How can we reduce cooking smoke?', {
          ...core.DEFAULT_PROFILE,
          air: core.demoAir('New Delhi, India'),
        }),
      }),
    });
    await page.waitForFunction(() => !document.querySelector('#askButton').disabled);
    assert.equal(await page.locator('#needsLabel').textContent(), 'Older adult');
    assert.equal(await page.locator('#answer').isHidden(), true);
  } finally {
    await page.close();
  }
});

test('desktop, mobile, and open dialog have no automated WCAG violations', async () => {
  const { page, errors } = await openPage({}, require.resolve('axe-core/axe.min.js'));
  try {
    assert.deepEqual(await axeViolations(page), []);
    await page.setViewportSize({ width: 320, height: 700 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    assert.deepEqual(await axeViolations(page), []);

    await page.getByRole('button', { name: 'Edit household profile' }).click();
    assert.deepEqual(await axeViolations(page), []);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('reduced motion and forced colors preserve usable controls', async () => {
  const { page, errors } = await openPage();
  try {
    await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' });
    assert.equal(
      await page.evaluate(() => window.getComputedStyle(document.documentElement).scrollBehavior),
      'auto',
    );
    await page.locator('.done-button').first().click();
    assert.equal(await page.locator('.done-button').first().getAttribute('aria-pressed'), 'true');
    assert.equal(
      await page
        .locator('.done-button')
        .first()
        .evaluate((button) => window.getComputedStyle(button).borderTopWidth),
      '2px',
    );
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});
