'use strict';
const { createApp } = require('../server.js');
const { loadConfig } = require('./config.js');

// Vercel owns the HTTP listener. Reuse the same application router for each
// invocation so local and deployed behavior stay aligned.
const app = createApp(loadConfig());

module.exports = function vercelRoute(pathname) {
  return function handler(req, res) {
    const query = new URL(req.url, 'http://localhost').search;
    req.url = pathname + query;
    return new Promise((resolve) => {
      res.once('finish', resolve);
      res.once('close', resolve);
      app.emit('request', req, res);
    });
  };
};
