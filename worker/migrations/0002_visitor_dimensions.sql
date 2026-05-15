ALTER TABLE visitors ADD COLUMN country TEXT NOT NULL DEFAULT 'Unknown';
ALTER TABLE visitors ADD COLUMN device TEXT NOT NULL DEFAULT 'Unknown';

CREATE INDEX IF NOT EXISTS idx_visitors_date_host_country
  ON visitors (date, host, country);

CREATE INDEX IF NOT EXISTS idx_visitors_date_host_device
  ON visitors (date, host, device);
