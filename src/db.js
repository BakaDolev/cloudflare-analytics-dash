import initSqlJs from 'sql.js';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'fs';

const __dirname = dirname(fileURLToPath(import.meta.url));

let db = null;
let dbPath = null;
let saveTimer = null;

function log(level, msg) {
  console.log(`[${new Date().toISOString()}] [${level}] [DB] ${msg}`);
}

function dateOnly(value) {
  return String(value || '').split('T')[0];
}

export async function initDB() {
  dbPath = process.env.DB_PATH || join(__dirname, '..', 'data', 'analytics.db');

  try {
    mkdirSync(dirname(dbPath), { recursive: true });

    const SQL = await initSqlJs();

    if (existsSync(dbPath)) {
      const fileBuffer = readFileSync(dbPath);
      db = new SQL.Database(fileBuffer);
      log('INFO', `Loaded existing database from ${dbPath}`);
    } else {
      db = new SQL.Database();
      log('INFO', `Created new database at ${dbPath}`);
    }

    createTables();
    saveToDisk();
    return true;
  } catch (err) {
    log('ERROR', `Failed to initialize database: ${err.message}`);
    return false;
  }
}

function createTables() {
  db.run(`
    CREATE TABLE IF NOT EXISTS daily_stats (
      date        TEXT NOT NULL,
      host        TEXT NOT NULL,
      requests    INTEGER DEFAULT 0,
      visits      INTEGER DEFAULT 0,
      bytes       INTEGER DEFAULT 0,
      PRIMARY KEY (date, host)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS daily_countries (
      date        TEXT NOT NULL,
      host        TEXT NOT NULL,
      country     TEXT NOT NULL,
      requests    INTEGER DEFAULT 0,
      visits      INTEGER DEFAULT 0,
      PRIMARY KEY (date, host, country)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS daily_devices (
      date        TEXT NOT NULL,
      host        TEXT NOT NULL,
      device      TEXT NOT NULL,
      requests    INTEGER DEFAULT 0,
      visits      INTEGER DEFAULT 0,
      PRIMARY KEY (date, host, device)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS daily_pages (
      date        TEXT NOT NULL,
      host        TEXT NOT NULL,
      path        TEXT NOT NULL,
      requests    INTEGER DEFAULT 0,
      visits      INTEGER DEFAULT 0,
      PRIMARY KEY (date, host, path)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS zone_daily_stats (
      date        TEXT NOT NULL PRIMARY KEY,
      requests    INTEGER DEFAULT 0,
      page_views  INTEGER DEFAULT 0,
      uniques     INTEGER DEFAULT 0,
      bytes       INTEGER DEFAULT 0
    )
  `);
}

function saveToDisk() {
  if (!db || !dbPath) return;
  try {
    const data = db.export();
    writeFileSync(dbPath, Buffer.from(data));
  } catch (err) {
    log('ERROR', `Failed to save database: ${err.message}`);
  }
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveToDisk();
    saveTimer = null;
  }, 1000);
}

function queryAll(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

function queryOne(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const row = stmt.step() ? stmt.getAsObject() : null;
  stmt.free();
  return row;
}

export function isDBReady() {
  return db !== null;
}

// ── Write operations (used by collector) ─────────

export function upsertDailyStats(date, host, data) {
  if (!db) return;
  db.run(`
    INSERT INTO daily_stats (date, host, requests, visits, bytes)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (date, host) DO UPDATE SET
      requests = excluded.requests,
      visits = excluded.visits,
      bytes = excluded.bytes
  `, [date, host, data.requests ?? 0, data.visits ?? 0, data.bytes ?? 0]);
  scheduleSave();
}

export function upsertZoneDailyStats(date, data) {
  if (!db) return;
  db.run(`
    INSERT INTO zone_daily_stats (date, requests, page_views, uniques, bytes)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (date) DO UPDATE SET
      requests = excluded.requests,
      page_views = excluded.page_views,
      uniques = excluded.uniques,
      bytes = excluded.bytes
  `, [date, data.requests ?? 0, data.pageViews ?? 0, data.uniques ?? 0, data.bytes ?? 0]);
  scheduleSave();
}

export function upsertCountry(date, host, country, data) {
  if (!db) return;
  db.run(`
    INSERT INTO daily_countries (date, host, country, requests, visits)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (date, host, country) DO UPDATE SET
      requests = excluded.requests,
      visits = excluded.visits
  `, [date, host, country, data.requests ?? 0, data.visits ?? 0]);
  scheduleSave();
}

export function upsertDevice(date, host, device, data) {
  if (!db) return;
  db.run(`
    INSERT INTO daily_devices (date, host, device, requests, visits)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (date, host, device) DO UPDATE SET
      requests = excluded.requests,
      visits = excluded.visits
  `, [date, host, device, data.requests ?? 0, data.visits ?? 0]);
  scheduleSave();
}

export function upsertPage(date, host, path, data) {
  if (!db) return;
  db.run(`
    INSERT INTO daily_pages (date, host, path, requests, visits)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (date, host, path) DO UPDATE SET
      requests = excluded.requests,
      visits = excluded.visits
  `, [date, host, path, data.requests ?? 0, data.visits ?? 0]);
  scheduleSave();
}

// ── Read operations (used by routes) ─────────────

export function getStoredAnalytics(startDate, endDate) {
  if (!db) return null;
  return queryAll(`
    SELECT substr(date, 1, 10) as date,
           SUM(requests) as requests,
           SUM(page_views) as page_views,
           SUM(uniques) as uniques,
           SUM(bytes) as bytes
    FROM zone_daily_stats
    WHERE substr(date, 1, 10) >= ? AND substr(date, 1, 10) < ?
    GROUP BY substr(date, 1, 10)
    ORDER BY date ASC
  `, [startDate, endDate]).map(r => ({
    date: r.date,
    requests: r.requests,
    pageViews: r.page_views,
    uniques: r.uniques,
    bytes: r.bytes,
    cachedRequests: 0,
  }));
}

export function getStoredHostAnalytics(startDate, endDate, host) {
  if (!db) return null;
  return queryAll(`
    SELECT date, requests, visits, bytes
    FROM daily_stats
    WHERE date >= ? AND date < ? AND host = ?
    ORDER BY date ASC
  `, [startDate, endDate, host]);
}

export function getStoredHosts(startDate, endDate) {
  if (!db) return null;
  return queryAll(`
    SELECT host,
           SUM(requests) as requests,
           SUM(visits) as visits,
           SUM(bytes) as bytes
    FROM daily_stats
    WHERE date >= ? AND date < ?
    GROUP BY host
    ORDER BY visits DESC
  `, [startDate, endDate]);
}

export function getStoredCountries(startDate, endDate, host) {
  if (!db) return null;
  if (host) {
    return queryAll(`
      SELECT country, SUM(requests) as requests, SUM(visits) as visits
      FROM daily_countries
      WHERE date >= ? AND date < ? AND host = ?
      GROUP BY country ORDER BY visits DESC LIMIT 20
    `, [startDate, endDate, host]);
  }
  return queryAll(`
    SELECT country, SUM(requests) as requests, SUM(visits) as visits
    FROM daily_countries
    WHERE date >= ? AND date < ?
    GROUP BY country ORDER BY visits DESC LIMIT 20
  `, [startDate, endDate]);
}

export function getStoredDevices(startDate, endDate, host) {
  if (!db) return null;
  if (host) {
    return queryAll(`
      SELECT device, SUM(requests) as requests, SUM(visits) as visits
      FROM daily_devices
      WHERE date >= ? AND date < ? AND host = ?
      GROUP BY device ORDER BY visits DESC
    `, [startDate, endDate, host]);
  }
  return queryAll(`
    SELECT device, SUM(requests) as requests, SUM(visits) as visits
    FROM daily_devices
    WHERE date >= ? AND date < ?
    GROUP BY device ORDER BY visits DESC
  `, [startDate, endDate]);
}

export function getStoredPages(startDate, endDate, host, limit = 10) {
  if (!db) return null;
  if (host) {
    return queryAll(`
      SELECT path, SUM(requests) as requests, SUM(visits) as visits
      FROM daily_pages
      WHERE date >= ? AND date < ? AND host = ?
      GROUP BY path ORDER BY visits DESC LIMIT ?
    `, [startDate, endDate, host, limit]);
  }
  return queryAll(`
    SELECT path, SUM(requests) as requests, SUM(visits) as visits
    FROM daily_pages
    WHERE date >= ? AND date < ?
    GROUP BY path ORDER BY visits DESC LIMIT ?
  `, [startDate, endDate, limit]);
}

export function getLatestStoredDate() {
  if (!db) return null;
  const row = queryOne(`SELECT MAX(substr(date, 1, 10)) as max_date FROM zone_daily_stats`);
  return dateOnly(row?.max_date) || null;
}

export function getStoredDateRange() {
  if (!db) return null;
  const row = queryOne(`
    SELECT MIN(date) as start_date, MAX(date) as end_date
    FROM (
      SELECT substr(date, 1, 10) as date FROM zone_daily_stats
      UNION
      SELECT date FROM daily_stats
    )
  `);

  if (!row?.start_date || !row?.end_date) return null;
  return {
    startDate: dateOnly(row.start_date),
    endDate: dateOnly(row.end_date),
  };
}
