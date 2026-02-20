const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
require('dotenv').config();

const app = express();
const port = Number(process.env.PORT || 3000);

const IG_USER_ID = process.env.IG_USER_ID || '';
const IG_ACCESS_TOKEN = process.env.IG_ACCESS_TOKEN || '';
const IG_USERNAME = process.env.IG_USERNAME || 'lasers_wuerzburg';
const IG_PROFILE_URL = process.env.IG_PROFILE_URL || `https://www.instagram.com/${IG_USERNAME}/`;

const CACHE_TTL_MS = 120000;
let cache = {
  expiresAt: 0,
  payload: null
};

const DATA_DIR = path.resolve(__dirname, 'data');
const USERS_FILE = path.resolve(DATA_DIR, 'users.json');
const SESSION_COOKIE = 'lasers_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14;
const sessions = new Map();

app.use(express.static(path.resolve(__dirname)));
app.use(express.json({ limit: '200kb' }));

function ensureDataStore() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(USERS_FILE)) {
    fs.writeFileSync(USERS_FILE, JSON.stringify({ users: [] }, null, 2), 'utf8');
  }
}

function readUsers() {
  ensureDataStore();
  try {
    const raw = fs.readFileSync(USERS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.users)) return [];
    return parsed.users;
  } catch (err) {
    return [];
  }
}

function writeUsers(users) {
  ensureDataStore();
  fs.writeFileSync(USERS_FILE, JSON.stringify({ users }, null, 2), 'utf8');
}

function parseCookies(req) {
  const cookieHeader = req.headers.cookie || '';
  const pairs = cookieHeader.split(';');
  const out = {};
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx < 0) continue;
    const key = pair.slice(0, idx).trim();
    const value = pair.slice(idx + 1).trim();
    if (!key) continue;
    out[key] = decodeURIComponent(value);
  }
  return out;
}

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function makePasswordRecord(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = hashPassword(password, salt);
  return `${salt}:${hash}`;
}

function verifyPassword(password, record) {
  if (!record || !record.includes(':')) return false;
  const [salt, expected] = record.split(':');
  if (!salt || !expected) return false;
  const actual = hashPassword(password, salt);
  const a = Buffer.from(actual, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sanitizeUser(user) {
  return {
    id: user.id,
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    createdAt: user.createdAt,
    orders: Array.isArray(user.orders) ? user.orders : []
  };
}

function setSessionCookie(res, token) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure}`
  );
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, {
    userId,
    expiresAt: Date.now() + SESSION_TTL_MS
  });
  return token;
}

function resolveSession(req) {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE];
  if (!token) return null;
  const record = sessions.get(token);
  if (!record) return null;
  if (record.expiresAt <= Date.now()) {
    sessions.delete(token);
    return null;
  }
  return { token, userId: record.userId };
}

function authUser(req) {
  const session = resolveSession(req);
  if (!session) return null;
  const users = readUsers();
  return users.find((u) => u.id === session.userId) || null;
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function buildUrl(pathPart, fields, limit) {
  const base = `https://graph.facebook.com/v23.0/${pathPart}`;
  const params = new URLSearchParams();
  params.set('fields', fields);
  if (typeof limit === 'number') {
    params.set('limit', String(limit));
  }
  params.set('access_token', IG_ACCESS_TOKEN);
  return `${base}?${params.toString()}`;
}

async function graphGet(url) {
  const response = await fetch(url);
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Graph API error ${response.status}: ${text}`);
  }
  return response.json();
}

function normalizeStoryItem(item, source) {
  if (!item || !item.media_url) return null;
  return {
    id: item.id || null,
    media_type: item.media_type || 'IMAGE',
    media_url: item.media_url,
    permalink: item.permalink || IG_PROFILE_URL,
    caption: item.caption || '',
    timestamp: item.timestamp || null,
    source
  };
}

async function loadStoryPayload() {
  if (!IG_USER_ID || !IG_ACCESS_TOKEN) {
    return {
      ok: false,
      configured: false,
      username: IG_USERNAME,
      profile_url: IG_PROFILE_URL,
      message: 'Instagram API ist noch nicht konfiguriert (IG_USER_ID / IG_ACCESS_TOKEN fehlen).'
    };
  }

  const storiesUrl = buildUrl(
    `${IG_USER_ID}/stories`,
    'id,media_type,media_url,permalink,timestamp,caption',
    5
  );
  const storiesData = await graphGet(storiesUrl);
  const stories = Array.isArray(storiesData.data) ? storiesData.data : [];
  if (stories.length > 0) {
    const newestStory = stories
      .slice()
      .sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0))[0];
    const story = normalizeStoryItem(newestStory, 'stories');
    if (story) {
      return {
        ok: true,
        configured: true,
        username: IG_USERNAME,
        profile_url: IG_PROFILE_URL,
        story
      };
    }
  }

  const mediaUrl = buildUrl(
    `${IG_USER_ID}/media`,
    'id,media_type,media_url,permalink,timestamp,caption',
    1
  );
  const mediaData = await graphGet(mediaUrl);
  const media = Array.isArray(mediaData.data) ? mediaData.data : [];
  const latestMedia = normalizeStoryItem(media[0], 'feed_fallback');
  if (latestMedia) {
    return {
      ok: true,
      configured: true,
      username: IG_USERNAME,
      profile_url: IG_PROFILE_URL,
      story: latestMedia
    };
  }

  return {
    ok: false,
    configured: true,
    username: IG_USERNAME,
    profile_url: IG_PROFILE_URL,
    message: 'Keine Story oder Feed-Inhalte gefunden.'
  };
}

app.get('/api/instagram/story', async (req, res) => {
  try {
    const now = Date.now();
    if (cache.payload && cache.expiresAt > now) {
      res.set('Cache-Control', 'public, max-age=60');
      res.json(cache.payload);
      return;
    }

    const payload = await loadStoryPayload();
    cache = {
      payload,
      expiresAt: now + CACHE_TTL_MS
    };
    res.set('Cache-Control', 'public, max-age=60');
    res.json(payload);
  } catch (err) {
    res.status(502).json({
      ok: false,
      configured: true,
      username: IG_USERNAME,
      profile_url: IG_PROFILE_URL,
      message: 'Instagram konnte aktuell nicht geladen werden.',
      error: String(err && err.message ? err.message : err)
    });
  }
});

app.post('/api/contact', (req, res) => {
  const body = req.body || {};
  const name = String(body.name || '').trim();
  const email = String(body.email || '').trim();
  const message = String(body.message || '').trim();

  if (!name || !email || !message) {
    res.status(400).json({
      ok: false,
      message: 'Bitte Name, E-Mail und Nachricht ausfüllen.'
    });
    return;
  }

  console.log('[CONTACT]', {
    at: new Date().toISOString(),
    name,
    email,
    message
  });

  res.json({
    ok: true,
    message: 'Nachricht erhalten.'
  });
});

app.post('/api/auth/register', (req, res) => {
  const body = req.body || {};
  const firstName = String(body.firstName || '').trim();
  const lastName = String(body.lastName || '').trim();
  const email = normalizeEmail(body.email);
  const password = String(body.password || '');

  if (!firstName || !lastName || !email || !password) {
    res.status(400).json({ ok: false, message: 'Bitte alle Felder ausfüllen.' });
    return;
  }
  if (!email.includes('@') || email.length > 160) {
    res.status(400).json({ ok: false, message: 'Bitte eine gültige E-Mail angeben.' });
    return;
  }
  if (password.length < 8) {
    res.status(400).json({ ok: false, message: 'Das Passwort muss mindestens 8 Zeichen lang sein.' });
    return;
  }

  const users = readUsers();
  const existing = users.find((u) => normalizeEmail(u.email) === email);
  if (existing) {
    res.status(409).json({ ok: false, message: 'Für diese E-Mail gibt es bereits ein Konto.' });
    return;
  }

  const user = {
    id: crypto.randomUUID(),
    firstName,
    lastName,
    email,
    passwordHash: makePasswordRecord(password),
    createdAt: new Date().toISOString(),
    orders: []
  };

  users.push(user);
  writeUsers(users);

  const token = createSession(user.id);
  setSessionCookie(res, token);
  res.json({ ok: true, user: sanitizeUser(user) });
});

app.post('/api/auth/login', (req, res) => {
  const body = req.body || {};
  const email = normalizeEmail(body.email);
  const password = String(body.password || '');

  if (!email || !password) {
    res.status(400).json({ ok: false, message: 'Bitte E-Mail und Passwort eingeben.' });
    return;
  }

  const users = readUsers();
  const user = users.find((u) => normalizeEmail(u.email) === email);
  if (!user || !verifyPassword(password, user.passwordHash)) {
    res.status(401).json({ ok: false, message: 'Anmeldedaten sind nicht korrekt.' });
    return;
  }

  const token = createSession(user.id);
  setSessionCookie(res, token);
  res.json({ ok: true, user: sanitizeUser(user) });
});

app.post('/api/auth/logout', (req, res) => {
  const session = resolveSession(req);
  if (session) {
    sessions.delete(session.token);
  }
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => {
  const user = authUser(req);
  if (!user) {
    res.status(401).json({ ok: false, message: 'Nicht angemeldet.' });
    return;
  }
  res.json({ ok: true, user: sanitizeUser(user) });
});

app.get('/api/auth/orders', (req, res) => {
  const user = authUser(req);
  if (!user) {
    res.status(401).json({ ok: false, message: 'Nicht angemeldet.' });
    return;
  }
  const orders = Array.isArray(user.orders) ? user.orders : [];
  res.json({ ok: true, orders });
});

app.get('*', (req, res) => {
  res.sendFile(path.resolve(__dirname, 'index.html'));
});

app.listen(port, () => {
  console.log(`LASERS website running on http://localhost:${port}`);
});
