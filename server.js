'use strict';
/*
 * CRM бильярдного клуба «Абрамов»
 * Node.js + Express + PostgreSQL (Timeweb Cloud) или SQLite-файл для локального запуска.
 */
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const QRCode = require('qrcode');
const cookieSession = require('cookie-session');
const rateLimit = require('express-rate-limit');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const DB = require('./db');
const SMS = require('./sms');
let db; // открывается в main()

function nowLocal() { return new Date().toLocaleString('sv-SE'); }

// Постоянный номер карты: атомарный счётчик, удалённые номера не переиспользуются
async function nextCardNo(q) {
  const r = await q.run("UPDATE counters SET value = value + 1 WHERE name='card' RETURNING value");
  return r.rows[0].value;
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
  tiers: null, // см. CLUB_TIERS
  sleeping_days: 30,
  consent_version: '1',
};
// Клубные карты: «Бронза» выдаётся сразу при регистрации, дальше — по числу визитов
const CLUB_TIERS = [
  { visits: 0, percent: 3, name: 'Бронза', style: 'chalk' },
  { visits: 5, percent: 5, name: 'Серебро', style: 'wood' },
  { visits: 10, percent: 7, name: 'Золото', style: 'felt' },
  { visits: 20, percent: 10, name: 'Рубин', style: 'duplet' },
  { visits: 40, percent: 15, name: 'Абрамов Платина', style: 'master' },
];
DEFAULT_SETTINGS.tiers = CLUB_TIERS;
const CARD_STYLES = ['chalk', 'wood', 'felt', 'duplet', 'master'];
let SETTINGS_CACHE = null;
async function loadSettings() {
  const s = { ...DEFAULT_SETTINGS };
  for (const r of await db.all('SELECT key, value FROM settings')) {
    try { s[r.key] = JSON.parse(r.value); } catch { /* skip */ }
  }
  SETTINGS_CACHE = s;
  return s;
}
function getSettings() { return { ...SETTINGS_CACHE }; }
async function saveSettings(patch) {
  await db.tx(async q => {
    for (const [k, v] of Object.entries(patch))
      await q.run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', [k, JSON.stringify(v)]);
  });
  await loadSettings();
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
function toId(v) { const n = parseInt(v, 10); return Number.isSafeInteger(n) && n > 0 ? n : null; }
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
  db.run('INSERT INTO audit("user", action, details) VALUES(?,?,?)',
    [req.session?.user?.name || 'гость', action, details ? JSON.stringify(details) : null])
    .catch(e => console.error('[audit]', e.message));
}

// Расчёт статуса и скидки клиента
const LK_SECRET_FIELDS = ['lk_password_hash', 'lk_code_hash', 'lk_code_expires', 'lk_code_tries'];
function enrich(c, s = getSettings()) {
  c = { ...c, has_cabinet: !!c.lk_password_hash };
  for (const k of LK_SECRET_FIELDS) delete c[k];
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
    tier_style: tier ? tier.style || null : null,
    tier_percent: tierPct,
    next_tier: next ? { name: next.name, percent: next.percent, style: next.style || null, left: next.visits - visits } : null,
    discount_percent: discount,
    discount_reason: discount === 0 ? '' : (tierPct >= regPct ? `карта «${tier.name}»` : 'за регистрацию'),
  };
}

// Отправка SMS с записью в журнал sms_log
async function sendSms(kind, phone, text, ref = {}) {
  try {
    const r = await SMS.send(phone, text);
    await db.run('INSERT INTO sms_log(kind, client_id, campaign_id, phone, text, ok, sms_id, status, cost) VALUES(?,?,?,?,?,1,?,?,?)',
      [kind, ref.client_id ?? null, ref.campaign_id ?? null, phone, text, r.id == null ? null : String(r.id), r.status, r.cost]);
    return r;
  } catch (e) {
    await db.run('INSERT INTO sms_log(kind, client_id, campaign_id, phone, text, ok, error) VALUES(?,?,?,?,?,0,?)',
      [kind, ref.client_id ?? null, ref.campaign_id ?? null, phone, text, e.message.slice(0, 300)]).catch(() => {});
    throw e;
  }
}
const lkCodeText = code => `${code} — код для входа в личный кабинет клуба «Абрамов». Никому его не сообщайте.`;

const CLIENT_SELECT = `
SELECT c.*,
  (SELECT COUNT(*) FROM visits v WHERE v.client_id=c.id) AS visit_count,
  (SELECT MAX(visit_date) FROM visits v WHERE v.client_id=c.id) AS last_visit,
  (SELECT COUNT(*) FROM notes n WHERE n.client_id=c.id) AS note_count
FROM clients c`;

// ---------- Приложение ----------
async function sessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const r = await db.get("SELECT value FROM meta WHERE key='session_secret'");
  if (r) return r.value;
  const v = crypto.randomBytes(32).toString('hex');
  await db.run("INSERT INTO meta(key,value) VALUES('session_secret',?) ON CONFLICT(key) DO NOTHING", [v]);
  return (await db.get("SELECT value FROM meta WHERE key='session_secret'")).value;
}

async function main() {
db = await DB.open(DATA_DIR);
await loadSettings();
await db.run("UPDATE campaigns SET status='interrupted' WHERE status='sending'");
// Однократно: перейти на клубные карты «Мел → Кий → Сукно → Дуплет → Мастер» (согласовано руководством)
if (!(await db.get("SELECT 1 AS ok FROM meta WHERE key='tiers_v2'"))) {
  await saveSettings({ tiers: CLUB_TIERS, tiers_confirmed: true });
  await db.run("INSERT INTO meta(key,value) VALUES('tiers_v2','1') ON CONFLICT(key) DO NOTHING");
  await db.run('INSERT INTO audit("user", action, details) VALUES(?,?,?)', ['система', 'Тарифы карт: Бронза 3%, Серебро 5%, Золото 7%, Рубин 10%, Абрамов Платина 15%', null]);
}
// Однократно: переименовать карты первой версии (проценты, визиты и дизайн не трогаем)
if (!(await db.get("SELECT 1 AS ok FROM meta WHERE key='tiers_v3'"))) {
  const ren = { 'Мел': 'Бронза', 'Кий': 'Серебро', 'Сукно': 'Золото', 'Дуплет': 'Рубин', 'Мастер': 'Абрамов Платина' };
  const cur = getSettings().tiers || [];
  if (cur.some(t => ren[t.name])) {
    await saveSettings({ tiers: cur.map(t => ({ ...t, name: ren[t.name] || t.name })) });
    await db.run('INSERT INTO audit("user", action, details) VALUES(?,?,?)', ['система', 'Карты переименованы: Бронза, Серебро, Золото, Рубин, Абрамов Платина', null]);
  }
  await db.run("INSERT INTO meta(key,value) VALUES('tiers_v3','1') ON CONFLICT(key) DO NOTHING");
}
const SESSION_SECRET = await sessionSecret();
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
// Старый технический адрес Timeweb (*.twc1.net) → основной домен. Старые QR-коды и ссылки
// ведут на ту же страницу нового адреса: /r?src=bar → https://bk-abramov.ru/r?src=bar
const MAIN_URL = (process.env.MAIN_URL || 'https://bk-abramov.ru').replace(/\/+$/, '');
const OLD_HOST = /\.twc1\.net$/i;
app.use((req, res, next) => {
  if ((req.method === 'GET' || req.method === 'HEAD') && OLD_HOST.test(req.hostname || '')) {
    return res.redirect(301, MAIN_URL + req.originalUrl);
  }
  next();
});
app.use(express.json({ limit: '200kb' }));
// Две независимые сессии: сотрудники (CRM) и гости (личный кабинет, публичные формы)
const staffSession = cookieSession({
  name: 'abr_sess', secret: SESSION_SECRET, httpOnly: true, sameSite: 'lax',
  secure: process.env.COOKIE_SECURE === '1', maxAge: 12 * 60 * 60 * 1000,
});
const guestSession = cookieSession({
  name: 'abr_guest', secret: SESSION_SECRET + ':guest', httpOnly: true, sameSite: 'lax',
  secure: process.env.COOKIE_SECURE === '1', maxAge: 30 * 24 * 60 * 60 * 1000,
});
app.use((req, res, next) =>
  (req.path.startsWith('/api/me') || req.path.startsWith('/api/public/') ? guestSession : staffSession)(req, res, next));
app.use(async (req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  next();
});

function auth(role) {
  return async (req, res, next) => {
    const u = req.session?.user;
    if (!u) return res.status(401).json({ error: 'Нужно войти' });
    const fresh = await db.get('SELECT id, login, name, role, active FROM users WHERE id=?', [u.id]);
    if (!fresh || !fresh.active) { req.session = null; return res.status(401).json({ error: 'Доступ закрыт' }); }
    req.session.user = { id: fresh.id, login: fresh.login, name: fresh.name, role: fresh.role };
    if (role === 'owner' && fresh.role !== 'owner') return res.status(403).json({ error: 'Только для руководства' });
    next();
  };
}

// --- Вход / первый запуск ---
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });

app.get('/api/session', async (req, res) => {
  const needsSetup = (await db.get('SELECT COUNT(*) AS n FROM users')).n === 0;
  res.json({ user: req.session?.user || null, needsSetup });
});
app.post('/api/setup', loginLimiter, async (req, res) => {
  if ((await db.get('SELECT COUNT(*) AS n FROM users')).n > 0) return res.status(400).json({ error: 'Уже настроено' });
  const login = clean(req.body.login, 40).toLowerCase(), name = clean(req.body.name, 80), pw = String(req.body.password || '');
  if (!login || !name || pw.length < 8) return res.status(400).json({ error: 'Заполните все поля, пароль не короче 8 символов' });
  const info = await db.get('INSERT INTO users(login,name,password_hash,role) VALUES(?,?,?,?) RETURNING id', [login, name, bcrypt.hashSync(pw, 10), 'owner']);
  req.session.user = { id: info.id, login, name, role: 'owner' };
  audit(req, 'Первый запуск', { login });
  res.json({ ok: true });
});
app.post('/api/login', loginLimiter, async (req, res) => {
  const u = await db.get('SELECT * FROM users WHERE login=? AND active=1', [clean(req.body.login, 40).toLowerCase()]);
  if (!u || !bcrypt.compareSync(String(req.body.password || ''), u.password_hash))
    return res.status(401).json({ error: 'Неверный логин или пароль' });
  req.session.user = { id: u.id, login: u.login, name: u.name, role: u.role };
  audit(req, 'Вход', null);
  res.json({ ok: true });
});
app.post('/api/logout', async (req, res) => { req.session = null; res.json({ ok: true }); });

// --- Клиенты ---
app.get('/api/clients', auth(), async (req, res) => {
  const s = getSettings();
  const q = clean(req.query.q, 100).toLowerCase();
  let rows = (await db.all(CLIENT_SELECT)).map(c => enrich(c, s))
    .sort((a, b) => a.last_name.localeCompare(b.last_name, 'ru', { sensitivity: 'base' }) || a.first_name.localeCompare(b.first_name, 'ru'));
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

app.get('/api/clients/:id', auth(), async (req, res) => {
  const id = toId(req.params.id); if (!id) return res.status(404).json({ error: 'Не найден' });
  const c = await db.get(CLIENT_SELECT + ' WHERE c.id=?', [id]);
  if (!c) return res.status(404).json({ error: 'Не найден' });
  c.visits = await db.all('SELECT * FROM visits WHERE client_id=? ORDER BY visit_date DESC, id DESC', [c.id]);
  c.notes = await db.all('SELECT * FROM notes WHERE client_id=? ORDER BY id DESC', [c.id]);
  res.json(enrich(c));
});

app.post('/api/clients', auth(), async (req, res) => {
  try {
    const d = readClientBody(req.body);
    const dup = await db.get('SELECT id FROM clients WHERE phone=?', [d.phone]);
    if (dup) return res.status(409).json({ error: 'Клиент с таким телефоном уже есть', id: dup.id });
    if (req.body.consent_paper) { d.consent_at = new Date().toLocaleString('sv-SE'); d.consent_version = 'бумажное'; }
    const info = await db.tx(async q => {
      d.card_no = await nextCardNo(q);
      const cols = Object.keys(d);
      return q.get(`INSERT INTO clients(${cols.join(',')}, source) VALUES(${cols.map(() => '?').join(',')}, 'admin') RETURNING id`, cols.map(k => d[k]));
    });
    audit(req, 'Создан клиент', { id: info.id, phone: d.phone });
    res.json({ id: info.id, card: cardStr(d.card_no) });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

app.put('/api/clients/:id', auth(), async (req, res) => {
  try {
    const d = readClientBody(req.body, true);
    if (d.phone) {
      const dup = await db.get('SELECT id FROM clients WHERE phone=? AND id<>?', [d.phone, toId(req.params.id)]);
      if (dup) return res.status(409).json({ error: 'Этот телефон уже у другого клиента' });
    }
    const cols = Object.keys(d);
    if (!cols.length) return res.json({ ok: true });
    const r = await db.run(`UPDATE clients SET ${cols.map(k => k + '=?').join(',')}, updated_at=? WHERE id=?`,
      [...cols.map(k => d[k]), nowLocal(), toId(req.params.id)]);
    if (!r.changes) return res.status(404).json({ error: 'Не найден' });
    audit(req, 'Изменён клиент', { id: +req.params.id, fields: cols });
    res.json({ ok: true });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

app.delete('/api/clients/:id', auth('owner'), async (req, res) => {
  const c = await db.get('SELECT phone FROM clients WHERE id=?', [toId(req.params.id)]);
  if (!c) return res.status(404).json({ error: 'Не найден' });
  await db.run('DELETE FROM clients WHERE id=?', [toId(req.params.id)]);
  audit(req, 'Удалён клиент (по запросу/отзыв согласия)', { id: +req.params.id });
  res.json({ ok: true });
});

// --- Визиты ---
app.post('/api/clients/:id/visits', auth(), async (req, res) => {
  const c = await db.get(CLIENT_SELECT + ' WHERE c.id=?', [toId(req.params.id)]);
  if (!c) return res.status(404).json({ error: 'Не найден' });
  const date = validDate(req.body.visit_date) || localDate();
  const size = Math.max(1, Math.min(50, parseInt(req.body.company_size, 10) || 1));
  const disc = enrich(c).discount_percent; // скидка, действовавшая на момент визита
  await db.tx(async q => {
    await q.run('INSERT INTO visits(client_id, visit_date, company_size, discount_percent, note, created_by) VALUES(?,?,?,?,?,?)',
      [c.id, date, size, disc, clean(req.body.note, 500), req.session.user.name]);
    await q.run('UPDATE clients SET play_mode=?, updated_at=? WHERE id=?', [size >= 2 ? 'company' : 'solo', nowLocal(), c.id]);
  });
  audit(req, 'Визит', { id: c.id, date, size });
  const after = enrich(await db.get(CLIENT_SELECT + ' WHERE c.id=?', [c.id]));
  res.json({ ok: true, applied_discount: disc, client: after });
});
app.delete('/api/visits/:id', auth(), async (req, res) => {
  const r = await db.run('DELETE FROM visits WHERE id=?', [toId(req.params.id)]);
  audit(req, 'Удалён визит', { id: +req.params.id });
  res.json({ ok: !!r.changes });
});

app.get('/api/visits', auth(), async (req, res) => {
  res.json((await db.all(`SELECT v.*, c.card_no, c.last_name, c.first_name, c.phone FROM visits v
    JOIN clients c ON c.id=v.client_id ORDER BY v.visit_date DESC, v.id DESC`))
    .map(v => ({ ...v, card: cardStr(v.card_no) })));
});

// --- Заметки (проработка клиента) ---
app.post('/api/clients/:id/notes', auth(), async (req, res) => {
  const t = clean(req.body.text, 3000);
  if (!t) return res.status(400).json({ error: 'Пустая заметка' });
  const cid = toId(req.params.id);
  if (!cid || !(await db.get('SELECT 1 AS ok FROM clients WHERE id=?', [cid]))) return res.status(404).json({ error: 'Не найден' });
  await db.run('INSERT INTO notes(client_id, text, author) VALUES(?,?,?)', [cid, t, req.session.user.name]);
  res.json({ ok: true });
});
app.delete('/api/notes/:id', auth(), async (req, res) => {
  await db.run('DELETE FROM notes WHERE id=?', [toId(req.params.id)]);
  res.json({ ok: true });
});

// --- Сводка ---
app.get('/api/dashboard', auth(), async (req, res) => {
  const s = getSettings();
  const all = (await db.all(CLIENT_SELECT)).map(c => enrich(c, s));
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
    visits_this_month: (await db.get('SELECT COUNT(*) AS n FROM visits WHERE visit_date >= ? AND visit_date <= ?', [month + '-01', month + '-31'])).n,
    visits_today: (await db.get('SELECT COUNT(*) AS n FROM visits WHERE visit_date=?', [localDate()])).n,
    company_share: all.length ? Math.round(100 * all.filter(c => c.play_mode === 'company').length / all.length) : 0,
    sleeping,
    birthdays,
    tiers: (s.tiers || []).map(t => ({ ...t, count: all.filter(c => c.tier_name === t.name).length })),
    tiers_confirmed: s.tiers_confirmed,
    recent: all.filter(c => c.source !== 'admin').sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 5)
      .map(c => ({ id: c.id, name: c.last_name + ' ' + c.first_name, created_at: c.created_at, source: c.source })),
  };
  if (req.session.user.role === 'owner') {
    const d0 = new Date(); d0.setDate(1); d0.setMonth(d0.getMonth() - 11);
    const from = localDate(d0).slice(0, 7) + '-01';
    const counts = {};
    for (const v of await db.all('SELECT visit_date FROM visits WHERE visit_date >= ?', [from])) {
      const m = v.visit_date.slice(0, 7); counts[m] = (counts[m] || 0) + 1;
    }
    out.visits_by_month = Object.keys(counts).sort().map(m => ({ m, n: counts[m] }));
  }
  res.json(out);
});

// --- Настройки ---
app.get('/api/settings', auth(), (req, res) => res.json({ ...getSettings(), time_options: TIME_OPTIONS, sms_enabled: SMS.enabled() }));
app.put('/api/settings', auth('owner'), async (req, res) => {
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
      visits: Math.max(0, parseInt(t.visits, 10) || 0),
      percent: Math.max(0, Math.min(100, Number(t.percent) || 0)),
      name: clean(t.name, 40) || 'Карта',
      style: CARD_STYLES.includes(t.style) ? t.style : 'chalk',
    })).sort((a, b2) => a.visits - b2.visits).slice(0, 10);
    patch.tiers_confirmed = true;
  }
  const old = getSettings();
  // Если меняются реквизиты оператора — новая версия согласия
  if (['operator_name', 'operator_inn', 'operator_address'].some(k => k in patch && patch[k] !== old[k]))
    patch.consent_version = String((parseInt(old.consent_version, 10) || 1) + 1);
  await saveSettings(patch);
  audit(req, 'Настройки', Object.keys(patch));
  res.json(getSettings());
});

// --- Сотрудники ---
app.get('/api/users', auth('owner'), async (req, res) =>
  res.json(await db.all('SELECT id, login, name, role, active, created_at FROM users ORDER BY id')));
app.post('/api/users', auth('owner'), async (req, res) => {
  const login = clean(req.body.login, 40).toLowerCase(), name = clean(req.body.name, 80), pw = String(req.body.password || '');
  const role = req.body.role === 'owner' ? 'owner' : 'admin';
  if (!/^[a-z0-9._-]{3,40}$/.test(login)) return res.status(400).json({ error: 'Логин: латиница/цифры, от 3 символов' });
  if (!name || pw.length < 8) return res.status(400).json({ error: 'Укажите имя и пароль от 8 символов' });
  try {
    await db.run('INSERT INTO users(login,name,password_hash,role) VALUES(?,?,?,?)', [login, name, bcrypt.hashSync(pw, 10), role]);
  } catch { return res.status(409).json({ error: 'Такой логин уже есть' }); }
  audit(req, 'Добавлен сотрудник', { login, role });
  res.json({ ok: true });
});
app.put('/api/users/:id', auth('owner'), async (req, res) => {
  const u = await db.get('SELECT * FROM users WHERE id=?', [toId(req.params.id)]);
  if (!u) return res.status(404).json({ error: 'Не найден' });
  const owners = (await db.get("SELECT COUNT(*) AS n FROM users WHERE role='owner' AND active=1")).n;
  if (u.role === 'owner' && owners <= 1 && (req.body.active === false || req.body.role === 'admin'))
    return res.status(400).json({ error: 'Нельзя отключить последнего руководителя' });
  if (req.body.password && String(req.body.password).length < 8) return res.status(400).json({ error: 'Пароль от 8 символов' });
  if ('active' in req.body) await db.run('UPDATE users SET active=? WHERE id=?', [req.body.active ? 1 : 0, u.id]);
  if (req.body.role) await db.run('UPDATE users SET role=? WHERE id=?', [req.body.role === 'owner' ? 'owner' : 'admin', u.id]);
  if (req.body.password) await db.run('UPDATE users SET password_hash=? WHERE id=?', [bcrypt.hashSync(String(req.body.password), 10), u.id]);
  audit(req, 'Изменён сотрудник', { login: u.login });
  res.json({ ok: true });
});

app.get('/api/audit', auth('owner'), async (req, res) =>
  res.json(await db.all('SELECT * FROM audit ORDER BY id DESC LIMIT 300')));

// --- Экспорт в Excel (CSV) ---
app.get('/api/export.csv', auth('owner'), async (req, res) => {
  const s = getSettings();
  const rows = (await db.all(CLIENT_SELECT + ' ORDER BY c.card_no')).map(c => enrich(c, s));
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
  // Полная копия всех таблиц в JSON (подходит и для PostgreSQL, и для SQLite)
  const dump = { app: 'abramov-crm', created_at: nowLocal(), tables: {} };
  for (const t of DB.TABLES) dump.tables[t] = t === 'meta' ? [] : await db.all(`SELECT * FROM ${t}`);
  audit(req, 'Резервная копия', null);
  res.set('Content-Type', 'application/json; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="abramov-crm-${localDate()}.json"`);
  res.send(JSON.stringify(dump, null, 1));
});

// ---------- Публичная часть (QR) ----------
function publicBase(req) {
  const s = getSettings();
  return s.public_url || `${req.protocol}://${req.get('host')}`;
}
app.get('/api/public/info', async (req, res) => {
  const s = getSettings();
  res.json({
    club_name: s.club_name, reg_discount_percent: s.reg_discount_percent, reg_discount_mode: s.reg_discount_mode,
    operator_name: s.operator_name, operator_inn: s.operator_inn, operator_address: s.operator_address,
    operator_contact: s.operator_contact, consent_version: s.consent_version, time_options: TIME_OPTIONS,
  });
});
const regLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 15, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Слишком много попыток, попробуйте позже' } });
app.post('/api/public/register', regLimiter, async (req, res) => {
  const b = req.body || {};
  if (b.website) return res.json({ ok: true }); // ловушка для ботов
  if (b.consent !== true) return res.status(400).json({ error: 'Нужно согласие на обработку персональных данных' });
  let d;
  try { d = readClientBody({ last_name: b.last_name, first_name: b.first_name, phone: b.phone, birth_date: b.birth_date || null,
    preferred_time: b.preferred_time, play_mode: b.play_mode || '' }); d.ads_consent = b.ads_consent === true ? 1 : 0; }
  catch (e) { return res.status(400).json({ error: e.message }); }
  const lkPw = b.lk_password ? String(b.lk_password) : '';
  if (lkPw && (lkPw.length < 6 || lkPw.length > 100)) return res.status(400).json({ error: 'Пароль для личного кабинета — от 6 символов' });
  const s = getSettings();
  const src = ['bar', 'reception'].includes(b.src) ? b.src : 'qr';
  const consent = { consent_at: new Date().toLocaleString('sv-SE'), consent_ip: req.ip, consent_version: s.consent_version };
  const c = await db.get('SELECT * FROM clients WHERE phone=?', [d.phone]);
  if (c) {
    // Уже в базе: обновляем согласие и пустые поля, ничего не затираем
    await db.run(`UPDATE clients SET consent_at=?, consent_ip=?, consent_version=?,
      birth_date=COALESCE(birth_date, ?), preferred_time=CASE WHEN preferred_time='' THEN ? ELSE preferred_time END,
      play_mode=CASE WHEN play_mode='' THEN ? ELSE play_mode END, ads_consent=?, updated_at=? WHERE id=?`,
      [consent.consent_at, consent.consent_ip, consent.consent_version, d.birth_date, d.preferred_time, d.play_mode, d.ads_consent, nowLocal(), c.id]);
    audit(req, 'Повторная регистрация по QR', { id: c.id });
    // Пароль от кабинета по чужому телефону не задаём — только через код от администратора
    return res.json({ ok: true, existing: true, first_name: c.first_name, card: cardStr(c.card_no), has_cabinet: !!c.lk_password_hash });
  }
  const all = { ...d, ...consent, source: src };
  if (lkPw) all.lk_password_hash = bcrypt.hashSync(lkPw, 10);
  try {
    await db.tx(async q => {
      all.card_no = await nextCardNo(q);
      const cols = Object.keys(all);
      all.id = (await q.get(`INSERT INTO clients(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')}) RETURNING id`, cols.map(k => all[k]))).id;
    });
  } catch (e) { // одновременная регистрация с тем же телефоном
    if (await db.get('SELECT id FROM clients WHERE phone=?', [d.phone])) return res.json({ ok: true, existing: true, first_name: d.first_name });
    throw e;
  }
  audit(req, 'Регистрация по QR', { src });
  if (lkPw) guestLogin(req, all, all.lk_password_hash);
  res.json({ ok: true, existing: false, cabinet: !!lkPw, first_name: d.first_name, card: cardStr(all.card_no), discount: s.reg_discount_percent, mode: s.reg_discount_mode });
});

// ---------- Личный кабинет гостя ----------
const LK_CODE_TTL_H = 24;
const hashCode = code => crypto.createHash('sha256').update(SESSION_SECRET + ':' + code).digest('hex');
const DUMMY_HASH = bcrypt.hashSync('dummy-password', 10);
const guestLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 15, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Слишком много попыток, попробуйте через 15 минут' } });
const guestAudit = (req, c, action, details) =>
  db.run('INSERT INTO audit("user", action, details) VALUES(?,?,?)',
    [`гость №${cardStr(c.card_no)}`, action, details ? JSON.stringify(details) : null]).catch(e => console.error('[audit]', e.message));

// Сотрудник выдаёт гостю одноразовый код для первого входа / восстановления пароля
app.post('/api/clients/:id/cabinet-code', auth(), async (req, res) => {
  const c = await db.get('SELECT id, card_no, phone, consent_at FROM clients WHERE id=?', [toId(req.params.id)]);
  if (!c) return res.status(404).json({ error: 'Не найден' });
  if (!c.consent_at) return res.status(400).json({ error: 'Сначала нужно согласие клиента на обработку ПД' });
  const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
  const expires = new Date(Date.now() + LK_CODE_TTL_H * 3600e3).toLocaleString('sv-SE');
  await db.run('UPDATE clients SET lk_code_hash=?, lk_code_expires=?, lk_code_tries=0 WHERE id=?', [hashCode(code), expires, c.id]);
  if (req.body?.send_sms) {
    try { await sendSms('code', c.phone, lkCodeText(code) + ' ' + publicBase(req) + '/lk', { client_id: c.id }); }
    catch (e) { return res.status(502).json({ error: e.message }); }
    audit(req, 'Код входа в личный кабинет отправлен по SMS', { id: c.id });
    return res.json({ sent: true, expires });
  }
  audit(req, 'Выдан код входа в личный кабинет', { id: c.id });
  res.json({ code, expires, url: publicBase(req) + '/lk' });
});
// Закрыть доступ в кабинет (сбросить пароль)
app.delete('/api/clients/:id/cabinet', auth(), async (req, res) => {
  const r = await db.run('UPDATE clients SET lk_password_hash=NULL, lk_code_hash=NULL, lk_code_expires=NULL WHERE id=?', [toId(req.params.id)]);
  if (!r.changes) return res.status(404).json({ error: 'Не найден' });
  audit(req, 'Сброшен доступ в личный кабинет', { id: +req.params.id });
  res.json({ ok: true });
});

function guestAuth() {
  return async (req, res, next) => {
    const g = req.session?.guest;
    if (!g) return res.status(401).json({ error: 'Нужно войти' });
    const c = await db.get(CLIENT_SELECT + ' WHERE c.id=?', [g.id]);
    if (!c || !c.lk_password_hash || g.pw !== c.lk_password_hash.slice(-12)) {
      req.session = null; return res.status(401).json({ error: 'Нужно войти' });
    }
    req.client = c;
    next();
  };
}
// В сессию кладём «отпечаток» пароля: после смены/сброса пароля старые сессии перестают работать
const guestLogin = (req, c, hash) => { req.session.guest = { id: c.id, pw: hash.slice(-12) }; };

app.post('/api/me/login', guestLimiter, async (req, res) => {
  const phone = normPhone(req.body.phone);
  const c = phone ? await db.get('SELECT id, card_no, lk_password_hash FROM clients WHERE phone=?', [phone]) : null;
  const ok = bcrypt.compareSync(String(req.body.password || ''), c?.lk_password_hash || DUMMY_HASH);
  if (!c || !c.lk_password_hash || !ok) return res.status(401).json({ error: 'Неверный телефон или пароль' });
  guestLogin(req, c, c.lk_password_hash);
  await db.run('UPDATE clients SET lk_last_login=? WHERE id=?', [nowLocal(), c.id]);
  res.json({ ok: true });
});
app.post('/api/me/activate', guestLimiter, async (req, res) => {
  const phone = normPhone(req.body.phone), code = String(req.body.code || '').replace(/\D/g, ''), pw = String(req.body.password || '');
  if (pw.length < 6 || pw.length > 100) return res.status(400).json({ error: 'Пароль — от 6 символов' });
  const c = phone ? await db.get('SELECT id, card_no, lk_code_hash, lk_code_expires, lk_code_tries FROM clients WHERE phone=?', [phone]) : null;
  const bad = () => res.status(400).json({ error: 'Неверный или устаревший код. Попросите у администратора новый.' });
  if (!c || !c.lk_code_hash || code.length !== 6) return bad();
  if (c.lk_code_expires < nowLocal() || c.lk_code_tries >= 5) {
    await db.run('UPDATE clients SET lk_code_hash=NULL WHERE id=?', [c.id]); return bad();
  }
  const a = Buffer.from(hashCode(code)), b = Buffer.from(c.lk_code_hash);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    await db.run('UPDATE clients SET lk_code_tries=lk_code_tries+1 WHERE id=?', [c.id]); return bad();
  }
  const hash = bcrypt.hashSync(pw, 10);
  await db.run('UPDATE clients SET lk_password_hash=?, lk_code_hash=NULL, lk_code_expires=NULL, lk_code_tries=0, lk_last_login=? WHERE id=?',
    [hash, nowLocal(), c.id]);
  guestLogin(req, c, hash);
  guestAudit(req, c, 'Личный кабинет: пароль установлен', null);
  res.json({ ok: true });
});
// Гость сам запрашивает код по SMS (первый вход / забыл пароль)
const smsCodeLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Слишком много запросов кода, попробуйте через час' } });
app.post('/api/me/sms-code', smsCodeLimiter, async (req, res) => {
  if (!SMS.enabled()) return res.status(400).json({ error: 'Отправка SMS не подключена — попросите код у администратора' });
  const phone = normPhone(req.body.phone);
  if (!phone) return res.status(400).json({ error: 'Проверьте номер телефона' });
  // Ответ одинаковый, есть номер в базе или нет — чтобы по нему нельзя было проверять чужие телефоны
  const reply = { ok: true, message: 'Если этот номер есть в базе клуба, на него придёт SMS с кодом' };
  const c = await db.get('SELECT id, card_no, consent_at FROM clients WHERE phone=?', [phone]);
  if (!c || !c.consent_at) return res.json(reply);
  const since = new Date(Date.now() - 60e3).toLocaleString('sv-SE'), day = new Date(Date.now() - 864e5).toLocaleString('sv-SE');
  const recent = await db.get("SELECT SUM(CASE WHEN at > ? THEN 1 ELSE 0 END) AS m, COUNT(*) AS d FROM sms_log WHERE phone=? AND kind='code' AND at > ?", [since, phone, day]);
  if (recent.m > 0) return res.status(429).json({ error: 'Код уже отправлен, новый можно запросить через минуту' });
  if (recent.d >= 5) return res.json(reply);
  const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
  const expires = new Date(Date.now() + 10 * 60e3).toLocaleString('sv-SE'); // код из SMS живёт 10 минут
  await db.run('UPDATE clients SET lk_code_hash=?, lk_code_expires=?, lk_code_tries=0 WHERE id=?', [hashCode(code), expires, c.id]);
  try { await sendSms('code', phone, lkCodeText(code), { client_id: c.id }); }
  catch (e) { console.error('[sms]', e.message); return res.status(502).json({ error: 'Не удалось отправить SMS, попробуйте позже или обратитесь к администратору' }); }
  guestAudit(req, c, 'Личный кабинет: код отправлен по SMS', null);
  res.json(reply);
});
app.get('/api/me/options', (req, res) => res.json({ sms: SMS.enabled() }));
app.post('/api/me/logout', (req, res) => { req.session = null; res.json({ ok: true }); });

app.get('/api/me', guestAuth(), async (req, res) => {
  const s = getSettings();
  const c = enrich(req.client, s);
  const visits = await db.all('SELECT visit_date, company_size, discount_percent FROM visits WHERE client_id=? ORDER BY visit_date DESC, id DESC', [c.id]);
  res.json({
    card: c.card, last_name: c.last_name, first_name: c.first_name, phone: c.phone, birth_date: c.birth_date,
    preferred_time: c.preferred_time, play_mode: c.play_mode, ads_consent: !!c.ads_consent, consent_at: c.consent_at,
    created_at: c.created_at, visit_count: c.visit_count, last_visit: c.last_visit, is_regular: c.is_regular,
    tier_name: c.tier_name, tier_style: c.tier_style, tier_percent: c.tier_percent, next_tier: c.next_tier,
    discount_percent: c.discount_percent, discount_reason: c.discount_reason, visits,
    club: { name: s.club_name, contact: s.operator_contact, time_options: TIME_OPTIONS,
      tiers: [...(s.tiers || [])].sort((a, b) => a.visits - b.visits), reg_discount_percent: s.reg_discount_percent,
      reg_discount_mode: s.reg_discount_mode },
  });
});
app.put('/api/me', guestAuth(), async (req, res) => {
  const b = req.body || {}, c = req.client;
  let d;
  try {
    // Телефон — это логин, его меняет только администратор
    const allowed = {};
    for (const k of ['last_name', 'first_name', 'birth_date', 'preferred_time', 'play_mode']) if (k in b) allowed[k] = b[k];
    d = readClientBody(allowed, true);
  } catch (e) { return res.status(400).json({ error: e.message }); }
  if ('ads_consent' in b) d.ads_consent = b.ads_consent === true ? 1 : 0;
  const cols = Object.keys(d);
  if (cols.length) await db.run(`UPDATE clients SET ${cols.map(k => k + '=?').join(',')}, updated_at=? WHERE id=?`, [...cols.map(k => d[k]), nowLocal(), c.id]);
  guestAudit(req, c, 'Личный кабинет: изменён профиль', { fields: cols });
  res.json({ ok: true });
});
app.post('/api/me/password', guestAuth(), guestLimiter, async (req, res) => {
  const c = req.client, pw = String(req.body.new_password || '');
  if (!bcrypt.compareSync(String(req.body.old_password || ''), c.lk_password_hash)) return res.status(400).json({ error: 'Текущий пароль указан неверно' });
  if (pw.length < 6 || pw.length > 100) return res.status(400).json({ error: 'Новый пароль — от 6 символов' });
  const hash = bcrypt.hashSync(pw, 10);
  await db.run('UPDATE clients SET lk_password_hash=? WHERE id=?', [hash, c.id]);
  guestLogin(req, c, hash);
  guestAudit(req, c, 'Личный кабинет: смена пароля', null);
  res.json({ ok: true });
});
// Отзыв согласия на обработку ПД (152-ФЗ, ст. 9) — данные удаляются
app.post('/api/me/delete', guestAuth(), guestLimiter, async (req, res) => {
  const c = req.client;
  if (!bcrypt.compareSync(String(req.body.password || ''), c.lk_password_hash)) return res.status(400).json({ error: 'Пароль указан неверно' });
  await db.run('DELETE FROM clients WHERE id=?', [c.id]);
  guestAudit(req, c, 'Личный кабинет: отзыв согласия, данные удалены', { id: c.id });
  req.session = null;
  res.json({ ok: true });
});

// ---------- SMS-рассылки (только руководство) ----------
const SEGMENTS = {
  all: 'Все, кто согласился на рассылку',
  regular: 'Постоянные гости',
  new: 'Новые гости',
  sleeping: 'Давно не были',
  birthday: 'День рождения в ближайшие 7 дней',
  no_visits: 'Зарегистрировались, но ещё не приходили',
};
async function segmentClients(seg) {
  const s = getSettings(), today = new Date();
  let rows = (await db.all(CLIENT_SELECT + ' WHERE c.ads_consent=1 AND c.consent_at IS NOT NULL')).map(c => enrich(c, s));
  if (seg === 'regular') rows = rows.filter(c => c.is_regular);
  else if (seg === 'new') rows = rows.filter(c => !c.is_regular);
  else if (seg === 'sleeping') rows = rows.filter(c => c.last_visit && (today - new Date(c.last_visit)) / 864e5 >= s.sleeping_days);
  else if (seg === 'birthday') rows = rows.filter(c => { const d = daysToBirthday(c.birth_date); return d !== null && d <= 7; });
  else if (seg === 'no_visits') rows = rows.filter(c => !c.visit_count);
  else if (seg?.startsWith('tier:')) rows = rows.filter(c => c.tier_name === seg.slice(5));
  else if (seg !== 'all') return null;
  return rows;
}
const fillTemplate = (t, c) => t.replace(/\{имя\}/gi, c.first_name).replace(/\{карта\}/gi, c.card).replace(/\{скидка\}/gi, c.discount_percent + '%');

app.get('/api/sms', auth('owner'), async (req, res) => {
  const cfg = SMS.config();
  const out = { enabled: !!cfg, sign: cfg?.sign || null, balance: null, balance_error: null, segments: [] };
  if (cfg) { try { out.balance = await SMS.balance(); } catch (e) { out.balance_error = e.message; } }
  const tiers = (getSettings().tiers || []).map(t => ['tier:' + t.name, 'Карта «' + t.name + '»']);
  for (const [k, name] of [...Object.entries(SEGMENTS), ...tiers]) out.segments.push({ key: k, name, count: (await segmentClients(k)).length });
  out.campaigns = await db.all('SELECT * FROM campaigns ORDER BY id DESC LIMIT 30');
  out.log = await db.all('SELECT at, kind, phone, ok, status, cost, error FROM sms_log ORDER BY id DESC LIMIT 50');
  res.json(out);
});
app.post('/api/sms/test', auth('owner'), async (req, res) => {
  const phone = normPhone(req.body.phone), text = clean(req.body.text, 1000);
  if (!phone || !text) return res.status(400).json({ error: 'Укажите телефон и текст' });
  try { const r = await sendSms('test', phone, text); audit(req, 'Тестовое SMS', { phone }); res.json({ ok: true, ...r }); }
  catch (e) { res.status(502).json({ error: e.message }); }
});
app.post('/api/sms/campaign', auth('owner'), async (req, res) => {
  if (!SMS.enabled()) return res.status(400).json({ error: 'SMS не подключены' });
  const text = clean(req.body.text, 1000), seg = String(req.body.segment || '');
  if (!text) return res.status(400).json({ error: 'Введите текст рассылки' });
  const rows = await segmentClients(seg);
  if (!rows) return res.status(400).json({ error: 'Неизвестная группа получателей' });
  if (!rows.length) return res.status(400).json({ error: 'В этой группе нет гостей с согласием на рассылку' });
  if (await db.get("SELECT id FROM campaigns WHERE status='sending'")) return res.status(409).json({ error: 'Предыдущая рассылка ещё отправляется' });
  const segName = SEGMENTS[seg] || (seg.startsWith('tier:') ? 'Карта «' + seg.slice(5) + '»' : seg);
  const camp = await db.get('INSERT INTO campaigns(author, segment, text, total) VALUES(?,?,?,?) RETURNING id', [req.session.user.name, segName, text, rows.length]);
  audit(req, 'SMS-рассылка', { id: camp.id, segment: segName, total: rows.length });
  res.json({ ok: true, id: camp.id, total: rows.length });
  // Отправляем в фоне, по одному сообщению (текст персональный)
  (async () => {
    let sent = 0, failed = 0, cost = 0;
    for (const c of rows) {
      try { const r = await sendSms('campaign', c.phone, fillTemplate(text, c), { client_id: c.id, campaign_id: camp.id }); sent++; cost += r.cost; }
      catch { failed++; }
      await db.run('UPDATE campaigns SET sent=?, failed=?, cost=? WHERE id=?', [sent, failed, cost, camp.id]);
      await new Promise(r => setTimeout(r, 120));
    }
    await db.run("UPDATE campaigns SET status='done' WHERE id=?", [camp.id]);
  })().catch(e => { console.error('[sms campaign]', e.message); db.run("UPDATE campaigns SET status='error' WHERE id=?", [camp.id]).catch(() => {}); });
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
// Личный кабинет гостя
app.get('/lk', (req, res) => res.sendFile(path.join(__dirname, 'public', 'lk.html')));

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.use((err, req, res, next) => {
  console.error('[ошибка]', req.method, req.path, err.message);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Ошибка сервера, попробуйте ещё раз' });
});

app.listen(PORT, () => console.log(`CRM «Абрамов» запущена: http://localhost:${PORT}`));
}

main().catch(e => { console.error('Не удалось запустить CRM:', e.message); process.exit(1); });
