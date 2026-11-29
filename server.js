'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const core = require('./public/core.js');
const { loadConfig, loadDotEnv, rootDir } = require('./src/config.js');
const { createAirService } = require('./src/air.js');
const { runAssistant } = require('./src/assistant.js');
const { createRateLimiter } = require('./src/ratelimit.js');

const PUBLIC_DIR = path.join(rootDir, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8' };
const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'geolocation=(), camera=(), microphone=()',
};

function createApp(config, deps = {}) {
  const air = createAirService(config, deps);
  const limiter = createRateLimiter(config.rateLimitPerMinute, 60000, deps.now);
  const log = deps.log || ((line) => console.log(line));

  const send = (res, status, body, headers = {}) => {
    const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
    res.writeHead(status, { ...SECURITY_HEADERS, ...(isJson ? { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } : {}), ...headers });
    res.end(isJson ? JSON.stringify(body) : body);
  };
  const fail = (res, status, code, message, extra = {}, headers = {}) => send(res, status, { error: { code, message, ...extra } }, headers);

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const declared = Number(req.headers['content-length']);
      if (declared > config.maxBodyBytes) return reject(Object.assign(new Error('too_large'), { status: 413 }));
      const chunks = []; let size = 0; let tooLarge = false;
      req.on('data', (c) => {
        if (tooLarge) return;
        size += c.length;
        if (size > config.maxBodyBytes) {
          tooLarge = true;
          return reject(Object.assign(new Error('too_large'), { status: 413 }));
        }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  const clientKey = (req) => (config.trustProxy && req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',')[0].trim() : req.socket.remoteAddress) || 'unknown';

  async function api(req, res, url) {
    if (url.pathname === '/api/config' && req.method === 'GET') {
      return send(res, 200, {
        ai: { configured: Boolean(config.provider), provider: config.provider, model: config.provider ? config.model : null },
        aqi: { mode: config.enableLiveAqi ? 'live' : 'demo' },
        limits: { maxQuestionChars: core.LIMITS.question },
      });
    }
    if (url.pathname === '/api/aqi' && req.method === 'GET') {
      const city = url.searchParams.get('city') || '';
      if (!Object.prototype.hasOwnProperty.call(core.CITIES, city)) return fail(res, 400, 'invalid_city', 'city must be one of the supported cities.');
      return send(res, 200, await air.getAir(city));
    }
    if (url.pathname === '/api/assistant') {
      if (req.method !== 'POST') return fail(res, 405, 'method_not_allowed', 'Use POST.', {}, { Allow: 'POST' });
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/json.');
      const rl = limiter(clientKey(req));
      if (!rl.ok) return fail(res, 429, 'rate_limited', 'Too many requests. Please wait a moment.', { retryAfterSeconds: rl.retryAfter }, { 'Retry-After': String(rl.retryAfter) });
      let text;
      try { text = await readBody(req); } catch (e) { return fail(res, e.status || 400, e.status === 413 ? 'payload_too_large' : 'bad_request', e.status === 413 ? 'Request body is too large.' : 'Could not read request.'); }
      let body;
      try { body = JSON.parse(text); } catch { return fail(res, 400, 'invalid_json', 'Request body is not valid JSON.'); }
      const v = core.validateRequest(body);
      if (!v.ok) return fail(res, 400, 'invalid_request', 'Request failed validation.', { details: v.errors });
      const airNow = await air.getAir(v.value.profile.city);
      const out = await runAssistant(config, v.value, airNow, { ...deps, onError: (e) => log(`assistant fallback: ${e.kind || e.name}`) });
      return send(res, 200, out);
    }
    return fail(res, 404, 'not_found', 'Unknown API route.');
  }

  function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'method_not_allowed', 'Use GET.', {}, { Allow: 'GET, HEAD' });
    let rel;
    try { rel = decodeURIComponent(url.pathname); } catch { return fail(res, 400, 'bad_request', 'Bad path.'); }
    if (rel === '/') rel = '/index.html';
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (rel.includes('\0') || !file.startsWith(PUBLIC_DIR + path.sep) || path.basename(file).startsWith('.')) return fail(res, 404, 'not_found', 'Not found.');
    fs.readFile(file, (err, data) => {
      const type = TYPES[path.extname(file)];
      if (err || !type) return fail(res, 404, 'not_found', 'Not found.');
      send(res, 200, req.method === 'HEAD' ? '' : data, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    });
  }

  return http.createServer(async (req, res) => {
    const started = Date.now();
    const url = new URL(req.url, 'http://localhost');
    res.on('finish', () => log(`${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - started}ms`)); // no query, body or IP logged
    try {
      if (url.pathname.startsWith('/api/')) await api(req, res, url);
      else serveStatic(req, res, url);
    } catch (e) {
      log(`error: ${e && e.name}`);
      if (!res.headersSent) fail(res, 500, 'server_error', 'Something went wrong.');
    }
  });
}

if (require.main === module) {
  loadDotEnv(path.join(rootDir, '.env'));
  const config = loadConfig();
  createApp(config).listen(config.port, config.host, () => {
    console.log(`ClearSkies running at http://${config.host}:${config.port}`);
    console.log(`AI assistant: ${config.provider ? `enabled (${config.provider}: ${config.model})` : 'not configured — built-in guidance only'}`);
    console.log(`Air quality:  ${config.enableLiveAqi ? 'live (Open-Meteo, modelled)' : 'illustrative demo scenarios'}`);
  });
}

module.exports = { createApp };
