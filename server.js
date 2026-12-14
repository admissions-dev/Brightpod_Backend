'use strict';
/**
 * BrightPod Preschool & Academy – API + optional static host.
 * Programme/schedule validation uses ./siteData.js (backend-owned).
 * Optional static files: FRONTEND_DIR when SERVE_FRONTEND=true (local only).
 * Submissions go to MongoDB; email alerts use Nodemailer. Requires Node.js 18+.
 */
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const ROOT = __dirname;

/* ---------- Configuration (.env file or real environment variables) ---------- */
/* Must load before emailService/db so they see SMTP_*, MONGODB_*, etc. */
try {
  for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
} catch (e) { /* no .env file: fine */ }

const emailService = require('./emailService');
const db = require('./db');

const env = process.env;
const PORT = Number(env.PORT) || 3000;
const HOST = env.HOST || '0.0.0.0';
const FRONTEND_DIR = path.resolve(ROOT, env.FRONTEND_DIR || path.join('..', 'frontend'));
const SERVE_FRONTEND = env.SERVE_FRONTEND !== 'false'; // set SERVE_FRONTEND=false for API-only
const ADMIN_USER = env.ADMIN_USER || 'admin';
const ADMIN_PASSWORD = env.ADMIN_PASSWORD || '';
const TRUST_PROXY = env.TRUST_PROXY === 'true';         // set true behind nginx / Render / Railway etc.
const NOTIFY_WEBHOOK_URL = env.NOTIFY_WEBHOOK_URL || ''; // optional Slack / Discord / Google Chat webhook
const MONGODB_URI = env.MONGODB_URI || '';

/* CORS: explicit origins only (no wildcard). Env ALLOWED_ORIGIN adds more (comma-separated). */
const DEFAULT_ALLOWED_ORIGINS = [
  'http://localhost:8080',
  'http://127.0.0.1:8080',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'https://brightpod-frontend.vercel.app'
];
const ALLOWED_ORIGINS = Array.from(new Set([
  ...DEFAULT_ALLOWED_ORIGINS,
  ...(env.ALLOWED_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean)
])).filter((o) => o !== '*');

/* Timings and programmes – backend-owned (no frontend filesystem dependency). */
const SITE = require('./siteData');

/* ---------- Helpers ---------- */
const clean = (v, max = 200, multiline = false) =>
  typeof v === 'string'
    ? v.replace(multiline ? /[\u0000-\u0009\u000b-\u001f\u007f]/g : /[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max)
    : '';

const mobileOf = (v) => {
  const m = /^(?:\+91|91|0)?([6-9]\d{9})$/.exec(String(v || '').replace(/[\s-]/g, ''));
  return m ? m[1] : null;
};
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(new Date(v + 'T00:00:00Z'));
const todayStr = (offsetDays = 0) => new Date(Date.now() + offsetDays * 864e5).toISOString().slice(0, 10);
const newId = () => crypto.randomBytes(6).toString('hex');
const bad = (message, fields, status = 400) => Object.assign(new Error(message), { status, fields });

const hits = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(key, list);
  return list.length > max;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, list] of hits) if (!list.length || now - list[list.length - 1] > 3600e3) hits.delete(k);
}, 600e3).unref();

const clientIp = (req) =>
  (TRUST_PROXY && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || 'unknown';

function notify(text) {
  if (!NOTIFY_WEBHOOK_URL) return;
  fetch(NOTIFY_WEBHOOK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, content: text }),
    signal: AbortSignal.timeout(5000)
  }).catch((e) => console.error('Webhook failed:', e.message));
}

/* ---------- Validation ---------- */
function parseEnquiry(b) {
  const type = ['enquiry', 'visit', 'demo'].includes(b.type) ? b.type : 'enquiry';
  const e = {};
  const name = clean(b.name, 80);
  const mobile = mobileOf(b.mobile);
  const programme = clean(b.programme, 60);
  if (!name) e.name = 'Enter your name.';
  if (!mobile) e.mobile = 'Enter a valid 10-digit mobile number.';
  const rec = { type, name, mobile, programme };
  if (type !== 'enquiry') {
    const date = clean(b.date, 10);
    if (!isDate(date) || date < todayStr(0)) e.date = 'Choose a date from tomorrow onwards.';
    rec.date = date;
    rec.time = ['Morning', 'Afternoon', 'Evening'].includes(b.time) ? b.time : '';
  }
  if (Object.keys(e).length) throw bad('Please check your details and try again.', e);
  return rec;
}

function parseAdmission(b) {
  const e = {};
  const r = {
    childName: clean(b.childName, 80),
    dob: clean(b.dob, 10),
    gender: clean(b.gender, 10),
    joiningDate: clean(b.joiningDate, 10),
    programme: clean(b.programme, 20),
    schedule: clean(b.schedule, 30),
    fatherName: clean(b.fatherName, 80),
    fatherOccupation: clean(b.fatherOccupation, 60),
    fatherMobile: mobileOf(b.fatherMobile) || '',
    motherName: clean(b.motherName, 80),
    motherOccupation: clean(b.motherOccupation, 60),
    motherMobile: mobileOf(b.motherMobile) || '',
    email: clean(b.email, 120),
    address: clean(b.address, 300, true),
    emergencyName: clean(b.emergencyName, 80),
    emergencyMobile: mobileOf(b.emergencyMobile) || '',
    emergencyRelation: clean(b.emergencyRelation, 40),
    medical: clean(b.medical, 300, true),
    signedBy: clean(b.signedBy, 80),
    place: clean(b.place, 60)
  };
  if (!r.childName) e.childName = 'Enter your child’s full name.';
  const dob = new Date(r.dob + 'T00:00:00Z');
  if (!isDate(r.dob) || dob > new Date() || Date.now() - dob > 20 * 31557600000) e.dob = 'Choose a valid date of birth.';
  if (!['Male', 'Female', 'Other'].includes(r.gender)) e.gender = 'Select a gender.';
  if (!isDate(r.joiningDate) || r.joiningDate < todayStr(-1)) e.joiningDate = 'Choose a joining date from today onwards.';
  if (!SITE.programmes.includes(r.programme)) e.programme = 'Choose a programme.';
  const sched = SITE.schedules.find((s) => s.name === r.schedule);
  if (!sched) e.schedule = 'Choose a schedule.';
  if (String(b.fatherMobile || '').trim() && !r.fatherMobile) e.fatherMobile = 'Enter a valid 10-digit mobile number.';
  if (String(b.motherMobile || '').trim() && !r.motherMobile) e.motherMobile = 'Enter a valid 10-digit mobile number.';
  if (!((r.fatherName && r.fatherMobile) || (r.motherName && r.motherMobile))) e.parent = 'Give at least one parent’s name with a valid mobile number.';
  if (r.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email)) e.email = 'Enter a valid email address.';
  if (!r.address) e.address = 'Enter the residential address.';
  if (!r.emergencyName) e.emergencyName = 'Enter the emergency contact’s name.';
  if (!r.emergencyMobile) e.emergencyMobile = 'Enter a valid 10-digit mobile number.';
  if (!r.emergencyRelation) e.emergencyRelation = 'Enter the relationship to your child.';
  if (b.agree !== true) e.agree = 'Please agree to the declaration.';
  if (!r.signedBy) e.signedBy = 'Type the parent or guardian’s name.';
  if (!r.place) e.place = 'Enter the place.';
  if (Object.keys(e).length) throw bad('Please correct the highlighted fields.', e);
  return r;
}

/* ---------- API ---------- */
const STATUSES = {
  admissions: ['New', 'Contacted', 'Approved', 'Joined', 'Rejected'],
  enquiries: ['New', 'Contacted', 'Closed']
};

async function createEnquiry(req) {
  const rec = parseEnquiry(await readJSON(req));
  const row = { id: newId(), createdAt: new Date().toISOString(), status: 'New', notes: '', ...rec };
  await db.insertEnquiry(row);
  const kind = { enquiry: 'Enquiry', visit: 'Campus visit request', demo: 'Demo class request' }[row.type];
  notify(`${kind}: ${row.name}, ${row.mobile}, ${row.programme}${row.date ? ', ' + row.date + ' ' + row.time : ''}`);
  // Await email so serverless runtimes (Vercel) do not freeze before SMTP finishes.
  // Record is already saved; email failure must not fail the API or re-insert.
  const mail = await emailService.sendEnquiryNotification(row);
  if (!mail.ok && !mail.skipped) console.error('Enquiry email not delivered:', mail.kind || mail.error);
  return { ok: true };
}

async function createAdmission(req) {
  const body = await readJSON(req);
  if (body.company) return { ok: true, regNo: 'BP-PENDING' }; // honeypot: pretend success to bots
  const rec = parseAdmission(body);

  // Same child + DOB + parent submitted twice within 10 minutes: return the first registration.
  const dup = await db.findDuplicateAdmission(rec);
  if (dup) return { ok: true, regNo: dup.regNo }; // no second email for duplicates

  const year = new Date().getFullYear();
  const row = {
    id: newId(),
    regNo: await db.nextRegNo(year),
    createdAt: new Date().toISOString(),
    status: 'New',
    notes: '',
    ...rec
  };
  await db.insertAdmission(row);
  notify(`New admission ${row.regNo}: ${row.childName} (${row.programme}, ${row.schedule}). Parent: ${row.fatherName || row.motherName} ${row.fatherMobile || row.motherMobile}`);
  // Await email so serverless runtimes (Vercel) do not freeze before SMTP finishes.
  // Record is already saved; email failure must not fail the API or re-insert.
  const mail = await emailService.sendAdmissionNotification(row);
  if (!mail.ok && !mail.skipped) console.error('Admission email not delivered:', mail.kind || mail.error);
  return { ok: true, regNo: row.regNo };
}

const csvCell = (v) => {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheet formula injection
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const COLUMNS = {
  admissions: ['regNo', 'createdAt', 'status', 'childName', 'dob', 'gender', 'joiningDate', 'programme', 'schedule', 'fatherName', 'fatherOccupation', 'fatherMobile', 'motherName', 'motherOccupation', 'motherMobile', 'email', 'address', 'emergencyName', 'emergencyMobile', 'emergencyRelation', 'medical', 'signedBy', 'place', 'notes'],
  enquiries: ['createdAt', 'status', 'type', 'name', 'mobile', 'programme', 'date', 'time', 'notes']
};
const toCsv = (kind, rows) =>
  '\ufeff' + [COLUMNS[kind].join(',')]
    .concat(rows.map((r) => COLUMNS[kind].map((c) => csvCell(r[c])).join(',')))
    .join('\r\n');

async function admin(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api','admin',...]
  const sub = parts.slice(2);

  if (req.method === 'GET' && sub[0] === 'data') {
    const [admissionRows, enquiryRows] = await Promise.all([
      db.listNewest('admissions'),
      db.listNewest('enquiries')
    ]);
    return json(res, 200, { ok: true, site: SITE, statuses: STATUSES, admissions: admissionRows, enquiries: enquiryRows });
  }
  if (req.method === 'GET' && sub[0] === 'export' && /^(admissions|enquiries)\.csv$/.test(sub[1] || '')) {
    const kind = sub[1].replace('.csv', '');
    const rows = await db.listNewest(kind);
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="brightpod-${kind}-${todayStr()}.csv"`,
      'Cache-Control': 'no-store'
    });
    return res.end(toCsv(kind, rows));
  }
  if ((sub[0] === 'admissions' || sub[0] === 'enquiries') && sub[1]) {
    const kind = sub[0];
    const row = await db.findById(kind, sub[1]);
    if (!row) throw bad('Not found', null, 404);
    if (req.method === 'PATCH') {
      const b = await readJSON(req);
      const patch = {};
      if (b.status !== undefined) {
        if (!STATUSES[kind].includes(b.status)) throw bad('Invalid status');
        patch.status = b.status;
      }
      if (b.notes !== undefined) patch.notes = clean(String(b.notes), 1000, true);
      const updated = await db.updateById(kind, sub[1], patch);
      return json(res, 200, { ok: true, row: updated || { ...row, ...patch } });
    }
    if (req.method === 'DELETE') {
      await db.deleteById(kind, sub[1]);
      return json(res, 200, { ok: true });
    }
  }
  throw bad('Not found', null, 404);
}

async function api(req, res, url) {
  const p = url.pathname;
  if (req.method === 'OPTIONS') {
    applyCorsHeaders(req, res);
    res.writeHead(204);
    return res.end();
  }

  if (p === '/api/health' && req.method === 'GET') {
    return json(res, 200, { ok: true, mongo: db.isReady() });
  }

  if (p === '/api/enquiries' || p === '/api/admissions') {
    if (req.method !== 'POST') throw bad('Method not allowed', null, 405);
    if (!db.isReady()) throw bad('Database is not available. Please try again shortly.', null, 503);
    if (limited('form:' + clientIp(req), 12, 15 * 60e3)) throw bad('Too many submissions. Please wait a few minutes or call us.', null, 429);
    return json(res, 200, p === '/api/enquiries' ? await createEnquiry(req) : await createAdmission(req));
  }

  if (p.startsWith('/api/admin/')) {
    if (!requireAdmin(req, res)) return;
    if (!db.isReady()) throw bad('Database is not available. Please try again shortly.', null, 503);
    return admin(req, res, url);
  }
  throw bad('Not found', null, 404);
}

/* ---------- HTTP plumbing ---------- */
function readJSON(req, limit = 65536) {
  return new Promise((resolve, reject) => {
    let size = 0, tooBig = false;
    const chunks = [];
    req.on('data', (d) => {
      size += d.length;
      if (size > limit) { tooBig = true; return; }
      chunks.push(d);
    });
    req.on('end', () => {
      if (tooBig) return reject(bad('Request too large', null, 413));
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('shape');
        resolve(v);
      } catch (e) { reject(bad('Invalid request', null, 400)); }
    });
    req.on('error', reject);
  });
}

function json(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function isAllowedOrigin(origin) {
  return Boolean(origin && ALLOWED_ORIGINS.includes(origin));
}

/** Reflect CORS headers for allowed browser origins (enquiry/admission/admin). */
function applyCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (!isAllowedOrigin(origin)) return false;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '86400');
  return true;
}

function securityHeaders(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  const connectSrc = "'self' " + ALLOWED_ORIGINS.filter((o) => o !== 'null').join(' ');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
    "font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src " + connectSrc + "; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  if (req.headers['x-forwarded-proto'] === 'https') res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  applyCorsHeaders(req, res);
}

const safeEq = (a, b) =>
  crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());

function requireAdmin(req, res) {
  if (!ADMIN_PASSWORD) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Admin area is disabled. Set ADMIN_PASSWORD in the .env file or the hosting environment, then restart.');
    return false;
  }
  const ip = clientIp(req);
  const hdr = req.headers.authorization || '';
  if (hdr.startsWith('Basic ')) {
    const decoded = Buffer.from(hdr.slice(6), 'base64').toString('utf8');
    const i = decoded.indexOf(':');
    const userOk = safeEq(decoded.slice(0, i), ADMIN_USER);
    const passOk = safeEq(decoded.slice(i + 1), ADMIN_PASSWORD);
    if (i >= 0 && userOk && passOk) return true;
  }
  if (limited('auth:' + ip, 15, 15 * 60e3)) {
    res.writeHead(429, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Too many attempts. Try again later.');
    return false;
  }
  res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="BrightPod admin", charset="UTF-8"', 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Sign in required.');
  return false;
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.pdf': 'application/pdf', '.woff2': 'font/woff2'
};
const gzipCache = new Map();

async function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch (e) { throw bad('Bad request'); }
  if (rel.includes('\0') || rel.split('/').some((s) => s.startsWith('.'))) throw bad('Not found', null, 404);
  let file = path.normalize(path.join(FRONTEND_DIR, rel));
  if (file !== FRONTEND_DIR && !file.startsWith(FRONTEND_DIR + path.sep)) throw bad('Forbidden', null, 403);
  let st;
  try {
    st = await fsp.stat(file);
    if (st.isDirectory()) { file = path.join(file, 'index.html'); st = await fsp.stat(file); }
  } catch (e) { throw bad('Page not found', null, 404); }

  const ext = path.extname(file).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const lastModified = st.mtime.toUTCString();
  const revalidate = ['.html', '.js', '.css'].includes(ext);
  const headers = {
    'Content-Type': type,
    'Last-Modified': lastModified,
    'Cache-Control': revalidate ? 'no-cache' : 'public, max-age=86400'
  };
  if (req.headers['if-modified-since'] && Date.parse(req.headers['if-modified-since']) >= Math.floor(st.mtimeMs / 1000) * 1000) {
    res.writeHead(304, headers);
    return res.end();
  }
  let body = await fsp.readFile(file);
  if (/^(text|application\/json|image\/svg)/.test(type) && body.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    const k = file + st.mtimeMs;
    if (!gzipCache.has(k)) gzipCache.set(k, zlib.gzipSync(body));
    body = gzipCache.get(k);
    headers['Content-Encoding'] = 'gzip';
    headers.Vary = 'Accept-Encoding';
  }
  headers['Content-Length'] = body.length;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

const server = http.createServer(async (req, res) => {
  try {
    securityHeaders(req, res);
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);

    if (!SERVE_FRONTEND) throw bad('Not found', null, 404);

    if (url.pathname === '/admin') { res.writeHead(301, { Location: '/admin/' }); return res.end(); }
    if (url.pathname.startsWith('/admin/') && !requireAdmin(req, res)) return;

    if (req.method === 'OPTIONS') {
      applyCorsHeaders(req, res);
      res.writeHead(204);
      return res.end();
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw bad('Method not allowed', null, 405);
    await serveStatic(req, res, url.pathname);
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    if (res.headersSent) return res.end();
    const wantsJson = (req.url || '').startsWith('/api/');
    if (wantsJson) {
      const out = { ok: false, error: status === 500 ? 'Something went wrong on our side. Please call us.' : e.message };
      if (e.fields) out.fields = e.fields;
      return json(res, status, out);
    }
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(status === 404 ? 'Page not found. Go to the home page: /' : e.message);
  }
});

async function start() {
  try {
    await db.connect(MONGODB_URI, env.MONGODB_DB || undefined);
    console.log('MongoDB connected');
  } catch (e) {
    console.error(e.message || e);
    process.exit(1);
  }

  server.listen(PORT, HOST, () => {
    console.log(`BrightPod API at http://localhost:${PORT}`);
    console.log(`Frontend folder: ${FRONTEND_DIR}` + (SERVE_FRONTEND ? ' (also served by this process)' : ' (API only)'));
    if (!ADMIN_PASSWORD) console.warn('WARNING: ADMIN_PASSWORD is not set, so /admin is disabled.');
    if (!emailService.isConfigured()) {
      console.warn('WARNING: SMTP is not fully configured; enquiry/admission emails will be skipped.');
    } else {
      console.log('Email notifications: enabled → ' + JSON.stringify(emailService.smtpSummary()));
    }
  });
}

function shutdown() {
  console.log('Shutting down…');
  server.close(() => {
    db.close().finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

start();
