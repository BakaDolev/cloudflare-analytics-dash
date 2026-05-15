import { getAnalytics, getTopPages, getCountries, getDevices, getHosts } from './cloudflare.js';
import {
  isDBReady,
  getStoredAnalytics, getStoredHostAnalytics,
  getStoredHosts, getStoredCountries, getStoredDevices, getStoredPages,
  getStoredDateRange,
} from './db.js';

function log(level, message) {
  console.log(`[${new Date().toISOString()}] [${level}] ${message}`);
}

function parseDateParams(query) {
  const now = new Date();
  const endDate = query.end || now.toISOString().split('T')[0];

  let startDate = query.start;
  if (!startDate) {
    const d = new Date(now);
    d.setDate(d.getDate() - 7);
    startDate = d.toISOString().split('T')[0];
  }

  const host = query.host || null;
  return { startDate, endDate, host };
}

function dateOnly(value) {
  return String(value || '').split('T')[0];
}

function rangeDays(startDate, endDate) {
  return (new Date(dateOnly(endDate)) - new Date(dateOnly(startDate))) / (1000 * 60 * 60 * 24);
}

function shouldPreferLiveData(params) {
  return rangeDays(params.startDate, params.endDate) <= 7;
}

async function fetchWorkerUniques(params, breakdown) {
  const workerUrl = process.env.WORKER_URL;
  const workerSecret = process.env.WORKER_SECRET;

  if (!workerUrl || !workerSecret) {
    return [];
  }

  const query = new URLSearchParams({
    start: params.startDate,
    end: params.endDate,
  });
  if (params.host) query.set('host', params.host);
  if (breakdown) query.set('breakdown', breakdown);

  const r = await fetch(
    `${workerUrl.replace(/\/$/, '')}/cf-uniques?${query}`,
    { headers: { Authorization: `Bearer ${workerSecret}` } }
  );
  if (!r.ok) throw new Error(`Worker responded ${r.status}`);
  return r.json();
}

async function fetchWorkerPageAnalytics(params, breakdown, limit) {
  const workerUrl = process.env.WORKER_URL;
  const workerSecret = process.env.WORKER_SECRET;

  if (!workerUrl || !workerSecret) {
    return [];
  }

  const query = new URLSearchParams({
    start: params.startDate,
    end: params.endDate,
  });
  if (params.host) query.set('host', params.host);
  if (breakdown) query.set('breakdown', breakdown);
  if (limit) query.set('limit', String(limit));

  const r = await fetch(
    `${workerUrl.replace(/\/$/, '')}/cf-page-analytics?${query}`,
    { headers: { Authorization: `Bearer ${workerSecret}` } }
  );
  if (r.status === 404) return [];
  if (!r.ok) throw new Error(`Worker responded ${r.status}`);
  return r.json();
}

export function mountRoutes(app, token, zoneId) {
  app.get('/api/site-uniques', async (req, res) => {
    const params = parseDateParams(req.query);
    log('INFO', `GET /api/site-uniques start=${params.startDate} end=${params.endDate}`);

    try {
      res.json(await fetchWorkerUniques(params));
    } catch (err) {
      log('ERROR', `GET /api/site-uniques failed: ${err.message}`);
      res.json([]);
    }
  });

  app.get('/api/visitor-countries', async (req, res) => {
    const params = parseDateParams(req.query);
    log('INFO', `GET /api/visitor-countries start=${params.startDate} end=${params.endDate} host=${params.host || 'all'}`);

    try {
      res.json(await fetchWorkerUniques(params, 'country'));
    } catch (err) {
      log('ERROR', `GET /api/visitor-countries failed: ${err.message}`);
      res.json([]);
    }
  });

  app.get('/api/visitor-devices', async (req, res) => {
    const params = parseDateParams(req.query);
    log('INFO', `GET /api/visitor-devices start=${params.startDate} end=${params.endDate} host=${params.host || 'all'}`);

    try {
      res.json(await fetchWorkerUniques(params, 'device'));
    } catch (err) {
      log('ERROR', `GET /api/visitor-devices failed: ${err.message}`);
      res.json([]);
    }
  });

  app.get('/api/page-views', async (req, res) => {
    const params = parseDateParams(req.query);
    log('INFO', `GET /api/page-views start=${params.startDate} end=${params.endDate} host=${params.host || 'all'}`);

    try {
      res.json(await fetchWorkerPageAnalytics(params));
    } catch (err) {
      log('ERROR', `GET /api/page-views failed: ${err.message}`);
      res.json([]);
    }
  });

  app.get('/api/page-browsers', async (req, res) => {
    const params = parseDateParams(req.query);
    log('INFO', `GET /api/page-browsers start=${params.startDate} end=${params.endDate} host=${params.host || 'all'}`);

    try {
      res.json(await fetchWorkerPageAnalytics(params, 'browser'));
    } catch (err) {
      log('ERROR', `GET /api/page-browsers failed: ${err.message}`);
      res.json([]);
    }
  });

  app.get('/api/page-os', async (req, res) => {
    const params = parseDateParams(req.query);
    log('INFO', `GET /api/page-os start=${params.startDate} end=${params.endDate} host=${params.host || 'all'}`);

    try {
      res.json(await fetchWorkerPageAnalytics(params, 'os'));
    } catch (err) {
      log('ERROR', `GET /api/page-os failed: ${err.message}`);
      res.json([]);
    }
  });

  app.get('/api/date-range', async (req, res) => {
    if (!isDBReady()) {
      return res.json(null);
    }

    res.json(getStoredDateRange());
  });

  app.get('/api/analytics', async (req, res) => {
    try {
      const params = parseDateParams(req.query);
      log('INFO', `GET /api/analytics start=${params.startDate} end=${params.endDate} host=${params.host || 'all'}`);

      if (isDBReady() && !shouldPreferLiveData(params)) {
        const stored = params.host
          ? getStoredHostAnalytics(params.startDate, params.endDate, params.host)
          : getStoredAnalytics(params.startDate, params.endDate);

        if (stored && stored.length > 0) {
          return res.json({ granularity: 'daily', timeseries: stored, source: 'db' });
        }
      }

      const data = await getAnalytics(token, zoneId, params);
      res.json({ ...data, source: 'api' });
    } catch (err) {
      log('ERROR', `GET /api/analytics failed: ${err.message}`);
      res.status(502).json({ error: 'Failed to fetch analytics', detail: err.message });
    }
  });

  app.get('/api/top-pages', async (req, res) => {
    try {
      const params = parseDateParams(req.query);
      const limit = parseInt(req.query.limit) || 10;
      log('INFO', `GET /api/top-pages start=${params.startDate} end=${params.endDate} host=${params.host || 'all'}`);

      const workerPages = await fetchWorkerPageAnalytics(params, 'path', limit).catch(err => {
        log('ERROR', `GET /api/top-pages worker fallback failed: ${err.message}`);
        return [];
      });
      if (workerPages.length > 0) {
        return res.json(workerPages.map(p => ({
          path: p.path,
          pageViews: p.pageViews,
          visits: p.pageViews,
          requests: p.pageViews,
          uniquePageVisitors: p.uniquePageVisitors,
          source: 'worker',
        })));
      }

      if (isDBReady() && !shouldPreferLiveData(params)) {
        const stored = getStoredPages(params.startDate, params.endDate, params.host, limit);
        if (stored && stored.length > 0) {
          return res.json(stored);
        }
      }

      const data = await getTopPages(token, zoneId, { ...params, limit });
      res.json(data);
    } catch (err) {
      log('ERROR', `GET /api/top-pages failed: ${err.message}`);
      res.status(502).json({ error: 'Failed to fetch top pages', detail: err.message });
    }
  });

  app.get('/api/countries', async (req, res) => {
    try {
      const params = parseDateParams(req.query);
      log('INFO', `GET /api/countries start=${params.startDate} end=${params.endDate} host=${params.host || 'all'}`);

      if (isDBReady() && !shouldPreferLiveData(params)) {
        const stored = getStoredCountries(params.startDate, params.endDate, params.host);
        if (stored && stored.length > 0) {
          return res.json(stored);
        }
      }

      const data = await getCountries(token, zoneId, params);
      res.json(data);
    } catch (err) {
      log('ERROR', `GET /api/countries failed: ${err.message}`);
      res.status(502).json({ error: 'Failed to fetch country data', detail: err.message });
    }
  });

  app.get('/api/devices', async (req, res) => {
    try {
      const params = parseDateParams(req.query);
      log('INFO', `GET /api/devices start=${params.startDate} end=${params.endDate} host=${params.host || 'all'}`);

      if (isDBReady() && !shouldPreferLiveData(params)) {
        const stored = getStoredDevices(params.startDate, params.endDate, params.host);
        if (stored && stored.length > 0) {
          return res.json(stored);
        }
      }

      const data = await getDevices(token, zoneId, params);
      res.json(data);
    } catch (err) {
      log('ERROR', `GET /api/devices failed: ${err.message}`);
      res.status(502).json({ error: 'Failed to fetch device data', detail: err.message });
    }
  });

  app.get('/api/hosts', async (req, res) => {
    try {
      const params = parseDateParams(req.query);
      log('INFO', `GET /api/hosts start=${params.startDate} end=${params.endDate}`);

      if (isDBReady() && !shouldPreferLiveData(params)) {
        const stored = getStoredHosts(params.startDate, params.endDate);
        if (stored && stored.length > 0) {
          return res.json(stored);
        }
      }

      const data = await getHosts(token, zoneId, params);
      res.json(data);
    } catch (err) {
      log('ERROR', `GET /api/hosts failed: ${err.message}`);
      res.status(502).json({ error: 'Failed to fetch hosts', detail: err.message });
    }
  });
}
