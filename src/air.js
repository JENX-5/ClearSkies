'use strict';
/*
 * Optional live air quality via the Open-Meteo Air Quality API
 * (https://open-meteo.com/en/docs/air-quality-api). Values are CAMS model data on a coarse grid
 * (~11 km Europe / ~45 km global), NOT a local sensor reading. Free for non-commercial use;
 * attribution to CAMS ENSEMBLE data and Open-Meteo is required (shown in the UI).
 * Disabled unless ENABLE_LIVE_AQI=true. Never fabricates a value: failures yield "unavailable".
 */
const core = require('../public/core.js');

const ENDPOINT = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const SOURCE = {
  name: 'Open-Meteo Air Quality API · CAMS model data',
  url: 'https://open-meteo.com/en/docs/air-quality-api',
  attribution:
    'Contains modified Copernicus Atmosphere Monitoring Service (CAMS) data, via Open-Meteo.',
};

function createAirService(config, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const now = deps.now || (() => Date.now());
  const cache = new Map(); // city -> { fetchedAt, reading:{aqi, time} }
  const inflight = new Map(); // city -> one shared provider request

  async function fetchReading(city) {
    const c = core.CITIES[city];
    const url = `${ENDPOINT}?latitude=${c.lat}&longitude=${c.lon}&current=us_aqi&timeformat=unixtime`;
    const res = await fetchImpl(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) throw new Error(`aqi_http_${res.status}`);
    const data = await res.json();
    const cur = data && data.current;
    const aqi = cur && Number(cur.us_aqi);
    let t = cur && cur.time;
    t = typeof t === 'number' ? t * 1000 : Date.parse(`${t}Z`);
    if (
      !cur ||
      cur.us_aqi === null ||
      !Number.isFinite(aqi) ||
      aqi < 0 ||
      aqi > 1500 ||
      !Number.isFinite(t)
    )
      throw new Error('aqi_malformed');
    return { aqi: Math.round(aqi), time: t };
  }

  function classify(reading) {
    const ageMinutes = Math.max(0, Math.round((now() - reading.time) / 60000));
    const band = core.aqiBand(reading.aqi);
    const fresh = ageMinutes <= config.aqiMaxAgeMinutes;
    return {
      status: fresh ? 'live' : 'stale',
      aqi: reading.aqi,
      band: band.label,
      bandIndex: band.index,
      updatedAt: new Date(reading.time).toISOString(),
      ageMinutes,
      source: SOURCE,
      note: fresh
        ? core.bandNote(band.index)
        : `The latest available value is ${Math.round(ageMinutes / 60)} hours old and is not being used. Check a trusted local source.`,
    };
  }

  const unavailable = (why) => ({
    status: 'unavailable',
    aqi: null,
    band: null,
    bandIndex: null,
    updatedAt: null,
    source: SOURCE,
    note: `${why} Check a trusted local air-quality source.`,
  });

  async function getAir(city) {
    if (!config.enableLiveAqi) return core.demoAir(city);
    const hit = cache.get(city);
    if (hit && now() - hit.fetchedAt < config.aqiCacheMinutes * 60000) return classify(hit.reading);
    let request = inflight.get(city);
    if (!request) {
      request = fetchReading(city)
        .then((reading) => {
          cache.set(city, { fetchedAt: now(), reading });
          return reading;
        })
        .finally(() => inflight.delete(city));
      inflight.set(city, request);
    }
    try {
      const reading = await request;
      return classify(reading);
    } catch {
      if (hit) return classify(hit.reading); // old reading is re-classified and will be marked stale by age
      return unavailable('The live air-quality service could not be reached.');
    }
  }

  return { getAir };
}

module.exports = { createAirService, SOURCE };
