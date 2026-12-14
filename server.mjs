/**
 * Production server for the clickcse.com landing page.
 *
 * - Serves the static Astro build in ./dist.
 * - Any other page URL (old site links) → 301 to "/".
 * The lead form is sent by the browser straight to FormSubmit (see LeadForm.astro),
 * so this server needs no secrets.
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';

const DIST = resolve(process.cwd(), 'dist');
const PORT = Number(process.env.PORT) || 4321;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

/** Resolve a URL path to a file inside dist, or null. */
async function findFile(pathname) {
  let rel;
  try {
    rel = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, '');
  } catch {
    return null;
  }
  const base = join(DIST, rel);
  if (!base.startsWith(DIST)) return null;
  for (const candidate of [base, join(base, 'index.html'), `${base}.html`]) {
    try {
      if ((await stat(candidate)).isFile()) return candidate;
    } catch {}
  }
  return null;
}

// --- server -----------------------------------------------------------------

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end();
  }

  if (url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('ok');
  }

  const file = await findFile(url.pathname);
  if (!file) {
    // Old site pages (and anything unknown) land on the landing page.
    res.writeHead(301, { Location: '/' });
    return res.end();
  }

  const type = TYPES[extname(file).toLowerCase()] || 'application/octet-stream';
  const immutable = url.pathname.startsWith('/_astro/');
  res.writeHead(200, {
    'Content-Type': type,
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  if (req.method === 'HEAD') return res.end();
  res.end(await readFile(file));
});

server.listen(PORT, '0.0.0.0', () => console.log(`clickcse.com landing listening on :${PORT}`));
