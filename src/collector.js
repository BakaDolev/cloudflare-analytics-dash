import {
  isDBReady, getLatestStoredDate,
  upsertDailyStats, upsertZoneDailyStats,
  upsertCountry, upsertDevice, upsertPage,
} from './db.js';
import { getAnalytics, getHosts, getCountries, getDevices, getTopPages } from './cloudflare.js';

function log(level, msg) {
  console.log(`[${new Date().toISOString()}] [${level}] [COLLECTOR] ${msg}`);
}

function getYesterday() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return d.toISOString().split('T')[0];
}

function getNextDay(dateStr) {
  const d = new Date(dateStr);
  d.setDate(d.getDate() + 1);
  return d.toISOString().split('T')[0];
}

function getDaysBetween(start, end) {
  const days = [];
  const current = new Date(start);
  const endDate = new Date(end);
  while (current <= endDate) {
    days.push(current.toISOString().split('T')[0]);
    current.setDate(current.getDate() + 1);
  }
  return days;
}

export async function runCollection(token, zoneId) {
  if (!isDBReady()) {
    log('WARN', 'Database not ready, skipping collection');
    return;
  }

  try {
    const yesterday = getYesterday();
    const latestStored = getLatestStoredDate();

    let startDate;
    if (!latestStored) {
      const d = new Date();
      d.setDate(d.getDate() - 2);
      startDate = d.toISOString().split('T')[0];
      log('INFO', `First run — backfilling from ${startDate} (CF Free plan: 3-day adaptive limit)`);
    } else {
      startDate = getNextDay(latestStored);
      if (startDate > yesterday) {
        log('INFO', 'Already up to date');
        return;
      }
    }

    const days = getDaysBetween(startDate, yesterday);
    log('INFO', `Collecting ${days.length} day(s): ${startDate} → ${yesterday}`);

    for (const day of days) {
      await collectDay(token, zoneId, day);
    }

    log('INFO', 'Collection complete');
  } catch (err) {
    log('ERROR', `Collection failed: ${err.message}`);
  }
}

async function collectDay(token, zoneId, day) {
  const nextDay = getNextDay(day);
  const params = { startDate: day, endDate: nextDay };

  try {
    const analytics = await getAnalytics(token, zoneId, { ...params, host: null, forceDaily: true });
    for (const point of analytics.timeseries) {
      upsertZoneDailyStats(point.date, point);
    }

    const hosts = await getHosts(token, zoneId, params);
    for (const h of hosts) {
      upsertDailyStats(day, h.host, h);
    }

    for (const h of hosts) {
      const countries = await getCountries(token, zoneId, { ...params, host: h.host });
      for (const c of countries) {
        upsertCountry(day, h.host, c.country, c);
      }

      const devices = await getDevices(token, zoneId, { ...params, host: h.host });
      for (const d of devices) {
        upsertDevice(day, h.host, d.device, d);
      }

      const pages = await getTopPages(token, zoneId, { ...params, host: h.host, limit: 20 });
      for (const p of pages) {
        upsertPage(day, h.host, p.path, p);
      }
    }

    log('INFO', `Collected ${day} — ${hosts.length} hosts`);
  } catch (err) {
    log('ERROR', `Failed to collect ${day}: ${err?.message || err}`);
  }
}

export function scheduleCollection(token, zoneId) {
  runCollection(token, zoneId);

  const msUntilMidnight = () => {
    const now = new Date();
    const next = new Date(now);
    next.setDate(next.getDate() + 1);
    next.setHours(1, 0, 0, 0);
    return next - now;
  };

  function scheduleNext() {
    const ms = msUntilMidnight();
    log('INFO', `Next collection in ${Math.round(ms / 60000)} minutes (01:00)`);
    setTimeout(() => {
      runCollection(token, zoneId);
      scheduleNext();
    }, ms);
  }

  scheduleNext();
}
