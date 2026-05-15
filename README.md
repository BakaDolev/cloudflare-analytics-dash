# Cloudflare Analytics Dashboard

A self-hosted analytics dashboard that pulls data from the Cloudflare GraphQL API and displays it in a real-time, auto-refreshing UI. Includes an optional Cloudflare Worker + D1 component for privacy-preserving unique visitor and page view tracking.

## Features

- **Real-time metrics** — unique visitors, page views, requests, bandwidth with animated counters and sparklines
- **Multi-site support** — filter by hostname, with automatic host discovery from your Cloudflare zone
- **Traffic breakdown** — top pages, countries, devices, browsers, operating systems
- **Flexible date ranges** — 24h, 3d, 7d, 30d, all-time, or custom date picker
- **Auto-refresh** — 30-second background refresh, pauses when tab is hidden
- **Historical data** — SQLite persistence for analytics beyond Cloudflare's free-plan retention limits
- **Edge-based tracking** — optional Cloudflare Worker + D1 for HMAC-hashed unique visitor counting (no cookies, no raw IPs stored)
- **Graceful degradation** — dashboard works without the Worker component, falling back to Cloudflare's built-in analytics
- **Docker deployment** — single container with persistent volume, healthcheck, and GHCR image publishing via GitHub Actions

## Architecture

```
┌─────────────┐     ┌──────────────────┐     ┌─────────────────────┐
│   Browser   │────▶│  Express Server  │────▶│  Cloudflare GraphQL │
│  (Chart.js) │◀────│   (Node.js)      │     │       API           │
└─────────────┘     │                  │     └─────────────────────┘
                    │   ┌──────────┐   │
                    │   │  SQLite  │   │     ┌─────────────────────┐
                    │   │ (sql.js) │   │────▶│  Cloudflare Worker  │
                    │   └──────────┘   │     │  + D1 Database      │
                    └──────────────────┘     └─────────────────────┘
```

**Express Server** — queries Cloudflare's GraphQL API for zone-level analytics (requests, bandwidth, page views) and stores daily rollups in a local SQLite database. Serves the dashboard UI and proxies requests to the optional Worker.

**Cloudflare Worker + D1** — runs on the edge as a route handler. For every HTML page request, it records an HMAC-hashed visitor fingerprint (date + host + IP + UA) to a D1 database. Exposes authenticated endpoints (`/cf-uniques`, `/cf-page-analytics`) that the Express server queries.

**SQLite (sql.js)** — stores historical daily stats, per-host breakdowns, country/device/page data. Allows querying beyond the 3-day adaptive analytics limit on Cloudflare's free plan.

## Quick Start

### 1. Get a Cloudflare API Token

Create a token at [Cloudflare Dashboard](https://dash.cloudflare.com/profile/api-tokens) with these permissions:
- **Zone > Analytics > Read**
- **Zone > Zone > Read**

### 2. Configure

```bash
cp .env.example .env
```

Edit `.env` with your token and zone ID:

```env
CF_API_TOKEN=your_cloudflare_api_token_here
CF_ZONE_ID=your_zone_id_here
PORT=8070
```

### 3. Run with Docker

```bash
docker compose up -d
```

Dashboard is at `http://localhost:8070`.

### 4. (Optional) Deploy the Worker

The Worker adds per-page unique visitor tracking. Without it, the dashboard still works using Cloudflare's built-in analytics.

```bash
cd worker

# Create the D1 database
wrangler d1 create cloudflare-analytics-dash-uniques

# Update wrangler.toml with your database_id, zone_id, and route patterns

# Run migrations
wrangler d1 execute cloudflare-analytics-dash-uniques --file=migrations/0001_init.sql
wrangler d1 execute cloudflare-analytics-dash-uniques --file=migrations/0002_visitor_dimensions.sql
wrangler d1 execute cloudflare-analytics-dash-uniques --file=migrations/0003_page_analytics.sql

# Set the shared secret
wrangler secret put WORKER_SECRET

# Deploy
wrangler deploy
```

Then add `WORKER_URL` and `WORKER_SECRET` to your `.env`.

## Operational Notes

- **Data persistence** — SQLite database is stored in a Docker volume (`cloudflare-analytics-dash-data`). Daily collection runs automatically at 01:00.
- **Healthcheck** — built-in Docker healthcheck at `/` with 30s interval.
- **Caching** — API responses are cached for 5 minutes server-side. Dashboard caches locally for 60s.
- **CI/CD** — GitHub Actions workflow builds and pushes to GHCR on every push to `main`.

## Privacy

- No cookies or client-side tracking scripts
- Visitor fingerprints are HMAC-SHA256 hashed — no raw IPs or user agents stored in D1
- All secrets (API token, worker secret) are loaded from environment variables
- The Worker secret is stored via `wrangler secret`, never in config files

## Tech Stack

- **Backend:** Node.js, Express, sql.js (SQLite)
- **Frontend:** Vanilla JS, Chart.js, custom Aurora glass theme
- **Edge:** Cloudflare Workers, D1 (SQLite at the edge)
- **Deployment:** Docker, GitHub Actions, GHCR

## License

MIT
