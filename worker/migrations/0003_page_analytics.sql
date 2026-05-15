CREATE TABLE IF NOT EXISTS page_daily (
  date     TEXT NOT NULL,
  host     TEXT NOT NULL,
  path     TEXT NOT NULL,
  country  TEXT NOT NULL DEFAULT 'Unknown',
  device   TEXT NOT NULL DEFAULT 'Unknown',
  browser  TEXT NOT NULL DEFAULT 'Unknown',
  os       TEXT NOT NULL DEFAULT 'Unknown',
  status   INTEGER NOT NULL DEFAULT 0,
  views    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (date, host, path, country, device, browser, os, status)
);

CREATE TABLE IF NOT EXISTS page_visitors (
  date          TEXT NOT NULL,
  host          TEXT NOT NULL,
  path          TEXT NOT NULL,
  visitor_hash  TEXT NOT NULL,
  country       TEXT NOT NULL DEFAULT 'Unknown',
  device        TEXT NOT NULL DEFAULT 'Unknown',
  browser       TEXT NOT NULL DEFAULT 'Unknown',
  os            TEXT NOT NULL DEFAULT 'Unknown',
  PRIMARY KEY (date, host, path, visitor_hash)
);

CREATE INDEX IF NOT EXISTS idx_page_daily_date_host_path
  ON page_daily (date, host, path);

CREATE INDEX IF NOT EXISTS idx_page_daily_date_host_browser
  ON page_daily (date, host, browser);

CREATE INDEX IF NOT EXISTS idx_page_daily_date_host_os
  ON page_daily (date, host, os);

CREATE INDEX IF NOT EXISTS idx_page_visitors_date_host_path
  ON page_visitors (date, host, path);

CREATE INDEX IF NOT EXISTS idx_page_visitors_date_host_browser
  ON page_visitors (date, host, browser);

CREATE INDEX IF NOT EXISTS idx_page_visitors_date_host_os
  ON page_visitors (date, host, os);
