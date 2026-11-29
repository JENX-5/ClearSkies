'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

async function withFunction(handler, run) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try { await run(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise((resolve) => server.close(resolve)); }
}

test('Vercel config serves the static frontend from public', () => {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
  assert.equal(config.outputDirectory, 'public');
  assert.ok(fs.existsSync(path.join(__dirname, '..', config.outputDirectory, 'index.html')));
});

test('Vercel function entry points route config and assistant requests', async () => {
  await withFunction(require('../api/config.js'), async (base) => {
    const response = await fetch(`${base}/anything`);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).aqi.mode, 'demo');
  });
  await withFunction(require('../api/assistant.js'), async (base) => {
    const response = await fetch(`${base}/anything`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'invalid_request');
  });
});
