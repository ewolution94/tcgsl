// Production server: the built app from ../dist, the data snapshot and the image cache
// (routes.mjs), the daily data refresh (refresh.mjs), the Census forwarder, and Dashboard's
// defaults in the page (Folio's config-server; the manifest is public/ewo.config.json). One
// dependency, sharp, for the images.
//
//   PORT=8080 HOST=0.0.0.0 node server/server.mjs
//
// Environment:
//   PORT, HOST          where to listen (default 0.0.0.0:8080)
//   TCGSL_DATA          the snapshot the app serves (default <project>/data)
//   TCGSL_SEED          copied into TCGSL_DATA when that is empty: the snapshot the image ships
//                       with (default <project>/data)
//   TCGSL_CACHE         resized images (default <project>/cache)
//   TCGSL_ORIGINALS     `off` keeps only the resized images, not the upstream PNGs
//   TCGSL_REFRESH       hours between data refreshes (default 24); `off` never refreshes
//   TCGSL_UPSTREAM_TIMEOUT_MS  how long one upstream request may take (default 30000)
//   TCGSL_CENSUS        Census's ingest origin for visit counts, e.g. http://census:4901 (default: off)
//   DASHBOARD_URL       Dashboard's apps' port for the family's defaults and feedback, e.g. http://dashboard:8081
//                       (default: off, so the built-in ones: today's)

import http from 'node:http';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { cp, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createCensus } from './census.mjs';
import { createFeedback } from './feedback.mjs';
import { withDeadline } from './deadline.mjs';
import { refresh } from './refresh.mjs';
import { DATA, loadUpstream, routes } from './routes.mjs';
import { createConfig } from '../vendor/ewo/elements/config-server.js';

const portFlag = process.argv.indexOf('--port');
const PORT = Number(portFlag > -1 ? process.argv[portFlag + 1] : (process.env.PORT ?? 8080));
const HOST = process.env.HOST ?? '0.0.0.0';
const DIST = path.resolve(fileURLToPath(new URL('../dist', import.meta.url)));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.webmanifest', '.svg', '.txt']);

// The build writes the pre-paint script (public/boot.js) into the page; the policy allows it by its hash.
const inline = [...readFileSync(path.join(DIST, 'index.html'), 'utf8').matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
  ([, code]) => `'sha256-${createHash('sha256').update(code).digest('base64')}'`,
);

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'content-security-policy': [
    "default-src 'self'",
    `script-src 'self' ${inline.join(' ')}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "manifest-src 'self'",
    "worker-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join('; '),
};

const census = createCensus({ target: process.env.TCGSL_CENSUS ?? '', site: 'tcgsl' });
// The feedback button's script and its reports, relayed to Dashboard (server/feedback.mjs).
const feedback = createFeedback({ target: process.env.DASHBOARD_URL ?? '', site: 'tcgsl' });
const compressed = new Map();

// Dashboard's values for this app (the language and theme a device that hasn't picked starts
// from), checked against the manifest. Until Dashboard answers, and whenever it's down, the
// built-in ones: the page as it ships. Never part of /healthz.
const INDEX = path.join(DIST, 'index.html');
const config = createConfig({
  manifest: JSON.parse(await readFile(path.join(DIST, 'ewo.config.json'), 'utf8')),
  url: process.env.DASHBOARD_URL ?? '',
});
config.start();

// The page carries the values, so its bodies are kept for the current values only.
let pages = { etag: '', bodies: new Map() };
async function page(entry, encoding) {
  if (pages.etag !== config.etag()) pages = { etag: config.etag(), bodies: new Map() };
  const key = `${entry.mtime.getTime()}:${encoding ?? 'identity'}`;
  let body = pages.bodies.get(key);
  if (!body) {
    const raw = Buffer.from(config.inject(await readFile(entry.file, 'utf8')));
    body = encoding === 'br' ? zlib.brotliCompressSync(raw) : encoding === 'gzip' ? zlib.gzipSync(raw) : raw;
    pages.bodies.set(key, body);
  }
  return body;
}

// The volume keeps whichever snapshot is newer: the one the image ships with (a release brings
// its data along at once) or the volume's own (a daily refresh is never set back). A fresh volume,
// or one from before the Japanese sets, takes the image's.
const SEED = path.resolve(process.env.TCGSL_SEED ?? fileURLToPath(new URL('../data', import.meta.url)));
/** When a snapshot was built; 0 when one of its files is missing or can't be read (a power cut while it was written). */
async function builtAt(dir) {
  try {
    const [sets] = await Promise.all(['sets.json', 'sets-ja.json', 'upstream.json'].map(async (file) => JSON.parse(await readFile(path.join(dir, file), 'utf8'))));
    return Date.parse(sets.built) || 0;
  } catch {
    return 0;
  }
}
if (SEED !== DATA) {
  const [seed, volume] = await Promise.all([builtAt(SEED), builtAt(DATA)]);
  if (!volume || seed > volume) {
    await rm(DATA, { recursive: true, force: true });
    await cp(SEED, DATA, { recursive: true });
    console.log(`seeded ${DATA} from ${SEED} (snapshot of ${new Date(seed).toISOString()})`);
  }
}
await loadUpstream();

// The daily refresh: new sets and prices. A failed run keeps the last good snapshot and tries
// again an hour later.
const every = process.env.TCGSL_REFRESH === 'off' ? 0 : Number(process.env.TCGSL_REFRESH ?? 24) * 3_600_000;
// Every request has its own deadline (refresh.mjs, images.mjs). This one is for a run as a whole,
// well above a healthy run on the NAS (about 9 minutes, 2026-10-10/11): the next run is scheduled
// only once this one settles, so on 2026-10-09's terms (Clinch's poll that never did) nothing
// would ever refresh again. Past it the run is stopped and counts as failed.
const RUN_DEADLINE = 60 * 60_000;
/** When the last run finished, well or badly; before the first, when the server started. */
let lastRunAt = Date.now();
function schedule(delay) {
  setTimeout(async () => {
    try {
      await withDeadline(RUN_DEADLINE, (signal) => refresh({ data: DATA, log: (msg) => console.log(msg), signal }));
      schedule(every);
    } catch (err) {
      console.error('refresh failed:', err.message, err.cause?.message ?? '');
      schedule(Math.min(every, 3_600_000));
    } finally {
      lastRunAt = Date.now();
    }
  }, delay).unref();
}
/**
 * Whether the refresh loop still goes round: a run has finished, well or badly, within the longest
 * gap a working loop leaves. Not the same as fresh data: pokemontcg.io answering 500 for hours is
 * a failing run every hour, which is the loop working. `/healthz` answers 503 when it's false.
 */
const refreshing = () => !every || Date.now() - lastRunAt < every + RUN_DEADLINE + 3_600_000;
if (every) {
  const built = Date.parse(JSON.parse(await readFile(path.join(DATA, 'sets.json'), 'utf8')).built);
  const age = Date.now() - built;
  // Never right at start: a container update shouldn't hammer the API, and the app is up first.
  schedule(Math.max(2 * 60_000, every - age));
}

async function resolveFile(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const file = path.join(DIST, path.normalize(decoded));
  if (file !== DIST && !file.startsWith(DIST + path.sep)) return null;
  try {
    const info = await stat(file);
    if (info.isFile()) return { file, size: info.size, mtime: info.mtime };
  } catch {}
  return null;
}

async function serveStatic(req, res) {
  const { pathname } = new URL(req.url, 'http://localhost');
  let entry = await resolveFile(pathname);
  if (!entry && (pathname === '/' || !path.extname(pathname))) entry = await resolveFile('/index.html');
  if (!entry) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    return;
  }

  const ext = path.extname(entry.file);
  const headers = {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'cache-control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    'last-modified': entry.mtime.toUTCString(),
  };

  const accept = req.headers['accept-encoding'] ?? '';
  const encoding = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;

  // The page carries Dashboard's values (#ewo-config, a data block the CSP allows).
  if (entry.file === INDEX) {
    const body = await page(entry, encoding);
    res.writeHead(200, { ...headers, 'content-length': body.length, vary: 'accept-encoding', ...(encoding && { 'content-encoding': encoding }) });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }

  if (encoding && COMPRESSIBLE.has(ext) && entry.size < 8 * 1024 * 1024) {
    const key = `${entry.file}:${entry.mtime.getTime()}:${encoding}`;
    let body = compressed.get(key);
    if (!body) {
      const raw = await readFile(entry.file);
      body = encoding === 'br' ? zlib.brotliCompressSync(raw) : zlib.gzipSync(raw);
      compressed.set(key, body);
    }
    res.writeHead(200, { ...headers, 'content-encoding': encoding, 'content-length': body.length, vary: 'accept-encoding' });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }

  res.writeHead(200, { ...headers, 'content-length': entry.size });
  if (req.method === 'HEAD') return res.end();
  createReadStream(entry.file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  // A refresh loop that has stopped serves a snapshot that looks current and isn't, and nothing on
  // the page can tell. 503 is what Docker and Pulse can tell (neither restarts anything).
  if (req.url === '/healthz') {
    const ok = refreshing();
    return res.writeHead(ok ? 200 : 503, { 'content-type': 'text/plain' }).end(ok ? 'ok' : 'refresh stopped');
  }

  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);

  try {
    if (await census(req, res)) return;
    if (await feedback(req, res)) return;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    if (await routes(req, res)) return;
    await serveStatic(req, res);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.writeHead(500).end('Internal error');
    else res.destroy();
  }
});

// Docker stops containers with SIGTERM, which Node ignores as PID 1 unless handled; without
// this, every Watchtower update waits out the 10 s grace period and then kills us.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
    setTimeout(() => process.exit(0), 2000).unref();
  });
}

server.listen(PORT, HOST, () => {
  console.log(`TCGSL listening on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
});
