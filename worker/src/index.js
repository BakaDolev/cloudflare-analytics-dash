const ASSET_EXTENSIONS = new Set([
  '.css', '.js', '.png', '.jpg', '.jpeg', '.gif', '.svg',
  '.ico', '.webp', '.woff', '.woff2', '.map', '.json', '.xml', '.txt', '.pdf',
]);

const IGNORED_HOSTS = new Set([
  'internal.example.com',
  'analytics.example.com',
]);

function isAsset(pathname) {
  const dot = pathname.lastIndexOf('.');
  if (dot === -1) return false;
  return ASSET_EXTENSIONS.has(pathname.slice(dot).toLowerCase());
}

function normalizeCountry(request) {
  const code = request.cf?.country || request.headers.get('CF-IPCountry') || '';
  if (!code || code === 'XX' || code === 'T1') return 'Unknown';

  try {
    const names = new Intl.DisplayNames(['en'], { type: 'region' });
    return names.of(code.toUpperCase()) || code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}

function detectDevice(userAgent) {
  const ua = userAgent.toLowerCase();
  if (!ua) return 'Unknown';
  if (/bot|crawler|spider|crawling|slurp|duckduckbot|bingpreview/.test(ua)) return 'Bot';
  if (/ipad|tablet|kindle|silk|playbook/.test(ua)) return 'Tablet';
  if (/mobi|iphone|ipod|android.*mobile|windows phone/.test(ua)) return 'Mobile';
  return 'Desktop';
}

function detectBrowser(userAgent) {
  const ua = userAgent.toLowerCase();
  if (!ua) return 'Unknown';
  if (/bot|crawler|spider|crawling|slurp|duckduckbot|bingpreview/.test(ua)) return 'Bot';
  if (/edg\//.test(ua)) return 'Edge';
  if (/opr\/|opera/.test(ua)) return 'Opera';
  if (/samsungbrowser/.test(ua)) return 'Samsung Internet';
  if (/firefox|fxios/.test(ua)) return 'Firefox';
  if (/crios|chrome|chromium/.test(ua)) return 'Chrome';
  if (/safari/.test(ua)) return 'Safari';
  return 'Other';
}

function detectOS(userAgent) {
  const ua = userAgent.toLowerCase();
  if (!ua) return 'Unknown';
  if (/bot|crawler|spider|crawling|slurp|duckduckbot|bingpreview/.test(ua)) return 'Bot';
  if (/windows nt/.test(ua)) return 'Windows';
  if (/iphone|ipad|ipod/.test(ua)) return 'iOS';
  if (/android/.test(ua)) return 'Android';
  if (/cros/.test(ua)) return 'ChromeOS';
  if (/mac os x|macintosh/.test(ua)) return 'macOS';
  if (/linux/.test(ua)) return 'Linux';
  return 'Other';
}

async function hmacHash(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false, ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function recordPageView(request, env, url, response) {
  try {
    const ip = request.headers.get('CF-Connecting-IP') || '';
    const ua = request.headers.get('User-Agent') || '';
    const date = new Date().toISOString().split('T')[0];
    const host = url.hostname;
    const path = url.pathname || '/';
    const country = normalizeCountry(request);
    const device = detectDevice(ua);
    const browser = detectBrowser(ua);
    const os = detectOS(ua);
    const status = response.status || 0;
    const visitorHash = await hmacHash(env.WORKER_SECRET, `${date}:${host}:${path}:${ip}:${ua}`);

    await env.DB.batch([
      env.DB.prepare(
        'INSERT OR IGNORE INTO visitors (date, host, visitor_hash, country, device) VALUES (?, ?, ?, ?, ?)'
      ).bind(date, host, await hmacHash(env.WORKER_SECRET, `${date}:${host}:${ip}:${ua}`), country, device),
      env.DB.prepare(`
        INSERT INTO page_daily (date, host, path, country, device, browser, os, status, views)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
        ON CONFLICT(date, host, path, country, device, browser, os, status)
        DO UPDATE SET views = views + 1
      `).bind(date, host, path, country, device, browser, os, status),
      env.DB.prepare(
        'INSERT OR IGNORE INTO page_visitors (date, host, path, visitor_hash, country, device, browser, os) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).bind(date, host, path, visitorHash, country, device, browser, os),
    ]);
  } catch (err) {
    console.error(`[page-analytics] ${err.message}`);
  }
}

async function runPageBreakdownQuery(env, { start, end, host, breakdown, limit }) {
  const columnMap = {
    host: 'host',
    path: 'path',
    country: 'country',
    device: 'device',
    browser: 'browser',
    os: 'os',
    status: 'status',
  };
  const column = columnMap[breakdown];
  if (!column) {
    return Response.json({ error: 'unsupported page analytics breakdown' }, { status: 400 });
  }

  const cappedLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
  const label = column;
  const viewWhere = host ? 'date >= ? AND date < ? AND host = ?' : 'date >= ? AND date < ?';
  const uniqueWhere = host ? 'date >= ? AND date < ? AND host = ?' : 'date >= ? AND date < ?';
  const query = `
    WITH views_by_dimension AS (
      SELECT ${column} as label, SUM(views) as pageViews
      FROM page_daily
      WHERE ${viewWhere}
      GROUP BY ${column}
    ),
    uniques_by_dimension AS (
      SELECT ${column} as label, COUNT(*) as uniquePageVisitors
      FROM page_visitors
      WHERE ${uniqueWhere}
      GROUP BY ${column}
    )
    SELECT views_by_dimension.label as ${label},
           views_by_dimension.pageViews as pageViews,
           COALESCE(uniques_by_dimension.uniquePageVisitors, 0) as uniquePageVisitors
    FROM views_by_dimension
    LEFT JOIN uniques_by_dimension
      ON uniques_by_dimension.label = views_by_dimension.label
    ORDER BY pageViews DESC
    LIMIT ${cappedLimit}
  `;
  const stmt = env.DB.prepare(query);
  const result = host
    ? await stmt.bind(start, end, host, start, end, host).all()
    : await stmt.bind(start, end, start, end).all();
  return Response.json(result.results);
}

async function handlePageAnalyticsQuery(env, url) {
  const start = url.searchParams.get('start');
  const end = url.searchParams.get('end');
  const host = url.searchParams.get('host');
  const breakdown = url.searchParams.get('breakdown');
  const limit = url.searchParams.get('limit');

  if (!start || !end) {
    return Response.json({ error: 'start and end params required' }, { status: 400 });
  }

  if (breakdown) {
    return runPageBreakdownQuery(env, { start, end, host, breakdown, limit });
  }

  const viewWhere = host ? 'date >= ? AND date < ? AND host = ?' : 'date >= ? AND date < ?';
  const uniqueWhere = host ? 'date >= ? AND date < ? AND host = ?' : 'date >= ? AND date < ?';
  const query = `
    WITH views_by_date AS (
      SELECT date, SUM(views) as pageViews
      FROM page_daily
      WHERE ${viewWhere}
      GROUP BY date
    ),
    uniques_by_date AS (
      SELECT date, COUNT(*) as uniquePageVisitors
      FROM page_visitors
      WHERE ${uniqueWhere}
      GROUP BY date
    )
    SELECT views_by_date.date as date,
           views_by_date.pageViews as pageViews,
           COALESCE(uniques_by_date.uniquePageVisitors, 0) as uniquePageVisitors
    FROM views_by_date
    LEFT JOIN uniques_by_date
      ON uniques_by_date.date = views_by_date.date
    ORDER BY views_by_date.date ASC
  `;
  const stmt = env.DB.prepare(query);
  const result = host
    ? await stmt.bind(start, end, host, start, end, host).all()
    : await stmt.bind(start, end, start, end).all();
  return Response.json(result.results);
}

async function handleQuery(env, url) {
  const start = url.searchParams.get('start');
  const end = url.searchParams.get('end');
  const host = url.searchParams.get('host');
  const breakdown = url.searchParams.get('breakdown');

  if (!start || !end) {
    return Response.json({ error: 'start and end params required' }, { status: 400 });
  }

  if (breakdown === 'country') {
    const query = host ? `
      SELECT COALESCE(NULLIF(country, ''), 'Unknown') as country, COUNT(*) as uniques
      FROM visitors
      WHERE date >= ? AND date < ? AND host = ?
      GROUP BY country
      ORDER BY uniques DESC
      LIMIT 20
    ` : `
      SELECT COALESCE(NULLIF(country, ''), 'Unknown') as country, COUNT(*) as uniques
      FROM visitors
      WHERE date >= ? AND date < ?
      GROUP BY country
      ORDER BY uniques DESC
      LIMIT 20
    `;
    const stmt = env.DB.prepare(query);
    const result = host
      ? await stmt.bind(start, end, host).all()
      : await stmt.bind(start, end).all();
    return Response.json(result.results);
  }

  if (breakdown === 'device') {
    const query = host ? `
      SELECT COALESCE(NULLIF(device, ''), 'Unknown') as device, COUNT(*) as uniques
      FROM visitors
      WHERE date >= ? AND date < ? AND host = ?
      GROUP BY device
      ORDER BY uniques DESC
      LIMIT 20
    ` : `
      SELECT COALESCE(NULLIF(device, ''), 'Unknown') as device, COUNT(*) as uniques
      FROM visitors
      WHERE date >= ? AND date < ?
      GROUP BY device
      ORDER BY uniques DESC
      LIMIT 20
    `;
    const stmt = env.DB.prepare(query);
    const result = host
      ? await stmt.bind(start, end, host).all()
      : await stmt.bind(start, end).all();
    return Response.json(result.results);
  }

  if (breakdown) {
    return Response.json({ error: 'breakdown must be country or device' }, { status: 400 });
  }

  const result = await env.DB.prepare(`
    SELECT host, COUNT(*) as uniques
    FROM visitors
    WHERE date >= ? AND date < ?
    GROUP BY host
    ORDER BY uniques DESC
  `).bind(start, end).all();

  return Response.json(result.results);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === '/cf-uniques') {
      const auth = request.headers.get('Authorization');
      if (auth !== `Bearer ${env.WORKER_SECRET}`) {
        return new Response('Unauthorized', { status: 401 });
      }
      return handleQuery(env, url);
    }

    if (url.pathname === '/cf-page-analytics') {
      const auth = request.headers.get('Authorization');
      if (auth !== `Bearer ${env.WORKER_SECRET}`) {
        return new Response('Unauthorized', { status: 401 });
      }
      return handlePageAnalyticsQuery(env, url);
    }

    const accept = request.headers.get('Accept') || '';
    if (
      request.method === 'GET' &&
      accept.includes('text/html') &&
      !isAsset(url.pathname) &&
      !IGNORED_HOSTS.has(url.hostname)
    ) {
      const response = await fetch(request);
      const contentType = response.headers.get('Content-Type') || '';
      if (contentType.includes('text/html')) {
        ctx.waitUntil(recordPageView(request, env, url, response));
      }
      return response;
    }

    return fetch(request);
  },
};
