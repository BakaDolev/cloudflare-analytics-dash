CREATE TABLE IF NOT EXISTS visitors (
  date          TEXT NOT NULL,
  host          TEXT NOT NULL,
  visitor_hash  TEXT NOT NULL,
  PRIMARY KEY (date, host, visitor_hash)
);
