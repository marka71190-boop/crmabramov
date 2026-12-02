'use strict';
/*
 * Отправка SMS через SMS Aero (API v2, https://smsaero.ru/integration/documentation/api/).
 * Настройки — только в переменных окружения (ключ никогда не кладём в репозиторий):
 *   SMSAERO_EMAIL    — логин (e-mail) личного кабинета SMS Aero
 *   SMSAERO_API_KEY  — API-ключ (Настройки → API и SMPP)
 *   SMSAERO_SIGN     — подпись отправителя (раздел «Имена»), по умолчанию «SMS Aero»
 */
const BASE = (process.env.SMSAERO_BASE || 'https://gate.smsaero.ru/v2').replace(/\/+$/, '');

function config() {
  const email = process.env.SMSAERO_EMAIL, key = process.env.SMSAERO_API_KEY;
  return email && key ? { email, key, sign: process.env.SMSAERO_SIGN || 'SMS Aero' } : null;
}
const enabled = () => !!config();

async function call(path, params = {}) {
  const c = config();
  if (!c) throw new Error('SMS не подключены: задайте SMSAERO_EMAIL и SMSAERO_API_KEY');
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (Array.isArray(v)) v.forEach(x => body.append(k + '[]', x)); else if (v != null) body.append(k, v);
  }
  let r, d;
  try {
    r = await fetch(BASE + path, {
      method: 'POST', body,
      headers: { Authorization: 'Basic ' + Buffer.from(`${c.email}:${c.key}`).toString('base64'), Accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    d = await r.json();
  } catch (e) { throw new Error('SMS Aero недоступен: ' + e.message); }
  if (!r.ok || !d.success) throw new Error('SMS Aero: ' + (d?.message || `ошибка ${r.status}`));
  return d.data;
}

// Отправка одного сообщения. Возвращает { id, status, cost }
async function send(phone, text) {
  const c = config();
  const d = await call('/sms/send', { number: phone, text, sign: c.sign });
  const x = Array.isArray(d) ? d[0] : d;
  return { id: x?.id ?? null, status: x?.extendStatus || String(x?.status ?? ''), cost: Number(x?.cost) || 0 };
}
async function balance() { return Number((await call('/balance')).balance) || 0; }

// Число SMS-частей: кириллица — 70 символов (67 в составном), латиница — 160 (153)
function parts(text) {
  const t = String(text || ''), uni = /[^\x00-\x7F]/.test(t);
  const one = uni ? 70 : 160, many = uni ? 67 : 153;
  return t.length <= one ? (t.length ? 1 : 0) : Math.ceil(t.length / many);
}

module.exports = { enabled, config, send, balance, parts };
