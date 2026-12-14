/**
 * Production server for the clickcse.com landing page.
 *
 * - Serves the static Astro build in ./dist.
 * - Any other page URL (old site links) → 301 to "/".
 * - POST /api/lead → emails the lead to LEAD_TO_EMAIL through Resend.
 *
 * Env:
 *   PORT              set by Railway
 *   RESEND_API_KEY    required for email
 *   LEAD_TO_EMAIL     default sapir@clickcse.com
 *   LEAD_FROM_EMAIL   default "Clicks website <leads@clickcse.com>" (domain must be verified in Resend)
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';

const DIST = resolve(process.cwd(), 'dist');
const PORT = Number(process.env.PORT) || 4321;
const TO = process.env.LEAD_TO_EMAIL || 'sapir@clickcse.com';
const FROM = process.env.LEAD_FROM_EMAIL || 'Clicks website <leads@clickcse.com>';
const RESEND_URL = process.env.RESEND_API_URL || 'https://api.resend.com/emails';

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

// --- lead email -------------------------------------------------------------

const hits = new Map(); // ip -> timestamps (simple abuse guard: 5 per 10 min)
function rateLimited(ip) {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < 10 * 60_000);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > 5;
}

const clean = (v, max) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

async function readJson(req, limit = 20_000) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > limit) throw new Error('too large');
  }
  return JSON.parse(body || '{}');
}

async function handleLead(req, res) {
  const send = (status, obj) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  };
  let data;
  try {
    data = await readJson(req);
  } catch {
    return send(400, { ok: false, error: 'bad_request' });
  }
  // Honeypot filled → pretend success, send nothing.
  if (clean(data.website, 200)) return send(200, { ok: true });

  const lead = {
    email: clean(data.email, 200),
    name: clean(data.name, 120),
    phone: clean(data.phone, 40),
    organization: clean(data.organization, 160),
    message: String(data.message ?? '').trim().slice(0, 3000),
  };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email)) return send(400, { ok: false, error: 'invalid_email' });

  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (rateLimited(ip)) return send(429, { ok: false, error: 'rate_limited' });

  const key = process.env.RESEND_API_KEY;
  if (!key) {
    console.error('[lead] RESEND_API_KEY is not set; lead not emailed');
    return send(503, { ok: false, error: 'email_not_configured' });
  }

  const rows = [
    ['אימייל', lead.email],
    ['שם', lead.name],
    ['טלפון', lead.phone],
    ['ארגון', lead.organization],
    ['הודעה', lead.message],
  ].filter(([, v]) => v);
  const html = `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6">
<h2 style="margin:0 0 12px">פנייה חדשה מהאתר clickcse.com</h2>
<table cellpadding="6" style="border-collapse:collapse">${rows
    .map(([k, v]) => `<tr><td style="color:#666;vertical-align:top">${k}</td><td style="white-space:pre-wrap">${esc(v)}</td></tr>`)
    .join('')}</table></div>`;
  const text = rows.map(([k, v]) => `${k}: ${v}`).join('\n');

  try {
    const r = await fetch(RESEND_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: FROM,
        to: [TO],
        reply_to: lead.email,
        subject: `פנייה חדשה מהאתר: ${lead.name || lead.email}`,
        html,
        text,
      }),
    });
    if (!r.ok) {
      console.error('[lead] Resend error', r.status, (await r.text()).slice(0, 300));
      return send(502, { ok: false, error: 'email_failed' });
    }
    console.log('[lead] emailed lead to', TO);
    return send(200, { ok: true });
  } catch (e) {
    console.error('[lead] Resend request failed', String(e));
    return send(502, { ok: false, error: 'email_failed' });
  }
}

// --- server -----------------------------------------------------------------

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');

  if (url.pathname === '/api/lead') {
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' });
      return res.end();
    }
    return handleLead(req, res);
  }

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
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
    'X-Content-Type-Options': 'nosniff',
  });
  if (req.method === 'HEAD') return res.end();
  res.end(await readFile(file));
});

server.listen(PORT, '0.0.0.0', () => console.log(`clickcse.com landing listening on :${PORT}`));
