const CF_API = 'https://api.cloudflare.com/client/v4/graphql';
const ADAPTIVE_MAX_DAYS = 7;

const HIDDEN_HOSTS = new Set([
  'internal.example.com',
  'analytics.example.com',
]);

const HOST_ALIASES = {
  'www.example.com': 'example.com',
};

function toISO(dateStr) {
  if (dateStr.includes('T')) return dateStr;
  return dateStr + 'T00:00:00Z';
}

function clampForAdaptive(startDate) {
  const earliest = new Date();
  earliest.setDate(earliest.getDate() - ADAPTIVE_MAX_DAYS);
  const start = new Date(startDate);
  return start < earliest ? earliest.toISOString().split('T')[0] : startDate;
}

function normalizeHost(host) {
  return HOST_ALIASES[host] || host;
}

function isHiddenHost(host) {
  return HIDDEN_HOSTS.has(host) || HIDDEN_HOSTS.has(normalizeHost(host));
}

const cache = new Map();
const CACHE_TTL = 5 * 60 * 1000;

function getCacheKey(query, variables) {
  return JSON.stringify({ query, variables });
}

function getCached(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > CACHE_TTL) {
    cache.delete(key);
    return null;
  }
  return entry.data;
}

function setCache(key, data) {
  cache.set(key, { data, timestamp: Date.now() });
}

async function queryGraphQL(token, query, variables = {}) {
  const cacheKey = getCacheKey(query, variables);
  const cached = getCached(cacheKey);
  if (cached) return cached;

  const res = await fetch(CF_API, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query, variables }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Cloudflare API ${res.status}: ${text}`);
  }

  const json = await res.json();
  if (json.errors?.length) {
    throw new Error(`GraphQL error: ${json.errors.map(e => e.message).join(', ')}`);
  }

  setCache(cacheKey, json.data);
  return json.data;
}

export async function getAnalytics(token, zoneId, { startDate, endDate, host, forceDaily = false }) {
  const daysDiff = (new Date(endDate) - new Date(startDate)) / (1000 * 60 * 60 * 24);
  const useHourly = !forceDaily && daysDiff <= 2;

  if (host) {
    return getAnalyticsForHost(token, zoneId, { startDate: clampForAdaptive(startDate), endDate, host });
  }

  const dataset = useHourly ? 'httpRequests1hGroups' : 'httpRequests1dGroups';
  const dateField = useHourly ? 'datetime' : 'date';
  const dateFilter = useHourly
    ? `datetime_geq: $start, datetime_lt: $end`
    : `date_geq: $start, date_lt: $end`;
  const dateVarType = useHourly ? 'Time!' : 'Date!';

  const startVar = useHourly ? toISO(startDate) : startDate;
  const endVar = useHourly ? toISO(endDate) : endDate;

  const query = `
    query ($zoneId: String!, $start: ${dateVarType}, $end: ${dateVarType}) {
      viewer {
        zones(filter: { zoneTag: $zoneId }) {
          ${dataset}(
            filter: { ${dateFilter} }
            orderBy: [${dateField}_ASC]
            limit: 1000
          ) {
            dimensions { ${dateField} }
            sum { requests pageViews bytes cachedRequests }
            uniq { uniques }
          }
        }
      }
    }
  `;

  const data = await queryGraphQL(token, query, {
    zoneId,
    start: startVar,
    end: endVar,
  });

  const groups = data.viewer.zones[0]?.[dataset] || [];
  return {
    granularity: useHourly ? 'hourly' : 'daily',
    timeseries: groups.map(g => ({
      date: g.dimensions[dateField],
      requests: g.sum.requests,
      pageViews: g.sum.pageViews,
      uniques: g.uniq.uniques,
      bytes: g.sum.bytes,
      cachedRequests: g.sum.cachedRequests,
    })),
  };
}

async function getAnalyticsForHost(token, zoneId, { startDate, endDate, host }) {
  const days = getDayList(startDate, endDate);
  const buckets = new Map();

  const hostList = [host];
  for (const [alias, canonical] of Object.entries(HOST_ALIASES)) {
    if (canonical === host) hostList.push(alias);
    if (alias === host) hostList.push(canonical);
  }

  for (const day of days) {
    const nextDay = getNextDay(day);
    for (const h of hostList) {
      const query = `
        query ($zoneId: String!) {
          viewer {
            zones(filter: { zoneTag: $zoneId }) {
              httpRequestsAdaptiveGroups(
                filter: { date_geq: "${day}", date_lt: "${nextDay}", clientRequestHTTPHost: "${h}" }
                orderBy: [count_DESC]
                limit: 1000
              ) {
                dimensions { date }
                count
                sum { visits edgeResponseBytes }
              }
            }
          }
        }
      `;

      const data = await queryGraphQL(token, query, { zoneId });
      const groups = data.viewer.zones[0]?.httpRequestsAdaptiveGroups || [];
      for (const g of groups) {
        const d = g.dimensions.date;
        const existing = buckets.get(d) || { date: d, requests: 0, visits: 0, bytes: 0 };
        existing.requests += g.count;
        existing.visits += g.sum.visits;
        existing.bytes += g.sum.edgeResponseBytes;
        buckets.set(d, existing);
      }
    }
  }

  return {
    granularity: 'daily',
    timeseries: [...buckets.values()].sort((a, b) => a.date.localeCompare(b.date)),
  };
}

export async function getTopPages(token, zoneId, { startDate, endDate, host, limit = 10 }) {
  startDate = clampForAdaptive(startDate);
  const hostFilter = host ? `, clientRequestHTTPHost: "${host}"` : '';
  const days = getDayList(startDate, endDate);
  const aggregated = new Map();

  for (const day of days) {
    const nextDay = getNextDay(day);
    const query = `
      query ($zoneId: String!) {
        viewer {
          zones(filter: { zoneTag: $zoneId }) {
            httpRequestsAdaptiveGroups(
              filter: { date_geq: "${day}", date_lt: "${nextDay}"${hostFilter} }
              orderBy: [count_DESC]
              limit: ${limit * 3}
            ) {
              dimensions { clientRequestPath }
              count
              sum { visits }
            }
          }
        }
      }
    `;

    const data = await queryGraphQL(token, query, { zoneId });
    const groups = data.viewer.zones[0]?.httpRequestsAdaptiveGroups || [];
    for (const g of groups) {
      const path = g.dimensions.clientRequestPath;
      const existing = aggregated.get(path) || { path, requests: 0, visits: 0 };
      existing.requests += g.count;
      existing.visits += g.sum.visits;
      aggregated.set(path, existing);
    }
  }

  return [...aggregated.values()]
    .sort((a, b) => b.visits - a.visits)
    .slice(0, limit);
}

export async function getCountries(token, zoneId, { startDate, endDate, host }) {
  startDate = clampForAdaptive(startDate);
  const hostFilter = host ? `, clientRequestHTTPHost: "${host}"` : '';
  const days = getDayList(startDate, endDate);
  const aggregated = new Map();

  for (const day of days) {
    const nextDay = getNextDay(day);
    const query = `
      query ($zoneId: String!) {
        viewer {
          zones(filter: { zoneTag: $zoneId }) {
            httpRequestsAdaptiveGroups(
              filter: { date_geq: "${day}", date_lt: "${nextDay}"${hostFilter} }
              orderBy: [count_DESC]
              limit: 30
            ) {
              dimensions { clientCountryName }
              count
              sum { visits }
            }
          }
        }
      }
    `;

    const data = await queryGraphQL(token, query, { zoneId });
    const groups = data.viewer.zones[0]?.httpRequestsAdaptiveGroups || [];
    for (const g of groups) {
      const country = g.dimensions.clientCountryName;
      const existing = aggregated.get(country) || { country, requests: 0, visits: 0 };
      existing.requests += g.count;
      existing.visits += g.sum.visits;
      aggregated.set(country, existing);
    }
  }

  return [...aggregated.values()]
    .sort((a, b) => b.visits - a.visits)
    .slice(0, 20);
}

export async function getDevices(token, zoneId, { startDate, endDate, host }) {
  startDate = clampForAdaptive(startDate);
  const hostFilter = host ? `, clientRequestHTTPHost: "${host}"` : '';
  const days = getDayList(startDate, endDate);
  const aggregated = new Map();

  for (const day of days) {
    const nextDay = getNextDay(day);
    const query = `
      query ($zoneId: String!) {
        viewer {
          zones(filter: { zoneTag: $zoneId }) {
            httpRequestsAdaptiveGroups(
              filter: { date_geq: "${day}", date_lt: "${nextDay}"${hostFilter} }
              orderBy: [count_DESC]
              limit: 10
            ) {
              dimensions { clientDeviceType }
              count
              sum { visits }
            }
          }
        }
      }
    `;

    const data = await queryGraphQL(token, query, { zoneId });
    const groups = data.viewer.zones[0]?.httpRequestsAdaptiveGroups || [];
    for (const g of groups) {
      const device = g.dimensions.clientDeviceType || 'Unknown';
      const existing = aggregated.get(device) || { device, requests: 0, visits: 0 };
      existing.requests += g.count;
      existing.visits += g.sum.visits;
      aggregated.set(device, existing);
    }
  }

  return [...aggregated.values()]
    .sort((a, b) => b.visits - a.visits);
}

export async function getHosts(token, zoneId, { startDate, endDate }) {
  startDate = clampForAdaptive(startDate);
  const days = getDayList(startDate, endDate);
  const aggregated = new Map();

  for (const day of days) {
    const nextDay = getNextDay(day);
    const query = `
      query ($zoneId: String!) {
        viewer {
          zones(filter: { zoneTag: $zoneId }) {
            httpRequestsAdaptiveGroups(
              filter: { date_geq: "${day}", date_lt: "${nextDay}" }
              orderBy: [count_DESC]
              limit: 50
            ) {
              dimensions { clientRequestHTTPHost }
              count
              sum { visits edgeResponseBytes }
            }
          }
        }
      }
    `;

    const data = await queryGraphQL(token, query, { zoneId });
    const groups = data.viewer.zones[0]?.httpRequestsAdaptiveGroups || [];
    for (const g of groups) {
      let host = g.dimensions.clientRequestHTTPHost;
      if (!host || host.includes(':')) continue;
      if (isHiddenHost(host)) continue;

      host = normalizeHost(host);
      const existing = aggregated.get(host) || { host, requests: 0, visits: 0, bytes: 0 };
      existing.requests += g.count;
      existing.visits += g.sum.visits;
      existing.bytes += g.sum.edgeResponseBytes;
      aggregated.set(host, existing);
    }
  }

  return [...aggregated.values()]
    .sort((a, b) => b.visits - a.visits);
}

function getDayList(startDate, endDate) {
  const days = [];
  const current = new Date(startDate);
  const end = new Date(endDate);
  while (current < end) {
    days.push(current.toISOString().split('T')[0]);
    current.setDate(current.getDate() + 1);
  }
  return days;
}

function getNextDay(dateStr) {
  const d = new Date(dateStr);
  d.setDate(d.getDate() + 1);
  return d.toISOString().split('T')[0];
}
