'use strict';
/*
 * CRM бильярдного клуба «Абрамов»
 * Node.js + Express + SQLite. Один процесс, одна папка с данными (DATA_DIR).
 */
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const { DatabaseSync } = require('node:sqlite'); // встроенная в Node.js база, без внешних модулей
const bcrypt = require('bcryptjs');
const QRCode = require('qrcode');
const cookieSession = require('cookie-session');
const rateLimit = require('express-rate-limit');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

// Секрет для cookie: из переменной окружения или сгенерированный и сохранённый в папке данных
let SESSION_SECRET = process.env.SESSION_SECRET;
if (!SESSION_SECRET) {
  const f = path.join(DATA_DIR, '.secret');
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'));
  SESSION_SECRET = fs.readFileSync(f, 'utf8').trim();
}

// ---------- База данных ----------
const db = new DatabaseSync(path.join(DATA_DIR, 'crm.sqlite'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
// Транзакция: всё или ничего
db.transaction = fn => () => {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
};

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  login TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','owner')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS clients (
  id INTEGER PRIMARY KEY,
  last_name TEXT NOT NULL,
  first_name TEXT NOT NULL,
  phone TEXT UNIQUE NOT NULL,
  birth_date TEXT,
  status_mode TEXT NOT NULL DEFAULT 'auto' CHECK (status_mode IN ('auto','regular','new')),
  preferred_time TEXT NOT NULL DEFAULT '',
  play_mode TEXT NOT NULL DEFAULT '' ,
  comment TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'admin',
  consent_at TEXT,
  consent_ip TEXT,
  consent_version TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS visits (
  id INTEGER PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  visit_date TEXT NOT NULL,
  company_size INTEGER NOT NULL DEFAULT 1,
  discount_percent INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_visits_client ON visits(client_id, visit_date);
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  author TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  user TEXT, action TEXT, details TEXT
);
`);

if (!db.prepare("SELECT 1 FROM pragma_table_info('clients') WHERE name='ads_consent'").get())
  db.exec('ALTER TABLE clients ADD COLUMN ads_consent INTEGER NOT NULL DEFAULT 0');

if (!db.prepare("SELECT 1 FROM pragma_table_info('clients') WHERE name='card_no'").get()) {
  db.exec('ALTER TABLE clients ADD COLUMN card_no INTEGER');
  db.exec('UPDATE clients SET card_no = id WHERE card_no IS NULL');
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_clients_card ON clients(card_no)');
{ // счётчик номеров никогда не бывает меньше уже выданных
  const r = db.prepare("SELECT value FROM settings WHERE key='card_counter'").get();
  const m = db.prepare('SELECT COALESCE(MAX(card_no),0) m FROM clients').get().m;
  if (!r || Number(JSON.parse(r.value)) < m)
    db.prepare("INSERT INTO settings(key,value) VALUES('card_counter',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(m));
}

// Постоянный номер карты: только растёт, удалённые номера не переиспользуются
function nextCardNo() {
  const row = db.prepare("SELECT value FROM settings WHERE key='card_counter'").get();
  const maxNow = db.prepare('SELECT COALESCE(MAX(card_no),0) m FROM clients').get().m;
  const n = Math.max(row ? Number(JSON.parse(row.value)) : 0, maxNow) + 1;
  db.prepare("INSERT INTO settings(key,value) VALUES('card_counter',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(n));
  return n;
}
const cardStr = n => n == null ? '' : String(n).padStart(4, '0');

const DEFAULT_SETTINGS = {
  club_name: 'Бильярдный клуб «Абрамов»',
  operator_name: '',      // ИП/ООО — оператор персональных данных
  operator_inn: '',
  operator_address: '',
  operator_contact: '',   // телефон/email для отзыва согласия
  public_url: '',         // адрес сайта на Timeweb, напр. https://crm.abramov-club.ru
  reg_discount_percent: 5,
  reg_discount_mode: 'first', // first — на первый визит, permanent — постоянная
  regular_threshold: 3,       // с какого визита клиент «постоянный»
  tiers_confirmed: false,
  tiers: [
    { visits: 5, percent: 5, name: 'Серебряная' },
    { visits: 10, percent: 10, name: 'Золотая' },
    { visits: 20, percent: 15, name: 'Платиновая' },
  ],
  sleeping_days: 30,
  consent_version: '1',
};
function getSettings() {
  const s = { ...DEFAULT_SETTINGS };
  for (const r of db.prepare('SELECT key, value FROM settings').all()) {
    try { s[r.key] = JSON.parse(r.value); } catch { /* skip */ }
  }
  return s;
}
function saveSettings(patch) {
  const up = db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  db.transaction(() => { for (const [k, v] of Object.entries(patch)) up.run(k, JSON.stringify(v)); })();
}

// ---------- Вспомогательные ----------
function normPhone(p) {
  let d = String(p || '').replace(/\D/g, '');
  if (d.length === 10) d = '7' + d;
  if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1);
  return /^7\d{10}$/.test(d) ? d : null;
}
function localDate(d = new Date()) {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 10);
}
function clean(s, max = 200) { return String(s ?? '').trim().slice(0, max); }
function validDate(s) {
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return undefined;
  const d = new Date(s + 'T00:00:00');
  return isNaN(d) ? undefined : s;
}
const TIME_OPTIONS = ['Утро', 'День', 'Вечер', 'Ночь', 'Будни', 'Выходные'];
function cleanTimes(v) {
  const arr = Array.isArray(v) ? v : String(v || '').split(',');
  return arr.map(x => x.trim()).filter(x => TIME_OPTIONS.includes(x)).join(',');
}
function audit(req, action, details) {
  db.prepare('INSERT INTO audit(user, action, details) VALUES(?,?,?)')
    .run(req.session?.user?.name || 'гость', action, details ? JSON.stringify(details) : null);
}

// Расчёт статуса и скидки клиента
function enrich(c, s = getSettings()) {
  const visits = c.visit_count || 0;
  const tiers = [...(s.tiers || [])].sort((a, b) => a.visits - b.visits);
  let tier = null, next = null;
  for (const t of tiers) { if (visits >= t.visits) tier = t; else if (!next) next = t; }
  const regular = c.status_mode === 'regular' || (c.status_mode === 'auto' && visits >= s.regular_threshold);
  const regApplies = c.consent_at && (s.reg_discount_mode === 'permanent' || visits === 0);
  const regPct = regApplies ? Number(s.reg_discount_percent) || 0 : 0;
  const tierPct = tier ? Number(tier.percent) || 0 : 0;
  const discount = Math.max(regPct, tierPct);
  return {
    ...c,
    card: cardStr(c.card_no),
    is_regular: regular,
    tier_name: tier ? tier.name : null,
    tier_percent: tierPct,
    next_tier: next ? { name: next.name, percent: next.percent, left: next.visits - visits } : null,
    discount_percent: discount,
    discount_reason: discount === 0 ? '' : (tierPct >= regPct ? `карта «${tier.name}»` : 'за регистрацию'),
  };
}

const CLIENT_SELECT = `
SELECT c.*,
  (SELECT COUNT(*) FROM visits v WHERE v.client_id=c.id) AS visit_count,
  (SELECT MAX(visit_date) FROM visits v WHERE v.client_id=c.id) AS last_visit,
  (SELECT COUNT(*) FROM notes n WHERE n.client_id=c.id) AS note_count
FROM clients c`;

// ---------- Приложение ----------
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '200kb' }));
app.use(cookieSession({
  name: 'abr_sess', secret: SESSION_SECRET, httpOnly: true, sameSite: 'lax',
  secure: process.env.COOKIE_SECURE === '1', maxAge: 12 * 60 * 60 * 1000,
}));
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  next();
});

function auth(role) {
  return (req, res, next) => {
    const u = req.session?.user;
    if (!u) return res.status(401).json({ error: 'Нужно войти' });
    const fresh = db.prepare('SELECT id, login, name, role, active FROM users WHERE id=?').get(u.id);
    if (!fresh || !fresh.active) { req.session = null; return res.status(401).json({ error: 'Доступ закрыт' }); }
    req.session.user = { id: fresh.id, login: fresh.login, name: fresh.name, role: fresh.role };
    if (role === 'owner' && fresh.role !== 'owner') return res.status(403).json({ error: 'Только для руководства' });
    next();
  };
}

// --- Вход / первый запуск ---
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });

app.get('/api/session', (req, res) => {
  const needsSetup = db.prepare('SELECT COUNT(*) n FROM users').get().n === 0;
  res.json({ user: req.session?.user || null, needsSetup });
});
app.post('/api/setup', loginLimiter, (req, res) => {
  if (db.prepare('SELECT COUNT(*) n FROM users').get().n > 0) return res.status(400).json({ error: 'Уже настроено' });
  const login = clean(req.body.login, 40).toLowerCase(), name = clean(req.body.name, 80), pw = String(req.body.password || '');
  if (!login || !name || pw.length < 8) return res.status(400).json({ error: 'Заполните все поля, пароль не короче 8 символов' });
  const info = db.prepare('INSERT INTO users(login,name,password_hash,role) VALUES(?,?,?,?)').run(login, name, bcrypt.hashSync(pw, 10), 'owner');
  req.session.user = { id: info.lastInsertRowid, login, name, role: 'owner' };
  audit(req, 'Первый запуск', { login });
  res.json({ ok: true });
});
app.post('/api/login', loginLimiter, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE login=? AND active=1').get(clean(req.body.login, 40).toLowerCase());
  if (!u || !bcrypt.compareSync(String(req.body.password || ''), u.password_hash))
    return res.status(401).json({ error: 'Неверный логин или пароль' });
  req.session.user = { id: u.id, login: u.login, name: u.name, role: u.role };
  audit(req, 'Вход', null);
  res.json({ ok: true });
});
app.post('/api/logout', (req, res) => { req.session = null; res.json({ ok: true }); });

// --- Клиенты ---
app.get('/api/clients', auth(), (req, res) => {
  const s = getSettings();
  const q = clean(req.query.q, 100).toLowerCase();
  let rows = db.prepare(CLIENT_SELECT + ' ORDER BY c.last_name COLLATE NOCASE, c.first_name').all().map(c => enrich(c, s));
  if (q) {
    const digits = q.replace(/\D/g, '');
    const cardQ = /^\s*(№|#|n)?\s*\d{1,6}\s*$/i.test(q) ? parseInt(digits, 10) : null;
    rows = rows.filter(c => c.card_no === cardQ || (c.last_name + ' ' + c.first_name + ' ' + c.first_name + ' ' + c.last_name).toLowerCase().includes(q)
      || (digits.length >= 3 && c.phone.includes(digits)) || c.comment.toLowerCase().includes(q));
  }
  const f = req.query.filter;
  const today = new Date();
  if (f === 'regular') rows = rows.filter(c => c.is_regular);
  if (f === 'new') rows = rows.filter(c => !c.is_regular);
  if (f === 'company') rows = rows.filter(c => c.play_mode === 'company');
  if (f === 'solo') rows = rows.filter(c => c.play_mode === 'solo');
  if (f === 'sleeping') rows = rows.filter(c => {
    if (!c.last_visit) return true;
    return (today - new Date(c.last_visit)) / 864e5 >= s.sleeping_days;
  });
  if (f === 'birthday') rows = rows.filter(c => daysToBirthday(c.birth_date) !== null && daysToBirthday(c.birth_date) <= 14)
    .sort((a, b) => daysToBirthday(a.birth_date) - daysToBirthday(b.birth_date));
  if (q) { const cq = parseInt(q.replace(/\D/g, ''), 10); rows.sort((a, b) => (b.card_no === cq) - (a.card_no === cq)); }
  const sort = req.query.sort;
  if (sort === 'last_visit') rows.sort((a, b) => String(b.last_visit || '').localeCompare(String(a.last_visit || '')));
  if (sort === 'visits') rows.sort((a, b) => b.visit_count - a.visit_count);
  if (sort === 'created') rows.sort((a, b) => b.created_at.localeCompare(a.created_at));
  res.json(rows);
});

function daysToBirthday(bd) {
  if (!bd) return null;
  const [, m, d] = bd.split('-').map(Number);
  const now = new Date(); now.setHours(0, 0, 0, 0);
  let next = new Date(now.getFullYear(), m - 1, d);
  if (next < now) next = new Date(now.getFullYear() + 1, m - 1, d);
  return Math.round((next - now) / 864e5);
}

function readClientBody(b, partial = false) {
  const out = {};
  const err = (m) => { throw Object.assign(new Error(m), { status: 400 }); };
  if (!partial || 'last_name' in b) { out.last_name = clean(b.last_name, 60); if (!out.last_name) err('Укажите фамилию'); }
  if (!partial || 'first_name' in b) { out.first_name = clean(b.first_name, 60); if (!out.first_name) err('Укажите имя'); }
  if (!partial || 'phone' in b) { out.phone = normPhone(b.phone); if (!out.phone) err('Телефон в формате +7XXXXXXXXXX'); }
  if ('birth_date' in b) { const d = validDate(b.birth_date); if (d === undefined) err('Неверная дата рождения'); out.birth_date = d; }
  if ('status_mode' in b) { if (!['auto', 'regular', 'new'].includes(b.status_mode)) err('Неверный статус'); out.status_mode = b.status_mode; }
  if ('preferred_time' in b) out.preferred_time = cleanTimes(b.preferred_time);
  if ('play_mode' in b) { if (!['', 'solo', 'company'].includes(b.play_mode)) err('Неверное значение'); out.play_mode = b.play_mode; }
  if ('comment' in b) out.comment = clean(b.comment, 5000);
  return out;
}

app.get('/api/clients/:id', auth(), (req, res) => {
  const c = db.prepare(CLIENT_SELECT + ' WHERE c.id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Не найден' });
  c.visits = db.prepare('SELECT * FROM visits WHERE client_id=? ORDER BY visit_date DESC, id DESC').all(c.id);
  c.notes = db.prepare('SELECT * FROM notes WHERE client_id=? ORDER BY id DESC').all(c.id);
  res.json(enrich(c));
});

app.post('/api/clients', auth(), (req, res) => {
  try {
    const d = readClientBody(req.body);
    const dup = db.prepare('SELECT id FROM clients WHERE phone=?').get(d.phone);
    if (dup) return res.status(409).json({ error: 'Клиент с таким телефоном уже есть', id: dup.id });
    if (req.body.consent_paper) { d.consent_at = new Date().toLocaleString('sv-SE'); d.consent_version = 'бумажное'; }
    let info;
    db.transaction(() => {
    d.card_no = nextCardNo();
    const cols = Object.keys(d);
    info = db.prepare(`INSERT INTO clients(${cols.join(',')}, source) VALUES(${cols.map(() => '?').join(',')}, 'admin')`).run(...cols.map(k => d[k]));
    })();
    audit(req, 'Создан клиент', { id: info.lastInsertRowid, phone: d.phone });
    res.json({ id: info.lastInsertRowid, card: cardStr(d.card_no) });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

app.put('/api/clients/:id', auth(), (req, res) => {
  try {
    const d = readClientBody(req.body, true);
    if (d.phone) {
      const dup = db.prepare('SELECT id FROM clients WHERE phone=? AND id<>?').get(d.phone, req.params.id);
      if (dup) return res.status(409).json({ error: 'Этот телефон уже у другого клиента' });
    }
    const cols = Object.keys(d);
    if (!cols.length) return res.json({ ok: true });
    const r = db.prepare(`UPDATE clients SET ${cols.map(k => k + '=?').join(',')}, updated_at=datetime('now','localtime') WHERE id=?`)
      .run(...cols.map(k => d[k]), req.params.id);
    if (!r.changes) return res.status(404).json({ error: 'Не найден' });
    audit(req, 'Изменён клиент', { id: +req.params.id, fields: cols });
    res.json({ ok: true });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

app.delete('/api/clients/:id', auth('owner'), (req, res) => {
  const c = db.prepare('SELECT phone FROM clients WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Не найден' });
  db.prepare('DELETE FROM clients WHERE id=?').run(req.params.id);
  audit(req, 'Удалён клиент (по запросу/отзыв согласия)', { id: +req.params.id });
  res.json({ ok: true });
});

// --- Визиты ---
app.post('/api/clients/:id/visits', auth(), (req, res) => {
  const c = db.prepare(CLIENT_SELECT + ' WHERE c.id=?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Не найден' });
  const date = validDate(req.body.visit_date) || localDate();
  const size = Math.max(1, Math.min(50, parseInt(req.body.company_size, 10) || 1));
  const disc = enrich(c).discount_percent; // скидка, действовавшая на момент визита
  db.prepare('INSERT INTO visits(client_id, visit_date, company_size, discount_percent, note, created_by) VALUES(?,?,?,?,?,?)')
    .run(c.id, date, size, disc, clean(req.body.note, 500), req.session.user.name);
  db.prepare("UPDATE clients SET play_mode=?, updated_at=datetime('now','localtime') WHERE id=?").run(size >= 2 ? 'company' : 'solo', c.id);
  audit(req, 'Визит', { id: c.id, date, size });
  const after = enrich(db.prepare(CLIENT_SELECT + ' WHERE c.id=?').get(c.id));
  res.json({ ok: true, applied_discount: disc, client: after });
});
app.delete('/api/visits/:id', auth(), (req, res) => {
  const r = db.prepare('DELETE FROM visits WHERE id=?').run(req.params.id);
  audit(req, 'Удалён визит', { id: +req.params.id });
  res.json({ ok: !!r.changes });
});

app.get('/api/visits', auth(), (req, res) => {
  res.json(db.prepare(`SELECT v.*, c.card_no, c.last_name, c.first_name, c.phone FROM visits v
    JOIN clients c ON c.id=v.client_id ORDER BY v.visit_date DESC, v.id DESC`).all()
    .map(v => ({ ...v, card: cardStr(v.card_no) })));
});

// --- Заметки (проработка клиента) ---
app.post('/api/clients/:id/notes', auth(), (req, res) => {
  const t = clean(req.body.text, 3000);
  if (!t) return res.status(400).json({ error: 'Пустая заметка' });
  if (!db.prepare('SELECT 1 FROM clients WHERE id=?').get(req.params.id)) return res.status(404).json({ error: 'Не найден' });
  db.prepare('INSERT INTO notes(client_id, text, author) VALUES(?,?,?)').run(req.params.id, t, req.session.user.name);
  res.json({ ok: true });
});
app.delete('/api/notes/:id', auth(), (req, res) => {
  db.prepare('DELETE FROM notes WHERE id=?').run(req.params.id);
  res.json({ ok: true });
});

// --- Сводка ---
app.get('/api/dashboard', auth(), (req, res) => {
  const s = getSettings();
  const all = db.prepare(CLIENT_SELECT).all().map(c => enrich(c, s));
  const month = localDate().slice(0, 7);
  const today = new Date();
  const birthdays = all.filter(c => { const d = daysToBirthday(c.birth_date); return d !== null && d <= 7; })
    .map(c => ({ id: c.id, name: c.last_name + ' ' + c.first_name, phone: c.phone, birth_date: c.birth_date, days: daysToBirthday(c.birth_date) }))
    .sort((a, b) => a.days - b.days);
  const sleeping = all.filter(c => c.last_visit && (today - new Date(c.last_visit)) / 864e5 >= s.sleeping_days).length;
  const out = {
    total: all.length,
    regular: all.filter(c => c.is_regular).length,
    new_this_month: all.filter(c => c.created_at.startsWith(month)).length,
    via_qr: all.filter(c => c.source !== 'admin').length,
    visits_this_month: db.prepare("SELECT COUNT(*) n FROM visits WHERE substr(visit_date,1,7)=?").get(month).n,
    visits_today: db.prepare("SELECT COUNT(*) n FROM visits WHERE visit_date=date('now','localtime')").get().n,
    company_share: all.length ? Math.round(100 * all.filter(c => c.play_mode === 'company').length / all.length) : 0,
    sleeping,
    birthdays,
    tiers: (s.tiers || []).map(t => ({ ...t, count: all.filter(c => c.tier_name === t.name).length })),
    tiers_confirmed: s.tiers_confirmed,
    recent: all.filter(c => c.source !== 'admin').sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 5)
      .map(c => ({ id: c.id, name: c.last_name + ' ' + c.first_name, created_at: c.created_at, source: c.source })),
  };
  if (req.session.user.role === 'owner') {
    const byMonth = db.prepare(`SELECT substr(visit_date,1,7) m, COUNT(*) n FROM visits
      WHERE visit_date >= date('now','localtime','-11 months','start of month') GROUP BY m ORDER BY m`).all();
    out.visits_by_month = byMonth;
  }
  res.json(out);
});

// --- Настройки ---
app.get('/api/settings', auth(), (req, res) => res.json({ ...getSettings(), time_options: TIME_OPTIONS }));
app.put('/api/settings', auth('owner'), (req, res) => {
  const b = req.body, patch = {};
  for (const k of ['club_name', 'operator_name', 'operator_inn', 'operator_address', 'operator_contact', 'public_url'])
    if (k in b) patch[k] = clean(b[k], 300);
  if ('public_url' in patch) patch.public_url = patch.public_url.replace(/\/+$/, '');
  if ('reg_discount_percent' in b) patch.reg_discount_percent = Math.max(0, Math.min(100, Number(b.reg_discount_percent) || 0));
  if ('reg_discount_mode' in b) patch.reg_discount_mode = b.reg_discount_mode === 'permanent' ? 'permanent' : 'first';
  if ('regular_threshold' in b) patch.regular_threshold = Math.max(1, parseInt(b.regular_threshold, 10) || 3);
  if ('sleeping_days' in b) patch.sleeping_days = Math.max(7, parseInt(b.sleeping_days, 10) || 30);
  if ('tiers' in b && Array.isArray(b.tiers)) {
    patch.tiers = b.tiers.map(t => ({
      visits: Math.max(1, parseInt(t.visits, 10) || 1),
      percent: Math.max(0, Math.min(100, Number(t.percent) || 0)),
      name: clean(t.name, 40) || 'Карта',
    })).sort((a, b2) => a.visits - b2.visits).slice(0, 10);
    patch.tiers_confirmed = true;
  }
  const old = getSettings();
  // Если меняются реквизиты оператора — новая версия согласия
  if (['operator_name', 'operator_inn', 'operator_address'].some(k => k in patch && patch[k] !== old[k]))
    patch.consent_version = String((parseInt(old.consent_version, 10) || 1) + 1);
  saveSettings(patch);
  audit(req, 'Настройки', Object.keys(patch));
  res.json(getSettings());
});

// --- Сотрудники ---
app.get('/api/users', auth('owner'), (req, res) =>
  res.json(db.prepare('SELECT id, login, name, role, active, created_at FROM users ORDER BY id').all()));
app.post('/api/users', auth('owner'), (req, res) => {
  const login = clean(req.body.login, 40).toLowerCase(), name = clean(req.body.name, 80), pw = String(req.body.password || '');
  const role = req.body.role === 'owner' ? 'owner' : 'admin';
  if (!/^[a-z0-9._-]{3,40}$/.test(login)) return res.status(400).json({ error: 'Логин: латиница/цифры, от 3 символов' });
  if (!name || pw.length < 8) return res.status(400).json({ error: 'Укажите имя и пароль от 8 символов' });
  try {
    db.prepare('INSERT INTO users(login,name,password_hash,role) VALUES(?,?,?,?)').run(login, name, bcrypt.hashSync(pw, 10), role);
  } catch { return res.status(409).json({ error: 'Такой логин уже есть' }); }
  audit(req, 'Добавлен сотрудник', { login, role });
  res.json({ ok: true });
});
app.put('/api/users/:id', auth('owner'), (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!u) return res.status(404).json({ error: 'Не найден' });
  const owners = db.prepare("SELECT COUNT(*) n FROM users WHERE role='owner' AND active=1").get().n;
  if (u.role === 'owner' && owners <= 1 && (req.body.active === false || req.body.role === 'admin'))
    return res.status(400).json({ error: 'Нельзя отключить последнего руководителя' });
  if ('active' in req.body) db.prepare('UPDATE users SET active=? WHERE id=?').run(req.body.active ? 1 : 0, u.id);
  if (req.body.role) db.prepare('UPDATE users SET role=? WHERE id=?').run(req.body.role === 'owner' ? 'owner' : 'admin', u.id);
  if (req.body.password) {
    if (String(req.body.password).length < 8) return res.status(400).json({ error: 'Пароль от 8 символов' });
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(String(req.body.password), 10), u.id);
  }
  audit(req, 'Изменён сотрудник', { login: u.login });
  res.json({ ok: true });
});

app.get('/api/audit', auth('owner'), (req, res) =>
  res.json(db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 300').all()));

// --- Экспорт в Excel (CSV) ---
app.get('/api/export.csv', auth('owner'), (req, res) => {
  const s = getSettings();
  const rows = db.prepare(CLIENT_SELECT + ' ORDER BY c.card_no').all().map(c => enrich(c, s));
  const esc = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const head = ['№ карты', 'Фамилия', 'Имя', 'Телефон', 'Дата рождения', 'Статус', 'Визитов', 'Последний визит', 'Предпочтительное время',
    'Один/компания', 'Карта', 'Скидка %', 'Комментарий', 'Источник', 'Согласие на ПД', 'Согласие на рассылку', 'Создан'];
  const lines = [head.map(esc).join(';')].concat(rows.map(c => [
    c.card, c.last_name, c.first_name, '+' + c.phone, c.birth_date, c.is_regular ? 'Постоянный' : 'Новый', c.visit_count, c.last_visit,
    c.preferred_time, c.play_mode === 'company' ? 'Компания' : c.play_mode === 'solo' ? 'Один' : '', c.tier_name || '', c.discount_percent,
    c.comment, c.source === 'admin' ? 'Администратор' : 'QR: ' + c.source, c.consent_at || '', c.ads_consent ? 'да' : 'нет', c.created_at,
  ].map(esc).join(';')));
  audit(req, 'Экспорт базы', { count: rows.length });
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="abramov-clients-${localDate()}.csv"`);
  res.send('﻿' + lines.join('\r\n'));
});

// --- Резервная копия базы ---
app.get('/api/backup', auth('owner'), async (req, res) => {
  const f = path.join(DATA_DIR, `backup-${Date.now()}.sqlite`);
  db.prepare('VACUUM INTO ?').run(f);
  audit(req, 'Резервная копия', null);
  res.download(f, `abramov-crm-${localDate()}.sqlite`, () => fs.unlink(f, () => {}));
});

// ---------- Публичная часть (QR) ----------
function publicBase(req) {
  const s = getSettings();
  return s.public_url || `${req.protocol}://${req.get('host')}`;
}
app.get('/api/public/info', (req, res) => {
  const s = getSettings();
  res.json({
    club_name: s.club_name, reg_discount_percent: s.reg_discount_percent, reg_discount_mode: s.reg_discount_mode,
    operator_name: s.operator_name, operator_inn: s.operator_inn, operator_address: s.operator_address,
    operator_contact: s.operator_contact, consent_version: s.consent_version, time_options: TIME_OPTIONS,
  });
});
const regLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 15, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Слишком много попыток, попробуйте позже' } });
app.post('/api/public/register', regLimiter, (req, res) => {
  const b = req.body || {};
  if (b.website) return res.json({ ok: true }); // ловушка для ботов
  if (b.consent !== true) return res.status(400).json({ error: 'Нужно согласие на обработку персональных данных' });
  let d;
  try { d = readClientBody({ last_name: b.last_name, first_name: b.first_name, phone: b.phone, birth_date: b.birth_date || null,
    preferred_time: b.preferred_time, play_mode: b.play_mode || '' }); d.ads_consent = b.ads_consent === true ? 1 : 0; }
  catch (e) { return res.status(400).json({ error: e.message }); }
  const s = getSettings();
  const src = ['bar', 'reception'].includes(b.src) ? b.src : 'qr';
  const consent = { consent_at: new Date().toLocaleString('sv-SE'), consent_ip: req.ip, consent_version: s.consent_version };
  const existing = db.prepare('SELECT id FROM clients WHERE phone=?').get(d.phone);
  if (existing) {
    // Уже в базе: обновляем согласие и пустые поля, ничего не затираем
    const c = db.prepare('SELECT * FROM clients WHERE id=?').get(existing.id);
    db.prepare(`UPDATE clients SET consent_at=?, consent_ip=?, consent_version=?,
      birth_date=COALESCE(birth_date, ?), preferred_time=CASE WHEN preferred_time='' THEN ? ELSE preferred_time END,
      play_mode=CASE WHEN play_mode='' THEN ? ELSE play_mode END, ads_consent=?, updated_at=datetime('now','localtime') WHERE id=?`)
      .run(consent.consent_at, consent.consent_ip, consent.consent_version, d.birth_date, d.preferred_time, d.play_mode, d.ads_consent, c.id);
    audit(req, 'Повторная регистрация по QR', { id: c.id });
    return res.json({ ok: true, existing: true, first_name: c.first_name, card: cardStr(c.card_no) });
  }
  const all = { ...d, ...consent, source: src };
  db.transaction(() => {
    all.card_no = nextCardNo();
    const cols = Object.keys(all);
    db.prepare(`INSERT INTO clients(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`).run(...cols.map(k => all[k]));
  })();
  audit(req, 'Регистрация по QR', { src });
  res.json({ ok: true, existing: false, first_name: d.first_name, card: cardStr(all.card_no), discount: s.reg_discount_percent, mode: s.reg_discount_mode });
});

app.get('/api/qr.svg', auth(), async (req, res) => {
  const src = ['bar', 'reception'].includes(req.query.src) ? req.query.src : 'qr';
  const url = `${publicBase(req)}/r?src=${src}`;
  const svg = await QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 1,
    color: { dark: '#000000', light: '#ffffff' } });
  res.set('Content-Type', 'image/svg+xml').send(svg);
});
app.get('/api/qr-url', auth(), (req, res) => res.json({ base: publicBase(req) }));

// Короткий адрес для QR
app.get('/r', (req, res) => res.sendFile(path.join(__dirname, 'public', 'register.html')));

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => console.log(`CRM «Абрамов» запущена: http://localhost:${PORT}`));
