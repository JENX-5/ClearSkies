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
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};
const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'geolocation=(), camera=(), microphone=()',
};

function createApp(config, deps = {}) {
  const air = createAirService(config, deps);
  const limiter = createRateLimiter(config.rateLimitPerMinute, 60000, deps.now);
  const log = deps.log || ((line) => console.log(line));

  function send(res, status, body, headers = {}) {
    const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
    res.writeHead(status, {
      ...SECURITY_HEADERS,
      ...(isJson
        ? { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
        : {}),
      ...headers,
    });
    res.end(isJson ? JSON.stringify(body) : body);
  }

  function fail(res, status, code, message, extra = {}, headers = {}) {
    send(res, status, { error: { code, message, ...extra } }, headers);
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const declared = Number(req.headers['content-length']);
      if (declared > config.maxBodyBytes) {
        reject(Object.assign(new Error('too_large'), { status: 413 }));
        return;
      }

      const chunks = [];
      let size = 0;
      let tooLarge = false;
      req.on('data', (chunk) => {
        if (tooLarge) return;
        size += chunk.length;
        if (size > config.maxBodyBytes) {
          tooLarge = true;
          reject(Object.assign(new Error('too_large'), { status: 413 }));
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  function clientKey(req) {
    if (config.trustProxy && req.headers['x-forwarded-for']) {
      const forwardedAddress = String(req.headers['x-forwarded-for']).split(',')[0].trim();
      if (forwardedAddress) return forwardedAddress;
    }
    return req.socket.remoteAddress || 'unknown';
  }

  async function handleAssistant(req, res) {
    if (req.method !== 'POST') {
      return fail(res, 405, 'method_not_allowed', 'Use POST.', {}, { Allow: 'POST' });
    }
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
      return fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/json.');
    }

    const limit = limiter(clientKey(req));
    if (!limit.ok) {
      return fail(
        res,
        429,
        'rate_limited',
        'Too many requests. Please wait a moment.',
        { retryAfterSeconds: limit.retryAfter },
        { 'Retry-After': String(limit.retryAfter) },
      );
    }

    let text;
    try {
      text = await readBody(req);
    } catch (error) {
      const tooLarge = error.status === 413;
      return fail(
        res,
        error.status || 400,
        tooLarge ? 'payload_too_large' : 'bad_request',
        tooLarge ? 'Request body is too large.' : 'Could not read request.',
      );
    }

    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return fail(res, 400, 'invalid_json', 'Request body is not valid JSON.');
    }

    const validated = core.validateRequest(body);
    if (!validated.ok) {
      return fail(res, 400, 'invalid_request', 'Request failed validation.', {
        details: validated.errors,
      });
    }

    const airNow = await air.getAir(validated.value.profile.city);
    const answer = await runAssistant(config, validated.value, airNow, {
      ...deps,
      onError: (error) => log(`assistant fallback: ${error.kind || error.name}`),
    });
    return send(res, 200, answer);
  }

  async function api(req, res, url) {
    if (url.pathname === '/api/config' && req.method === 'GET') {
      return send(res, 200, {
        ai: {
          configured: Boolean(config.provider),
          provider: config.provider,
          model: config.provider ? config.model : null,
        },
        aqi: { mode: config.enableLiveAqi ? 'live' : 'demo' },
        limits: { maxQuestionChars: core.LIMITS.question },
      });
    }

    if (url.pathname === '/api/aqi' && req.method === 'GET') {
      const city = url.searchParams.get('city') || '';
      if (!Object.prototype.hasOwnProperty.call(core.CITIES, city)) {
        return fail(res, 400, 'invalid_city', 'city must be one of the supported cities.');
      }
      return send(res, 200, await air.getAir(city));
    }

    if (url.pathname === '/api/assistant') return handleAssistant(req, res);
    return fail(res, 404, 'not_found', 'Unknown API route.');
  }

  function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return fail(res, 405, 'method_not_allowed', 'Use GET.', {}, { Allow: 'GET, HEAD' });
    }

    let relativePath;
    try {
      relativePath = decodeURIComponent(url.pathname);
    } catch {
      return fail(res, 400, 'bad_request', 'Bad path.');
    }
    if (relativePath === '/') relativePath = '/index.html';

    const filePath = path.normalize(path.join(PUBLIC_DIR, relativePath));
    if (
      relativePath.includes('\0') ||
      !filePath.startsWith(PUBLIC_DIR + path.sep) ||
      path.basename(filePath).startsWith('.')
    ) {
      return fail(res, 404, 'not_found', 'Not found.');
    }

    fs.readFile(filePath, (error, data) => {
      const contentType = TYPES[path.extname(filePath)];
      if (error || !contentType) return fail(res, 404, 'not_found', 'Not found.');
      send(res, 200, req.method === 'HEAD' ? '' : data, {
        'Content-Type': contentType,
        'Cache-Control': 'no-cache',
      });
    });
  }

  return http.createServer(async (req, res) => {
    const started = Date.now();
    const url = new URL(req.url, 'http://localhost');
    // Log route and timing, without query strings, bodies, or client addresses.
    res.on('finish', () =>
      log(`${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - started}ms`),
    );
    try {
      if (url.pathname.startsWith('/api/')) {
        await api(req, res, url);
      } else {
        serveStatic(req, res, url);
      }
    } catch (error) {
      log(`error: ${error && error.name}`);
      if (!res.headersSent) {
        fail(res, 500, 'server_error', 'Something went wrong.');
      }
    }
  });
}

if (require.main === module) {
  loadDotEnv(path.join(rootDir, '.env'));
  const config = loadConfig();
  createApp(config).listen(config.port, config.host, () => {
    console.log(`ClearSkies running at http://${config.host}:${config.port}`);
    const aiStatus = config.provider
      ? `enabled (${config.provider}: ${config.model})`
      : 'not configured — built-in guidance only';
    console.log(`AI assistant: ${aiStatus}`);
    console.log(
      `Air quality:  ${config.enableLiveAqi ? 'live (Open-Meteo, modelled)' : 'illustrative demo scenarios'}`,
    );
  });
}

module.exports = { createApp };
