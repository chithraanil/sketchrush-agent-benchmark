import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from './app.js';
import { DEFAULT_ROUND_MS } from './game.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

/**
 * Simple .env loader: populates process.env keys that are not already set.
 * Never logs or prints file contents or secret values.
 */
function loadDotEnv(envPath) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const stripped = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eqIdx = stripped.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = stripped.slice(0, eqIdx).trim();
    if (!key || Object.prototype.hasOwnProperty.call(process.env, key)) continue;
    let val = stripped.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

loadDotEnv(path.join(ROOT_DIR, '.env'));

const port = (() => {
  const parsed = Number.parseInt(process.env.PORT || '4002', 10);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535 ? parsed : 4002;
})();

const roundMs = (() => {
  if (!process.env.ROUND_MS) return DEFAULT_ROUND_MS;
  const parsed = Number.parseInt(process.env.ROUND_MS, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_ROUND_MS;
})();

const passcode = process.env.SKETCH_HOST_PASSCODE || '';
const instance = createServer({ passcode, roundMs });

instance.server.listen(port, () => {
  const addr = instance.server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  console.info(`[sketchrush] listening on port ${actualPort}`);
});

function shutdown() {
  instance.close().finally(() => {
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
