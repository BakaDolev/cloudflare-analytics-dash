import { config } from 'dotenv';
config();

import express from 'express';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { mountRoutes } from './src/routes.js';
import { initDB } from './src/db.js';
import { scheduleCollection } from './src/collector.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

function log(level, message) {
  console.log(`[${new Date().toISOString()}] [${level}] ${message}`);
}

const token = process.env.CF_API_TOKEN;
const zoneId = process.env.CF_ZONE_ID;
const port = parseInt(process.env.PORT) || 8070;

if (!token || !zoneId) {
  log('ERROR', 'Missing required environment variables: CF_API_TOKEN and CF_ZONE_ID');
  log('ERROR', 'Copy .env.example to .env and fill in your values');
  process.exit(1);
}

const app = express();

app.use(express.static(join(__dirname, 'public')));

mountRoutes(app, token, zoneId);

async function start() {
  const dbReady = await initDB();
  if (dbReady) {
    scheduleCollection(token, zoneId);
  }

  app.listen(port, () => {
    log('INFO', `Cloudflare Analytics Dashboard running at http://localhost:${port}`);
    log('INFO', `Database: ${dbReady ? 'SQLite ready' : 'failed to initialize'}`);
  });
}

start();
