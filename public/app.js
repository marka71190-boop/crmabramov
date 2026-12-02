'use strict';
/* CRM «Абрамов» — интерфейс (без сборки, чистый JS) */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const root = $('#root');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtPhone = p => p && p.length === 11 ? `+7 (${p.slice(1, 4)}) ${p.slice(4, 7)}-${p.slice(7, 9)}-${p.slice(9)}` : (p || '');
const fmtDate = d => d ? d.slice(0, 10).split('-').reverse().join('.') : '—';
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
const MONTHS = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const plural = (n, a, b, c) => { n = Math.abs(n) % 100; const m = n % 10; return n > 10 && n < 20 ? c : m > 1 && m < 5 ? b : m === 1 ? a : c; };
function ago(d) {
  if (!d) return 'никогда';
  const days = Math.round((new Date(today()) - new Date(d.slice(0, 10))) / 864e5);
  if (days <= 0) return 'сегодня'; if (days === 1) return 'вчера';
  return `${days} ${plural(days, 'день', 'дня', 'дней')} назад`;
}

const I = {
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.5"/></svg>',
  users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5M16 4.5a3.5 3.5 0 010 7M18 14.8c2 .7 3.2 2.5 3.6 5.2"/></svg>',
  qr: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3M21 14v.01M17 21h4v-4M14 18v3"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/></svg>',
  staff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="5" width="18" height="15" rx="2"/><circle cx="9" cy="11" r="2.3"/><path d="M5.5 17c.5-1.7 1.8-2.7 3.5-2.7s3 1 3.5 2.7M15 10h3.5M15 13.5h3.5"/></svg>',
  table: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M3 9h18M3 14.5h18M9 4v16M15 4v16"/></svg>',
  log: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M6 3h9l4 4v14H6z"/><path d="M9 11h7M9 15h7M9 7h3"/></svg>',
  sms: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 5h16a1 1 0 011 1v10a1 1 0 01-1 1h-9l-5 4v-4H4a1 1 0 01-1-1V6a1 1 0 011-1z"/><path d="M8 10h8M8 13h5"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
};

let ME = null, SETTINGS = null, VIEW = 'home';
const state = { q: '', filter: '', sort: '' };

async function api(url, opts = {}) {
  const o = { ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } };
  if (o.body && typeof o.body !== 'string') o.body = JSON.stringify(o.body);
  const r = await fetch(url, o);
  if (r.status === 401 && !url.includes('/login') && !url.includes('/session')) { ME = null; boot(); throw new Error('Нужно войти'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || 'Ошибка'), { data, status: r.status });
  return data;
}
function toast(msg, err) {
  const t = document.createElement('div'); t.className = 'toast' + (err ? ' err' : ''); t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), 2800);
}

// ---------- Вход ----------
async function boot() {
  const s = await api('/api/session');
  ME = s.user;
  if (!ME) return renderLogin(s.needsSetup);
  SETTINGS = await api('/api/settings');
  renderShell();
}
function renderLogin(setup) {
  root.innerHTML = `<div class="login"><div class="box">
    <div class="mark">АБРАМОВ</div><div class="sub">Бильярдный клуб · CRM</div>
    <form class="card" id="lf">
      ${setup ? `<p class="muted small" style="margin-top:0">Первый запуск. Создайте учётную запись руководителя.</p>
      <div class="field"><label class="f">Ваше имя</label><input name="name" required placeholder="Иосиф"></div>` : ''}
      <div class="field"><label class="f">Логин</label><input name="login" required autocomplete="username" autofocus></div>
      <div class="field"><label class="f">Пароль${setup ? ' (от 8 символов)' : ''}</label><input name="password" type="password" required autocomplete="${setup ? 'new-password' : 'current-password'}"></div>
      <button class="btn gold" style="width:100%;margin-top:6px">${setup ? 'Создать и войти' : 'Войти'}</button>
      <div id="lerr" class="small" style="color:var(--red);margin-top:10px"></div>
    </form></div></div>`;
  $('#lf').onsubmit = async e => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.target));
    try { await api(setup ? '/api/setup' : '/api/login', { method: 'POST', body: fd }); boot(); }
    catch (err) { $('#lerr').textContent = err.message; }
  };
}

// ---------- Каркас ----------
function renderShell() {
  const owner = ME.role === 'owner';
  const items = [['home', 'Сегодня', I.home], ['clients', 'Клиенты', I.users], ['table', 'Таблица', I.table], ['qr', 'QR-коды', I.qr]];
  if (owner) items.push(['sms', 'SMS-рассылки', I.sms], ['settings', 'Тарифы и настройки', I.gear], ['staff', 'Сотрудники', I.staff], ['log', 'Журнал', I.log]);
  root.innerHTML = `<div class="app">
    <aside class="side noprint">
      <div class="brand"><div class="mark">АБРАМОВ</div><div class="sub">Бильярдный клуб</div></div>
      ${items.map(([k, t, ic]) => `<div class="nav" data-v="${k}">${ic}<span>${t}</span></div>`).join('')}
      <div class="me"><div>${esc(ME.name)}</div><div class="muted">${owner ? 'Руководство' : 'Администратор'}</div>
        <a href="#" id="logout" class="small">Выйти</a></div>
    </aside>
    <main class="main" id="main"></main></div>`;
  $$('.nav').forEach(n => n.onclick = () => go(n.dataset.v));
  $('#logout').onclick = async e => { e.preventDefault(); await api('/api/logout', { method: 'POST' }); boot(); };
  go(VIEW);
}
function go(v) {
  VIEW = v;
  $$('.nav').forEach(n => n.classList.toggle('active', n.dataset.v === v));
  ({ home: viewHome, clients: viewClients, table: viewTable, qr: viewQR, settings: viewSettings, staff: viewStaff, log: viewLog, sms: viewSms }[v] || viewHome)();
}
const main = () => $('#main');

// ---------- Сегодня ----------
async function viewHome() {
  const d = await api('/api/dashboard');
  const owner = ME.role === 'owner';
  main().innerHTML = `
    <div class="top"><h1>Сегодня</h1>
      <div class="search">${I.search}<input id="qs" placeholder="Номер карты, фамилия или телефон"></div>
      <button class="btn gold" id="add">+ Новый клиент</button></div>
    ${!d.tiers_confirmed ? `<div class="warn"><span>⚠</span><div>Тарифы скидочных карт пока <b>примерные</b>. ${owner ? 'Внесите согласованные Иосифом и Колей значения в разделе «Тарифы и настройки».' : 'Попросите руководство внести согласованные тарифы.'}</div>${owner ? '<button class="btn sm" id="gotoset">Открыть</button>' : ''}</div>` : ''}
    <div class="grid4">
      <div class="card kpi"><div class="l">Клиентов в базе</div><div class="v">${d.total}</div><div class="small muted">+${d.new_this_month} за месяц · ${d.via_qr} через QR</div></div>
      <div class="card kpi"><div class="l">Постоянных</div><div class="v">${d.regular}</div><div class="small muted">${d.total ? Math.round(100 * d.regular / d.total) : 0}% базы</div></div>
      <div class="card kpi"><div class="l">Визитов сегодня</div><div class="v">${d.visits_today}</div><div class="small muted">${d.visits_this_month} за месяц</div></div>
      <div class="card kpi"><div class="l">Давно не были</div><div class="v">${d.sleeping}</div><div class="small muted">${SETTINGS.sleeping_days}+ дней · <a href="#" id="gosleep">позвать</a></div></div>
    </div>
    <div class="grid2" style="margin-top:14px">
      <div class="card"><h3>Дни рождения на неделе</h3>
        ${d.birthdays.length ? d.birthdays.map(b => `<div class="list-item" data-id="${b.id}" style="cursor:pointer">
          <div style="flex:1"><div class="name">${esc(b.name)}</div><div class="phone">${fmtPhone(b.phone)}</div></div>
          <span class="badge ${b.days === 0 ? 'b-reg' : 'b-mute'}">${b.days === 0 ? 'Сегодня 🎉' : b.days === 1 ? 'Завтра' : `через ${b.days} ${plural(b.days, 'день', 'дня', 'дней')}`}</span>
          <span class="muted small">${fmtDate(b.birth_date).slice(0, 5)}</span></div>`).join('')
          : '<p class="muted">В ближайшие 7 дней именинников нет.</p>'}
      </div>
      <div class="card"><h3>Новые регистрации по QR</h3>
        ${d.recent.length ? d.recent.map(r => `<div class="list-item" data-id="${r.id}" style="cursor:pointer">
          <div style="flex:1" class="name">${esc(r.name)}</div>
          <span class="badge b-mute">${r.source === 'bar' ? 'Бар' : r.source === 'reception' ? 'Ресепшен' : 'QR'}</span>
          <span class="muted small">${fmtDate(r.created_at)}</span></div>`).join('') : '<p class="muted">Пока никто не регистрировался.</p>'}
      </div>
    </div>
    <div class="grid2" style="margin-top:14px">
      ${owner && d.visits_by_month ? `<div class="card"><h3>Визиты по месяцам</h3>${bars(d.visits_by_month)}</div>` : ''}
      <div class="card"><h3>Скидочные карты</h3>
        ${d.tiers.map(t => `<div class="list-item"><div style="flex:1"><span class="name">${esc(t.name)}</span> <span class="muted small">${t.visits ? 'от ' + t.visits + ' ' + plural(t.visits, 'визита', 'визитов', 'визитов') : 'при регистрации'}</span></div>
        <span class="disc">${t.percent}%</span><span class="badge b-mute">${t.count} ${plural(t.count, 'клиент', 'клиента', 'клиентов')}</span></div>`).join('')}
        <div class="small muted" style="margin-top:10px">Играют компанией: ${d.company_share}% клиентов</div>
      </div>
    </div>`;
  $('#add').onclick = () => openNewClient();
  $('#qs').onkeydown = e => { if (e.key === 'Enter') { state.q = e.target.value; state.filter = ''; go('clients'); } };
  $('#gotoset') && ($('#gotoset').onclick = () => go('settings'));
  $('#gosleep').onclick = e => { e.preventDefault(); state.filter = 'sleeping'; state.q = ''; go('clients'); };
  $$('.list-item[data-id]').forEach(li => li.onclick = () => openClient(li.dataset.id));
}
function bars(rows) {
  if (!rows.length) return '<p class="muted">Данных пока нет.</p>';
  const max = Math.max(...rows.map(r => r.n), 1);
  return `<div class="bars">${rows.map(r => `<div class="b" title="${r.n}"><span>${r.n}</span><i style="height:${Math.round(100 * r.n / max)}px"></i><span>${MONTHS[+r.m.slice(5) - 1]}</span></div>`).join('')}</div>`;
}

// ---------- Клиенты ----------
async function viewClients() {
  main().innerHTML = `
    <div class="top"><h1>Клиенты</h1>
      <div class="search">${I.search}<input id="q" placeholder="№ карты, фамилия, имя, телефон, комментарий" value="${esc(state.q)}"></div>
      ${ME.role === 'owner' ? '<a class="btn" href="/api/export.csv">Выгрузить в Excel</a>' : ''}
      <button class="btn gold" id="add">+ Новый клиент</button></div>
    <div style="display:flex;gap:12px;align-items:center;margin-bottom:14px;flex-wrap:wrap">
      <div class="chips" id="filters">
        ${[['', 'Все'], ['regular', 'Постоянные'], ['new', 'Новые'], ['company', 'Компанией'], ['solo', 'В одиночку'], ['birthday', 'ДР в ближайшие 2 недели'], ['sleeping', 'Давно не были']]
          .map(([k, t]) => `<span class="chip ${state.filter === k ? 'on' : ''}" data-f="${k}">${t}</span>`).join('')}
      </div>
      <select id="sort" style="width:auto;margin-left:auto">
        <option value="">По фамилии</option><option value="last_visit">По последнему визиту</option>
        <option value="visits">По числу визитов</option><option value="created">Сначала новые в базе</option></select>
    </div>
    <div class="tablewrap"><table><thead><tr>
      <th>№ карты</th><th>Клиент</th><th>Статус</th><th>Визитов</th><th>Последний визит</th><th>Удобное время</th><th>Играет</th><th>Скидка</th><th>Комментарий</th>
    </tr></thead><tbody id="tb"><tr><td colspan="9" class="empty">Загрузка…</td></tr></tbody></table></div>
    <div class="small muted" id="cnt" style="margin-top:8px"></div>`;
  $('#sort').value = state.sort;
  let t; $('#q').oninput = e => { clearTimeout(t); t = setTimeout(() => { state.q = e.target.value; loadClients(); }, 200); };
  $('#sort').onchange = e => { state.sort = e.target.value; loadClients(); };
  $$('#filters .chip').forEach(c => c.onclick = () => { state.filter = c.dataset.f; $$('#filters .chip').forEach(x => x.classList.toggle('on', x === c)); loadClients(); });
  $('#add').onclick = () => openNewClient();
  loadClients();
}
async function loadClients() {
  const p = new URLSearchParams({ q: state.q, filter: state.filter, sort: state.sort });
  const rows = await api('/api/clients?' + p);
  const tb = $('#tb'); if (!tb) return;
  $('#cnt').textContent = `${rows.length} ${plural(rows.length, 'клиент', 'клиента', 'клиентов')}`;
  if (!rows.length) { tb.innerHTML = `<tr><td colspan="9" class="empty">Никого не нашлось</td></tr>`; return; }
  tb.innerHTML = rows.map(c => `<tr data-id="${c.id}">
    <td><span class="cardno">${c.card}</span></td>
    <td><div class="name">${esc(c.last_name)} ${esc(c.first_name)}</div><div class="phone">${fmtPhone(c.phone)}${c.birth_date ? ' · 🎂 ' + fmtDate(c.birth_date) : ''}</div></td>
    <td>${c.is_regular ? '<span class="badge b-reg">Постоянный</span>' : '<span class="badge b-new">Новый</span>'}${!c.consent_at ? '<div class="small" style="color:var(--red);margin-top:3px">нет согласия</div>' : ''}</td>
    <td>${c.visit_count}</td>
    <td>${c.last_visit ? fmtDate(c.last_visit) + `<div class="small muted">${ago(c.last_visit)}</div>` : '<span class="muted">—</span>'}</td>
    <td class="small">${esc(c.preferred_time.split(',').filter(Boolean).join(', ')) || '<span class="muted">—</span>'}</td>
    <td>${c.play_mode === 'company' ? 'Компания' : c.play_mode === 'solo' ? 'Один' : '<span class="muted">—</span>'}</td>
    <td>${c.discount_percent ? `<span class="disc">${c.discount_percent}%</span>` : '<span class="muted">—</span>'}${c.tier_name ? `<div class="small muted">${esc(c.tier_name)}</div>` : ''}</td>
    <td><div class="trunc">${esc(c.comment) || (c.note_count ? `${c.note_count} ${plural(c.note_count, 'заметка', 'заметки', 'заметок')}` : '')}</div></td>
  </tr>`).join('');
  $$('#tb tr').forEach(tr => tr.onclick = () => openClient(tr.dataset.id));
}

// ---------- Поля анкеты (общие для создания и карточки) ----------
function clientFields(c = {}) {
  const times = (c.preferred_time || '').split(',');
  return `
    <div class="row"><div class="field"><label class="f">Фамилия *</label><input name="last_name" value="${esc(c.last_name)}" required></div>
      <div class="field"><label class="f">Имя *</label><input name="first_name" value="${esc(c.first_name)}" required></div></div>
    <div class="row"><div class="field"><label class="f">Телефон *</label><input name="phone" value="${esc(c.phone ? fmtPhone(c.phone) : '')}" placeholder="+7 (___) ___-__-__" inputmode="tel" required></div>
      <div class="field"><label class="f">Дата рождения <span style="text-transform:none">(по желанию)</span></label><input name="birth_date" type="date" value="${esc(c.birth_date || '')}"></div></div>
    <div class="row">
      <div class="field"><label class="f">Статус</label>
        <select name="status_mode">
          <option value="auto">Автоматически (с ${SETTINGS.regular_threshold}-го визита — постоянный)</option>
          <option value="regular">Постоянный клиент</option><option value="new">Новый клиент</option></select></div>
      <div class="field"><label class="f">Играет</label>
        <div class="seg" data-name="play_mode">
          <button type="button" data-v="solo">Один</button><button type="button" data-v="company">С компанией (2+)</button></div></div>
    </div>
    <div class="field"><label class="f">Предпочтительное время визита</label>
      <div class="chips" data-name="preferred_time">${SETTINGS.time_options.map(t => `<span class="chip ${times.includes(t) ? 'on' : ''}" data-v="${t}">${t}</span>`).join('')}</div>
      <div class="small muted" style="margin-top:5px">Утро — до 12:00 · День — 12–17 · Вечер — 17–22 · Ночь — после 22</div></div>
    <div class="field"><label class="f">Комментарий (главное о клиенте)</label><textarea name="comment" placeholder="Любимый стол, предпочтения, что важно знать администратору">${esc(c.comment)}</textarea></div>`;
}
function wireFields(el, c = {}) {
  $('[name=status_mode]', el).value = c.status_mode || 'auto';
  const seg = $('.seg[data-name=play_mode]', el); seg.dataset.val = c.play_mode || '';
  $$('button', seg).forEach(b => { b.classList.toggle('on', b.dataset.v === seg.dataset.val);
    b.onclick = () => { seg.dataset.val = seg.dataset.val === b.dataset.v ? '' : b.dataset.v; $$('button', seg).forEach(x => x.classList.toggle('on', x.dataset.v === seg.dataset.val)); }; });
  $$('.chips[data-name=preferred_time] .chip', el).forEach(ch => ch.onclick = () => ch.classList.toggle('on'));
  phoneMask($('[name=phone]', el));
}
function readFields(el) {
  const g = n => $(`[name=${n}]`, el).value;
  return {
    last_name: g('last_name'), first_name: g('first_name'), phone: g('phone'), birth_date: g('birth_date') || null,
    status_mode: g('status_mode'), comment: g('comment'),
    play_mode: $('.seg[data-name=play_mode]', el).dataset.val || '',
    preferred_time: $$('.chips[data-name=preferred_time] .chip.on', el).map(c => c.dataset.v),
  };
}
function phoneMask(inp) {
  inp.addEventListener('input', () => {
    let d = inp.value.replace(/\D/g, ''); if (d[0] === '8') d = '7' + d.slice(1); if (d && d[0] !== '7') d = '7' + d; d = d.slice(0, 11);
    let s = d ? '+7' : ''; if (d.length > 1) s += ' (' + d.slice(1, 4); if (d.length >= 4) s += ') ' + d.slice(4, 7);
    if (d.length >= 7) s += '-' + d.slice(7, 9); if (d.length >= 9) s += '-' + d.slice(9, 11); inp.value = s;
  });
}

// ---------- Новый клиент ----------
function openNewClient() {
  const ov = document.createElement('div'); ov.className = 'overlay modal-ov';
  const m = document.createElement('form'); m.className = 'modal';
  m.innerHTML = `<div style="display:flex;align-items:center;margin-bottom:16px"><h2>Новый клиент</h2><button type="button" class="x">×</button></div>
    ${clientFields()}
    <label style="display:flex;gap:10px;align-items:flex-start;margin:4px 0 16px;cursor:pointer">
      <input type="checkbox" name="consent_paper" style="width:auto;margin-top:3px">
      <span class="small">Клиент дал письменное согласие на обработку персональных данных (бумажный бланк). Иначе попросите его зарегистрироваться по QR-коду — тогда согласие сохранится автоматически.</span></label>
    <div style="display:flex;gap:10px;justify-content:flex-end"><button type="button" class="btn ghost cancel">Отмена</button><button class="btn gold">Сохранить</button></div>`;
  document.body.append(ov, m);
  wireFields(m);
  const close = () => { ov.remove(); m.remove(); };
  ov.onclick = close; $('.x', m).onclick = close; $('.cancel', m).onclick = close;
  m.onsubmit = async e => {
    e.preventDefault();
    try {
      const r = await api('/api/clients', { method: 'POST', body: { ...readFields(m), consent_paper: $('[name=consent_paper]', m).checked } });
      close(); toast(`Клиент добавлен. Номер карты: ${r.card}`); refresh(); openClient(r.id);
    } catch (err) {
      if (err.status === 409 && err.data.id) { if (confirm(err.message + '. Открыть карточку?')) { close(); openClient(err.data.id); } }
      else toast(err.message, true);
    }
  };
  $('[name=last_name]', m).focus();
}
function refresh() { if (VIEW === 'clients') loadClients(); else if (VIEW === 'home') viewHome(); }

// ---------- Карточка клиента ----------
async function openClient(id) {
  closeDrawer();
  const c = await api('/api/clients/' + id);
  const ov = document.createElement('div'); ov.className = 'overlay'; ov.id = 'dov';
  const d = document.createElement('div'); d.className = 'drawer'; d.id = 'drw';
  d.innerHTML = `
    <header><div class="cardno big-no" title="Постоянный номер карты">№ ${c.card}</div><div><h2>${esc(c.last_name)} ${esc(c.first_name)}</h2>
      <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;align-items:center">
        ${c.is_regular ? '<span class="badge b-reg">Постоянный</span>' : '<span class="badge b-new">Новый</span>'}
        ${c.tier_name ? `<span class="badge b-reg">Карта «${esc(c.tier_name)}»</span>` : ''}
        <span class="badge b-mute">${c.source === 'admin' ? 'Внёс администратор' : 'Регистрация по QR' + (c.source === 'bar' ? ' · бар' : c.source === 'reception' ? ' · ресепшен' : '')}</span>
        ${c.ads_consent ? '<span class="badge b-mute">✉ согласен на рассылку</span>' : ''}
        ${c.consent_at ? `<span class="small muted">согласие ${fmtDate(c.consent_at)}</span>` : '<span class="small" style="color:var(--red)">нет согласия на ПД</span>'}
      </div></div><button class="x">×</button></header>
    <div class="body">
      <div class="discount-box">
        ${c.tier_style ? `<div style="width:150px;flex:none">${clubCardHTML({ style: c.tier_style, tier: c.tier_name, card: c.card, mini: true })}</div>` : ''}
        <div class="big">${c.discount_percent}%</div>
        <div style="flex:1"><div><b>Скидка сейчас</b>${c.discount_reason ? ' — ' + esc(c.discount_reason) : ''}</div>
          <div class="small muted">${c.visit_count} ${plural(c.visit_count, 'визит', 'визита', 'визитов')} · последний: ${c.last_visit ? fmtDate(c.last_visit) + ' (' + ago(c.last_visit) + ')' : 'ещё не было'}</div>
          ${c.next_tier ? `<div class="small" style="color:var(--gold);margin-top:3px">До карты «${esc(c.next_tier.name)}» (${c.next_tier.percent}%) — ещё ${c.next_tier.left} ${plural(c.next_tier.left, 'визит', 'визита', 'визитов')}</div>` : ''}
        </div></div>
      <form class="visit-box" id="vf">
        <div class="field"><label class="f">Дата визита</label><input type="date" name="visit_date" value="${today()}" style="width:150px"></div>
        <div class="field"><label class="f">Сколько человек</label><input type="number" name="company_size" min="1" max="50" value="${c.play_mode === 'company' ? 2 : 1}" style="width:110px"></div>
        <div class="field" style="flex:1;min-width:140px"><label class="f">Заметка к визиту</label><input name="note" placeholder="стол №3, 2 часа"></div>
        <button class="btn gold">Отметить визит</button>
      </form>
      <div class="section-t">Личный кабинет гостя</div>
      <div class="lk-box">
        <div style="flex:1">${c.has_cabinet
          ? `<b style="color:var(--green)">Подключён</b><div class="small muted">${c.lk_last_login ? 'последний вход: ' + fmtDate(c.lk_last_login) + ' ' + c.lk_last_login.slice(11, 16) : 'гость ещё не входил'}</div>`
          : `<b>Не подключён</b><div class="small muted">Выдайте код — гость откроет <b>/lk</b>, введёт телефон и код и придумает пароль</div>`}
          <div id="lkcode"></div></div>
        ${SETTINGS.sms_enabled ? '<button class="btn sm" id="lksms">Отправить код по SMS</button>' : ''}
        <button class="btn sm" id="lkgen">${c.has_cabinet ? 'Код для сброса пароля' : 'Выдать код входа'}</button>
        ${c.has_cabinet ? '<button class="btn sm danger" id="lkoff">Закрыть доступ</button>' : ''}
      </div>
      <div class="section-t">Анкета</div>
      <form id="cf">${clientFields(c)}</form>
      <div class="section-t">Проработка клиента</div>
      <form id="nf" style="display:flex;gap:10px;margin-bottom:16px"><textarea name="text" placeholder="Звонок, договорённость, жалоба, пожелание…" style="min-height:44px;height:44px"></textarea><button class="btn">Добавить</button></form>
      <div id="notes">${c.notes.length ? c.notes.map(n => `<div class="note"><div class="meta"><span>${fmtDate(n.created_at)} ${n.created_at.slice(11, 16)}</span><span>${esc(n.author)}</span><button class="del" data-id="${n.id}">удалить</button></div>${esc(n.text).replace(/\n/g, '<br>')}</div>`).join('') : '<p class="muted small">Записей пока нет.</p>'}</div>
      <div class="section-t">История визитов</div>
      ${c.visits.length ? `<table><thead><tr><th>Дата</th><th>Человек</th><th>Скидка</th><th>Заметка</th><th>Отметил</th><th></th></tr></thead><tbody>
        ${c.visits.map(v => `<tr style="cursor:default"><td>${fmtDate(v.visit_date)}</td><td>${v.company_size}</td><td>${v.discount_percent}%</td><td class="small">${esc(v.note)}</td><td class="small muted">${esc(v.created_by)}</td><td><button class="vdel" data-id="${v.id}">удалить</button></td></tr>`).join('')}
      </tbody></table>` : '<p class="muted small">Визитов пока не было.</p>'}
    </div>
    <footer>${ME.role === 'owner' ? '<button class="btn danger" id="del" style="margin-right:auto">Удалить клиента</button>' : ''}
      <button class="btn ghost" id="cls">Закрыть</button><button class="btn gold" id="save">Сохранить анкету</button></footer>`;
  document.body.append(ov, d);
  wireFields($('#cf'), c);
  ov.onclick = closeDrawer; $('.x', d).onclick = closeDrawer; $('#cls').onclick = closeDrawer;
  $('#save').onclick = async () => {
    try { await api('/api/clients/' + id, { method: 'PUT', body: readFields($('#cf')) }); toast('Сохранено'); refresh(); openClient(id); }
    catch (e) { toast(e.message, true); }
  };
  $('#lkgen').onclick = async () => {
    try {
      const r = await api(`/api/clients/${id}/cabinet-code`, { method: 'POST' });
      $('#lkcode').innerHTML = `<div class="lk-code">${r.code.slice(0, 3)} ${r.code.slice(3)}</div>
        <div class="small muted">Действует до ${fmtDate(r.expires)} ${r.expires.slice(11, 16)}. Адрес кабинета: <b>${esc(r.url)}</b><br>Продиктуйте код гостю — после входа он придумает свой пароль.</div>`;
    } catch (e) { toast(e.message, true); }
  };
  $('#lksms') && ($('#lksms').onclick = async () => {
    if (!confirm(`Отправить код входа в личный кабинет на ${fmtPhone(c.phone)}?`)) return;
    try { await api(`/api/clients/${id}/cabinet-code`, { method: 'POST', body: { send_sms: true } }); $('#lkcode').innerHTML = '<div class="small" style="color:var(--green);margin-top:6px">SMS с кодом отправлено. Код действует 24 часа.</div>'; }
    catch (e) { toast(e.message, true); }
  });
  $('#lkoff') && ($('#lkoff').onclick = async () => {
    if (!confirm('Закрыть гостю доступ в личный кабинет? Пароль будет сброшен, войти можно будет только с новым кодом.')) return;
    try { await api(`/api/clients/${id}/cabinet`, { method: 'DELETE' }); toast('Доступ закрыт'); openClient(id); } catch (e) { toast(e.message, true); }
  });
  $('#vf').onsubmit = async e => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.target));
    try {
      const r = await api(`/api/clients/${id}/visits`, { method: 'POST', body: fd });
      toast(`Визит отмечен. Скидка: ${r.applied_discount}%`); refresh(); openClient(id);
    } catch (er) { toast(er.message, true); }
  };
  $('#nf').onsubmit = async e => {
    e.preventDefault();
    const text = e.target.text.value.trim(); if (!text) return;
    await api(`/api/clients/${id}/notes`, { method: 'POST', body: { text } }); openClient(id);
  };
  $$('.note .del', d).forEach(b => b.onclick = async () => { if (confirm('Удалить запись?')) { await api('/api/notes/' + b.dataset.id, { method: 'DELETE' }); openClient(id); } });
  $$('.vdel', d).forEach(b => b.onclick = async () => { if (confirm('Удалить визит?')) { await api('/api/visits/' + b.dataset.id, { method: 'DELETE' }); refresh(); openClient(id); } });
  $('#del') && ($('#del').onclick = async () => {
    if (!confirm(`Удалить клиента ${c.last_name} ${c.first_name} и всю историю безвозвратно? (Например, по отзыву согласия на обработку данных)`)) return;
    await api('/api/clients/' + id, { method: 'DELETE' }); closeDrawer(); toast('Клиент удалён'); refresh();
  });
}
function closeDrawer() { $('#dov')?.remove(); $('#drw')?.remove(); }
document.addEventListener('keydown', e => { if (e.key === 'Escape') { closeDrawer(); $$('.modal,.modal-ov').forEach(x => x.remove()); } });

// ---------- QR ----------
async function viewQR() {
  const { base } = await api('/api/qr-url');
  const local = /localhost|127\.0\.0\.1|^http:\/\/\d/.test(base) && !SETTINGS.public_url;
  main().innerHTML = `
    <div class="top noprint"><h1>QR-коды для регистрации</h1><button class="btn gold" onclick="window.print()">Распечатать</button></div>
    ${local ? `<div class="warn noprint"><span>⚠</span><div>Сейчас QR ведёт на <b>${esc(base)}</b> — с телефона гостя этот адрес не откроется. После размещения на Timeweb укажите адрес сайта в «Тарифы и настройки» → «Адрес сайта».</div></div>` : ''}
    <p class="muted noprint">Две таблички формата A6 — для бара и для ресепшена. Код ведёт на ${esc(base)}/r — гость заполняет анкету, даёт согласие и сразу попадает в базу (видно, где он сканировал).</p>
    <div style="display:flex;gap:24px;flex-wrap:wrap">${['bar', 'reception'].map(s => qrCard(s)).join('')}</div>`;
}
function qrCard(src) {
  const pct = SETTINGS.reg_discount_percent;
  return `<div class="qrcard" style="width:105mm;min-height:148mm;background:#0b0b0d;border:1px solid #3a3326;border-radius:6px;padding:9mm 8mm;text-align:center;display:flex;flex-direction:column;align-items:center;-webkit-print-color-adjust:exact;print-color-adjust:exact;page-break-inside:avoid">
    <div style="font-family:var(--serif);font-size:30px;letter-spacing:.24em;color:#d4af6a;padding-left:.24em">АБРАМОВ</div>
    <div style="font-size:8.5px;letter-spacing:.42em;color:#8e887c;margin:4px 0 18px">БИЛЬЯРДНЫЙ КЛУБ</div>
    <div style="font-family:var(--serif);font-size:23px;line-height:1.15;color:#ece6da">Станьте гостем клуба —<br>получите скидку ${pct}%</div>
    <div style="background:#fff;padding:10px;border-radius:8px;margin:18px 0 14px;width:56mm;height:56mm"><img src="/api/qr.svg?src=${src}" style="width:100%;height:100%;display:block" alt="QR"></div>
    <div style="font-size:12px;color:#ece6da">Наведите камеру телефона</div>
    <div style="font-size:10px;color:#8e887c;margin-top:6px;line-height:1.4">Регистрация за 30 секунд.<br>Чем чаще играете — тем больше скидка.</div>
    <div style="margin-top:auto;font-size:8px;color:#5e594f;letter-spacing:.2em">${src === 'bar' ? 'БАР' : 'РЕСЕПШЕН'}</div></div>`;
}

// ---------- Настройки ----------
async function viewSettings() {
  SETTINGS = await api('/api/settings');
  const s = SETTINGS;
  main().innerHTML = `
    <div class="top"><h1>Тарифы и настройки</h1><button class="btn gold" id="saveset">Сохранить</button></div>
    <div class="grid2">
      <div>
        <div class="card"><h3>Скидочные карты по количеству визитов</h3>
          <p class="small muted">Клиент получает карту автоматически, когда набирает нужное число визитов (0 — карта сразу при регистрации). Скидки не суммируются — действует наибольшая.</p>
          ${!s.tiers_confirmed ? '<div class="warn small">Сейчас стоят примерные значения — замените их на согласованные и нажмите «Сохранить».</div>' : ''}
          <div class="tier-row small muted"><span>Название карты</span><span>От визитов</span><span>Скидка, %</span><span>Дизайн</span><span></span></div>
          <div id="tiers">${s.tiers.map(tierRow).join('')}</div>
          <button class="btn sm" id="addtier">+ Добавить уровень</button>
          <div class="section-t">Как выглядят карты</div>
          <div class="card-gallery" id="gallery"></div>
        </div>
        <div class="card" style="margin-top:14px"><h3>Скидка за регистрацию</h3>
          <div class="row" style="margin-top:12px"><div class="field"><label class="f">Размер, %</label><input id="regp" type="number" min="0" max="100" value="${s.reg_discount_percent}"></div>
          <div class="field"><label class="f">Как действует</label><select id="regm"><option value="first">Только на первый визит</option><option value="permanent">Постоянно (пока нет карты выше)</option></select></div></div>
        </div>
        <div class="card" style="margin-top:14px"><h3>Статусы</h3>
          <div class="row" style="margin-top:12px"><div class="field"><label class="f">Постоянный клиент — с визита №</label><input id="thr" type="number" min="1" value="${s.regular_threshold}"></div>
          <div class="field"><label class="f">«Давно не был» — дней без визита</label><input id="slp" type="number" min="7" value="${s.sleeping_days}"></div></div>
        </div>
      </div>
      <div>
        <div class="card"><h3>Клуб и сайт</h3>
          <div class="field" style="margin-top:12px"><label class="f">Название клуба</label><input id="club" value="${esc(s.club_name)}"></div>
          <div class="field"><label class="f">Адрес сайта (на него ведут QR-коды)</label><input id="url" value="${esc(s.public_url)}" placeholder="https://crm.abramov-club.ru"></div>
        </div>
        <div class="card" style="margin-top:14px"><h3>Оператор персональных данных</h3>
          <p class="small muted">Эти данные подставляются в текст согласия (152-ФЗ), который гость видит при регистрации.</p>
          ${!s.operator_name || !s.operator_inn ? '<div class="warn small">Заполните реквизиты до запуска QR-кодов — без них согласие неполное.</div>' : ''}
          <div class="field"><label class="f">ИП / ООО полностью</label><input id="opn" value="${esc(s.operator_name)}" placeholder="ИП Абрамов Иосиф …"></div>
          <div class="row"><div class="field"><label class="f">ИНН</label><input id="opi" value="${esc(s.operator_inn)}"></div>
          <div class="field"><label class="f">Телефон / e-mail для отзыва согласия</label><input id="opc" value="${esc(s.operator_contact)}"></div></div>
          <div class="field"><label class="f">Адрес</label><input id="opa" value="${esc(s.operator_address)}"></div>
          <a href="/r" target="_blank" class="small">Посмотреть страницу регистрации →</a>
        </div>
        <div class="card" style="margin-top:14px"><h3>Данные</h3>
          <p class="small muted">Выгрузка базы для Excel и полная резервная копия.</p>
          <a class="btn sm" href="/api/export.csv">Выгрузить в Excel (CSV)</a> <a class="btn sm" href="/api/backup">Скачать резервную копию</a>
        </div>
      </div>
    </div>`;
  $('#regm').value = s.reg_discount_mode;
  $('#addtier').onclick = () => { $('#tiers').insertAdjacentHTML('beforeend', tierRow({ name: '', visits: '', percent: '', style: 'chalk' })); wireTiers(); };
  wireTiers();
  $('#saveset').onclick = async () => {
    const tiers = readTiers();
    try {
      SETTINGS = { ...(await api('/api/settings', { method: 'PUT', body: {
        tiers, reg_discount_percent: $('#regp').value, reg_discount_mode: $('#regm').value, regular_threshold: $('#thr').value,
        sleeping_days: $('#slp').value, club_name: $('#club').value, public_url: $('#url').value,
        operator_name: $('#opn').value, operator_inn: $('#opi').value, operator_contact: $('#opc').value, operator_address: $('#opa').value,
      } })), time_options: SETTINGS.time_options };
      toast('Настройки сохранены'); viewSettings();
    } catch (e) { toast(e.message, true); }
  };
}
const tierRow = t => `<div class="tier-row"><input class="tn" value="${esc(t.name)}" placeholder="Название"><input class="tv" type="number" min="0" value="${esc(t.visits)}"><input class="tp" type="number" min="0" max="100" value="${esc(t.percent)}">
  <select class="ts">${Object.entries(CARD_STYLES).map(([k, n]) => `<option value="${k}" ${t.style === k ? 'selected' : ''}>${esc(n.split(' — ')[0])}</option>`).join('')}</select><button class="btn sm danger tx" title="Удалить">×</button></div>`;
const readTiers = () => $$('#tiers .tier-row').map(r => ({ name: $('.tn', r).value, visits: $('.tv', r).value, percent: $('.tp', r).value, style: $('.ts', r).value }))
  .filter(t => t.visits !== '' && t.percent !== '');
function drawGallery() {
  const g = $('#gallery'); if (!g) return;
  g.innerHTML = readTiers().sort((a, b) => a.visits - b.visits).map(t => `<div>${clubCardHTML({ style: t.style, tier: t.name, card: '0001', name: 'Иван Петров', pct: t.percent })}
    <div class="cap">«${esc(t.name)}» · ${esc(t.percent)}% · ${+t.visits ? 'с ' + esc(t.visits) + '-го визита' : 'сразу при регистрации'}<br>${esc(CARD_STYLES[t.style] || '')}</div></div>`).join('');
}
const wireTiers = () => {
  $$('#tiers .tx').forEach(b => b.onclick = () => { b.parentElement.remove(); drawGallery(); });
  $$('#tiers input, #tiers select').forEach(i => i.oninput = drawGallery);
  drawGallery();
};

// ---------- SMS-рассылки ----------
const smsParts = t => { const u = /[^\x00-\x7F]/.test(t), one = u ? 70 : 160, many = u ? 67 : 153; return !t.length ? 0 : t.length <= one ? 1 : Math.ceil(t.length / many); };
let SMS_TIMER = null;
async function viewSms() {
  clearTimeout(SMS_TIMER);
  const d = await api('/api/sms');
  if (VIEW !== 'sms') return;
  const kinds = { code: 'код ЛК', campaign: 'рассылка', test: 'тест' };
  const st = { sending: '<span style="color:var(--gold)">отправляется…</span>', done: '<span style="color:var(--green)">готово</span>', interrupted: '<span style="color:var(--red)">прервана</span>', error: '<span style="color:var(--red)">ошибка</span>' };
  main().innerHTML = `
    <div class="top"><h1>SMS-рассылки</h1>
      ${d.enabled ? `<span class="badge b-reg">SMS Aero · подпись «${esc(d.sign)}»</span><span class="muted">Баланс: ${d.balance != null ? '<b style="color:var(--gold)">' + d.balance.toFixed(2) + ' ₽</b>' : '<span style="color:var(--red)">' + esc(d.balance_error) + '</span>'}</span>` : ''}</div>
    ${!d.enabled ? `<div class="warn"><div><b>SMS Aero не подключён.</b> В Timeweb → приложение → Переменные окружения добавьте <code>SMSAERO_EMAIL</code> (логин SMS Aero), <code>SMSAERO_API_KEY</code> (Настройки → API и SMPP → API-ключ) и <code>SMSAERO_SIGN</code> (подпись из раздела «Имена»), затем перезапустите приложение. Подробнее — в README.</div></div>` : ''}
    <div class="grid2">
      <div>
        <form class="card" id="cf2"><h3>Новая рассылка</h3>
          <p class="small muted">Получат только гости, которые дали <b>согласие на рассылку</b> (галочка при регистрации или в личном кабинете). Подставляются: <code>{имя}</code>, <code>{карта}</code>, <code>{скидка}</code>.</p>
          <div class="field"><label class="f">Кому</label><select name="segment">${d.segments.map(g => `<option value="${esc(g.key)}" data-n="${g.count}">${esc(g.name)} — ${g.count}</option>`).join('')}</select></div>
          <div class="field"><label class="f">Текст</label><textarea name="text" rows="5" maxlength="1000" placeholder="{имя}, в эти выходные турнир по русскому бильярду! Ваша скидка по карте {карта} — {скидка}. Ждём вас в «Абрамове»"></textarea>
            <div class="small muted" id="cnt" style="margin-top:4px"></div></div>
          <div style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn gold" ${d.enabled ? '' : 'disabled'}>Отправить рассылку</button>
            <input name="tphone" placeholder="+7… для теста" style="width:170px"><button type="button" class="btn" id="tst" ${d.enabled ? '' : 'disabled'}>Тест себе</button></div>
          <p class="small muted" style="margin-bottom:0">Рекламные SMS не отправляйте ночью (с 21:00 до 9:00) и указывайте, как отказаться — например «Отказ от рассылки: в личном кабинете».</p>
        </form>
      </div>
      <div class="card"><h3>История рассылок</h3>
        ${d.campaigns.length ? d.campaigns.map(c => `<div class="list-item" style="display:block"><div style="display:flex;gap:10px"><b>${esc(c.segment)}</b><span class="small muted" style="margin-left:auto">${fmtDate(c.created_at)} ${c.created_at.slice(11, 16)} · ${esc(c.author)}</span></div>
          <div class="small" style="margin:4px 0;white-space:pre-wrap">${esc(c.text)}</div>
          <div class="small muted">${st[c.status] || esc(c.status)} · отправлено ${c.sent} из ${c.total}${c.failed ? ` · <span style="color:var(--red)">ошибок ${c.failed}</span>` : ''} · ${Number(c.cost).toFixed(2)} ₽</div></div>`).join('') : '<p class="muted small">Рассылок ещё не было.</p>'}
      </div>
    </div>
    <div class="section-t">Последние SMS</div>
    <div class="tablewrap"><table><thead><tr><th>Когда</th><th>Тип</th><th>Телефон</th><th>Статус</th><th>Цена</th></tr></thead><tbody>
      ${d.log.length ? d.log.map(l => `<tr style="cursor:default"><td class="small muted">${fmtDate(l.at)} ${l.at.slice(11, 16)}</td><td>${kinds[l.kind] || esc(l.kind)}</td><td class="phone">${fmtPhone(l.phone)}</td>
        <td class="small">${l.ok ? '<span style="color:var(--green)">принято</span> ' + esc(l.status || '') : '<span style="color:var(--red)">' + esc(l.error || 'ошибка') + '</span>'}</td><td class="small">${Number(l.cost).toFixed(2)} ₽</td></tr>`).join('') : '<tr><td colspan="5" class="empty">Пока пусто</td></tr>'}
    </tbody></table></div>`;
  const f = $('#cf2'), upd = () => { const t = f.text.value, p = smsParts(t), n = +f.segment.selectedOptions[0]?.dataset.n || 0;
    $('#cnt').textContent = t ? `${t.length} симв. · ${p} SMS на человека · всего ≈ ${p * n} SMS (имя и номер карты меняют длину)` : ''; };
  f.text.oninput = upd; f.segment.onchange = upd;
  phoneMask(f.tphone);
  $('#tst').onclick = async () => {
    const c = { first_name: 'Иван', card: '0001', discount_percent: 10 };
    const text = f.text.value.replace(/\{имя\}/gi, c.first_name).replace(/\{карта\}/gi, c.card).replace(/\{скидка\}/gi, c.discount_percent + '%');
    try { await api('/api/sms/test', { method: 'POST', body: { phone: f.tphone.value, text } }); toast('Тестовое SMS отправлено'); viewSms(); } catch (e) { toast(e.message, true); }
  };
  f.onsubmit = async e => {
    e.preventDefault();
    const opt = f.segment.selectedOptions[0], h = new Date().getHours();
    if (!f.text.value.trim()) return toast('Введите текст', true);
    if ((h >= 21 || h < 9) && !confirm('Сейчас нерабочее время для рекламных SMS (21:00–9:00). Всё равно отправить?')) return;
    if (!confirm(`Отправить рассылку: «${opt.textContent}»?\nСписание с баланса SMS Aero произойдёт сразу.`)) return;
    try { const r = await api('/api/sms/campaign', { method: 'POST', body: { segment: f.segment.value, text: f.text.value } }); toast(`Рассылка запущена: ${r.total} получателей`); viewSms(); }
    catch (er) { toast(er.message, true); }
  };
  if (d.campaigns.some(c => c.status === 'sending')) SMS_TIMER = setTimeout(() => VIEW === 'sms' && viewSms(), 3000);
}

// ---------- Сотрудники ----------
async function viewStaff() {
  const users = await api('/api/users');
  main().innerHTML = `<div class="top"><h1>Сотрудники</h1></div>
    <div class="grid2"><div class="tablewrap"><table><thead><tr><th>Имя</th><th>Логин</th><th>Роль</th><th>Доступ</th><th></th></tr></thead><tbody>
      ${users.map(u => `<tr style="cursor:default"><td class="name">${esc(u.name)}</td><td class="muted">${esc(u.login)}</td>
        <td><span class="badge ${u.role === 'owner' ? 'b-reg' : 'b-mute'}">${u.role === 'owner' ? 'Руководство' : 'Администратор'}</span></td>
        <td>${u.active ? 'Активен' : '<span style="color:var(--red)">Отключён</span>'}</td>
        <td style="white-space:nowrap"><button class="btn sm" data-pw="${u.id}">Сменить пароль</button> <button class="btn sm ${u.active ? 'danger' : ''}" data-act="${u.id}" data-on="${u.active ? 0 : 1}">${u.active ? 'Отключить' : 'Включить'}</button></td></tr>`).join('')}
    </tbody></table></div>
    <form class="card" id="uf"><h3>Добавить сотрудника</h3>
      <div class="field" style="margin-top:12px"><label class="f">Имя</label><input name="name" required></div>
      <div class="row"><div class="field"><label class="f">Логин (латиница)</label><input name="login" required></div>
      <div class="field"><label class="f">Пароль</label><input name="password" required minlength="8"></div></div>
      <div class="field"><label class="f">Роль</label><select name="role"><option value="admin">Администратор — клиенты и визиты</option><option value="owner">Руководство — всё, включая тарифы и выгрузку</option></select></div>
      <button class="btn gold">Добавить</button></form></div>`;
  $('#uf').onsubmit = async e => { e.preventDefault(); try { await api('/api/users', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); toast('Сотрудник добавлен'); viewStaff(); } catch (er) { toast(er.message, true); } };
  $$('[data-act]').forEach(b => b.onclick = async () => { try { await api('/api/users/' + b.dataset.act, { method: 'PUT', body: { active: b.dataset.on === '1' } }); viewStaff(); } catch (er) { toast(er.message, true); } });
  $$('[data-pw]').forEach(b => b.onclick = async () => { const p = prompt('Новый пароль (от 8 символов):'); if (!p) return; try { await api('/api/users/' + b.dataset.pw, { method: 'PUT', body: { password: p } }); toast('Пароль изменён'); } catch (er) { toast(er.message, true); } });
}

// ---------- Журнал ----------
async function viewLog() {
  const rows = await api('/api/audit');
  main().innerHTML = `<div class="top"><h1>Журнал действий</h1></div><div class="tablewrap"><table><thead><tr><th>Когда</th><th>Кто</th><th>Действие</th></tr></thead><tbody>
    ${rows.map(r => `<tr style="cursor:default"><td class="small muted" style="white-space:nowrap">${fmtDate(r.at)} ${r.at.slice(11, 16)}</td><td>${esc(r.user)}</td><td>${esc(r.action)}</td></tr>`).join('')}</tbody></table></div>`;
}

boot();
