'use strict';
/*
 * Слой работы с базой данных.
 *  - Заданы PGHOST/PGUSER/PGPASSWORD/PGDATABASE (или DATABASE_URL) → PostgreSQL (база Timeweb Cloud).
 *  - Нет → встроенный SQLite-файл в DATA_DIR (для локального запуска).
 * Снаружи одинаковый асинхронный интерфейс: all / get / run / tx.
 * В SQL используются плейсхолдеры «?», для PostgreSQL они превращаются в $1, $2…
 */
const fs = require('fs');
const path = require('path');

const TZ = process.env.TZ || 'Europe/Moscow';

function toPg(sql) { let i = 0; return sql.replace(/\?/g, () => '$' + (++i)); }

// ---------- PostgreSQL ----------
function pgConfig(url) {
  let conn, mode;
  if (url) {
    // Если вставили команду целиком (psql 'postgresql://…'), берём из неё только адрес
    const m = String(url).match(/postgres(?:ql)?:\/\/[^\s'"]+/);
    if (!m) throw new Error('Переменная DATABASE_URL заполнена неверно: нужна строка вида postgresql://gen_user:ПАРОЛЬ@хост:5432/default_db');
    let u;
    try { u = new URL(m[0]); } catch { throw new Error('DATABASE_URL не читается — проще удалить её и задать отдельные переменные PGHOST, PGUSER, PGPASSWORD (см. README).'); }
    mode = u.searchParams.get('sslmode') || 'require';
    // параметры SSL задаём сами, чтобы драйвер не искал файлы сертификата
    ['sslmode', 'sslrootcert', 'sslcert', 'sslkey'].forEach(k => u.searchParams.delete(k));
    conn = { connectionString: u.toString() };
  } else {
    // Отдельные переменные — пароль можно вставлять как есть, без кодирования спецсимволов
    const e = process.env;
    mode = e.PGSSLMODE || 'require';
    // Частая ошибка: в PGHOST вставлена целая строка из инструкции Timeweb («psql …», «export …», адрес с портом)
    const host = String(e.PGHOST || '').trim();
    if (!/^[a-z0-9.-]+$/i.test(host))
      throw new Error('Переменная PGHOST заполнена неверно: в ней должен быть только адрес базы, ' +
        'например xxxxxxxx.twc1.net — без «psql», «export», «postgresql://», пробелов и порта.');
    for (const k of ['PGUSER', 'PGPASSWORD'])
      if (!e[k]) throw new Error(`Не задана переменная ${k} для подключения к базе PostgreSQL.`);
    if (e.PGSSLMODE && !['disable', 'require', 'verify-ca', 'verify-full', 'prefer'].includes(e.PGSSLMODE))
      throw new Error('Переменная PGSSLMODE: укажите просто verify-full (без «export» и других слов).');
    conn = { host, port: Number(e.PGPORT) || 5432, user: e.PGUSER, password: e.PGPASSWORD, database: e.PGDATABASE || 'default_db' };
  }
  let ssl = false;
  if (mode !== 'disable') {
    let ca = process.env.DATABASE_CA ? process.env.DATABASE_CA.replace(/\\n/g, '\n') : null;
    const caFile = process.env.DATABASE_CA_FILE || path.join(__dirname, 'certs', 'root.crt');
    if (!ca && fs.existsSync(caFile)) ca = fs.readFileSync(caFile, 'utf8');
    if (ca) ssl = { ca, rejectUnauthorized: true };           // verify-full: шифрование + проверка сервера
    else {
      ssl = { rejectUnauthorized: false };                     // шифрование без проверки сертификата
      console.warn('[db] Сертификат базы не задан (DATABASE_CA) — соединение шифруется, но сервер не проверяется.');
    }
  }
  return { ...conn, ssl, max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 15000 };
}

async function openPg(url) {
  const pg = require('pg');
  pg.types.setTypeParser(20, v => parseInt(v, 10)); // COUNT(*) и bigint → число
  const pool = new pg.Pool(pgConfig(url));
  pool.on('error', e => console.error('[db] ошибка соединения:', e.message));
  const wrap = runner => ({
    all: async (sql, p = []) => (await runner.query(toPg(sql), p)).rows,
    get: async (sql, p = []) => (await runner.query(toPg(sql), p)).rows[0],
    run: async (sql, p = []) => { const r = await runner.query(toPg(sql), p); return { changes: r.rowCount, rows: r.rows }; },
    exec: async sql => { await runner.query(sql); },
  });
  const db = wrap(pool);
  db.dialect = 'pg';
  db.tx = async fn => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const r = await fn(wrap(client));
      await client.query('COMMIT');
      return r;
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
    finally { client.release(); }
  };
  db.close = () => pool.end();
  await db.get('SELECT 1 AS ok');
  return db;
}

// ---------- SQLite ----------
function openSqliteSync(file) {
  const { DatabaseSync } = require('node:sqlite');
  const s = new DatabaseSync(file);
  s.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  return s;
}
async function openSqlite(file) {
  const s = openSqliteSync(file);
  const norm = p => p.map(v => v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);
  const q = {
    all: async (sql, p = []) => s.prepare(sql).all(...norm(p)),
    get: async (sql, p = []) => s.prepare(sql).get(...norm(p)),
    run: async (sql, p = []) => {
      if (/\breturning\b/i.test(sql)) { const rows = s.prepare(sql).all(...norm(p)); return { changes: rows.length, rows }; }
      const r = s.prepare(sql).run(...norm(p)); return { changes: Number(r.changes), rows: [] };
    },
    exec: async sql => { s.exec(sql); },
  };
  // SQLite однопоточный: транзакции выполняем по очереди
  let chain = Promise.resolve();
  q.tx = fn => {
    const job = chain.then(async () => {
      s.exec('BEGIN IMMEDIATE');
      try { const r = await fn(q); s.exec('COMMIT'); return r; } catch (e) { s.exec('ROLLBACK'); throw e; }
    });
    chain = job.catch(() => {});
    return job;
  };
  q.dialect = 'sqlite';
  q.close = async () => s.close();
  return q;
}

// ---------- Схема ----------
function schema(dialect) {
  const pg = dialect === 'pg';
  const ID = pg ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY';
  const NOW = pg ? `(to_char(now() AT TIME ZONE '${TZ}', 'YYYY-MM-DD HH24:MI:SS'))` : `(datetime('now','localtime'))`;
  return `
CREATE TABLE IF NOT EXISTS users (
  id ${ID},
  login TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','owner')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT ${NOW}
);
CREATE TABLE IF NOT EXISTS clients (
  id ${ID},
  card_no INTEGER,
  last_name TEXT NOT NULL,
  first_name TEXT NOT NULL,
  phone TEXT UNIQUE NOT NULL,
  birth_date TEXT,
  status_mode TEXT NOT NULL DEFAULT 'auto' CHECK (status_mode IN ('auto','regular','new')),
  preferred_time TEXT NOT NULL DEFAULT '',
  play_mode TEXT NOT NULL DEFAULT '',
  comment TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'admin',
  consent_at TEXT,
  consent_ip TEXT,
  consent_version TEXT,
  ads_consent INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT ${NOW},
  updated_at TEXT NOT NULL DEFAULT ${NOW}
);
CREATE TABLE IF NOT EXISTS visits (
  id ${ID},
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  visit_date TEXT NOT NULL,
  company_size INTEGER NOT NULL DEFAULT 1,
  discount_percent INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT ${NOW}
);
CREATE INDEX IF NOT EXISTS idx_visits_client ON visits(client_id, visit_date);
CREATE TABLE IF NOT EXISTS notes (
  id ${ID},
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  author TEXT,
  created_at TEXT NOT NULL DEFAULT ${NOW}
);
CREATE INDEX IF NOT EXISTS idx_notes_client ON notes(client_id);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS campaigns (
  id ${ID},
  created_at TEXT NOT NULL DEFAULT ${NOW},
  author TEXT,
  segment TEXT NOT NULL,
  text TEXT NOT NULL,
  total INTEGER NOT NULL DEFAULT 0,
  sent INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'sending'
);
CREATE TABLE IF NOT EXISTS sms_log (
  id ${ID},
  at TEXT NOT NULL DEFAULT ${NOW},
  kind TEXT NOT NULL,
  client_id INTEGER,
  campaign_id INTEGER,
  phone TEXT NOT NULL,
  text TEXT NOT NULL,
  ok INTEGER NOT NULL DEFAULT 0,
  sms_id TEXT,
  status TEXT,
  cost REAL NOT NULL DEFAULT 0,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_sms_phone ON sms_log(phone, at);
CREATE TABLE IF NOT EXISTS audit (
  id ${ID},
  at TEXT NOT NULL DEFAULT ${NOW},
  "user" TEXT, action TEXT, details TEXT
);`;
}

async function migrate(db) {
  for (const stmt of schema(db.dialect).split(';').map(s => s.trim()).filter(Boolean)) await db.exec(stmt);
  // Старые SQLite-базы: добавить недостающие столбцы
  for (const [col, def] of [['ads_consent', 'INTEGER NOT NULL DEFAULT 0'], ['card_no', 'INTEGER'],
    // Личный кабинет гостя
    ['lk_password_hash', 'TEXT'], ['lk_code_hash', 'TEXT'], ['lk_code_expires', 'TEXT'],
    ['lk_code_tries', 'INTEGER NOT NULL DEFAULT 0'], ['lk_last_login', 'TEXT']]) {
    try { await db.exec(`ALTER TABLE clients ADD COLUMN ${col} ${def}`); } catch { /* уже есть */ }
  }
  await db.run('UPDATE clients SET card_no = id WHERE card_no IS NULL');
  await db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_clients_card ON clients(card_no)');
  // Счётчик номеров карт не меньше уже выданных (и старого счётчика из настроек)
  const max = (await db.get('SELECT COALESCE(MAX(card_no),0) AS m FROM clients')).m;
  const old = await db.get("SELECT value FROM settings WHERE key='card_counter'");
  const start = Math.max(Number(max) || 0, old ? Number(JSON.parse(old.value)) || 0 : 0);
  await db.run("INSERT INTO counters(name, value) VALUES('card', ?) ON CONFLICT(name) DO NOTHING", [start]);
  await db.run("UPDATE counters SET value = ? WHERE name='card' AND value < ?", [start, start]);
  await db.run("DELETE FROM settings WHERE key='card_counter'");
}

const TABLES = ['users', 'clients', 'visits', 'notes', 'settings', 'meta', 'counters', 'audit', 'campaigns', 'sms_log'];

// Перенос данных из SQLite-файла в пустую PostgreSQL (один раз)
async function importFromSqlite(db, file) {
  if (db.dialect !== 'pg' || !fs.existsSync(file)) return false;
  const used = (await db.get('SELECT (SELECT COUNT(*) FROM users) + (SELECT COUNT(*) FROM clients) AS n')).n;
  if (used > 0) return false;
  const src = await openSqlite(file);
  try { await migrate(src); } catch { /* старый файл — схему дополнили как смогли */ }
  let total = 0;
  await db.tx(async q => {
    for (const t of TABLES) {
      const rows = await src.all(`SELECT * FROM ${t}`);
      if (t === 'counters') await q.run('DELETE FROM counters');
      for (const r of rows) {
        const cols = Object.keys(r);
        await q.run(`INSERT INTO ${t}(${cols.map(c => `"${c}"`).join(',')}) VALUES(${cols.map(() => '?').join(',')}) ON CONFLICT DO NOTHING`,
          cols.map(c => r[c]));
      }
      total += rows.length;
    }
    for (const t of ['users', 'clients', 'visits', 'notes', 'audit', 'campaigns', 'sms_log'])
      await q.run(`SELECT setval(pg_get_serial_sequence('${t}','id'), COALESCE((SELECT MAX(id) FROM ${t}),0)+1, false)`);
  });
  await src.close();
  fs.renameSync(file, file + '.imported');
  console.log(`[db] Перенесено из SQLite в PostgreSQL: ${total} записей`);
  return true;
}

async function open(dataDir) {
  const url = process.env.DATABASE_URL;
  const usePg = !!(url || process.env.PGHOST);
  const sqliteFile = path.join(dataDir, 'crm.sqlite');
  const db = usePg ? await openPg(url) : await openSqlite(sqliteFile);
  await migrate(db);
  if (usePg) { await importFromSqlite(db, sqliteFile); await migrate(db); }
  console.log(`[db] База: ${usePg ? 'PostgreSQL (' + (url ? (String(url).match(/@([^:/\s]+)/) || [])[1] : process.env.PGHOST) + ')' : 'SQLite ' + sqliteFile}`);
  return db;
}

module.exports = { open, TABLES };
