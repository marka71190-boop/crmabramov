'use strict';
/* Раздел «Таблица» — вся база в виде электронной таблицы, прямо в админке.
   Сортировка по клику на заголовок, фильтр под каждым столбцом, выбор столбцов,
   правка двойным кликом по ячейке, итоги, копирование в буфер. */

const TBL = {
  sheet: 'clients',             // clients | visits
  sort: { key: 'card', dir: 1 },
  filters: {},
  hidden: new Set(JSON.parse(localStorageGet('abr_hidden_cols') || '[]')),
  rows: [],
};
function localStorageGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function localStorageSet(k, v) { try { localStorage.setItem(k, v); } catch { /* нет хранилища */ } }

const STATUS_T = { auto: 'Авто', regular: 'Постоянный', new: 'Новый' };
const PLAY_T = { solo: 'Один', company: 'Компания', '': '' };
const SRC_T = s => s === 'admin' ? 'Администратор' : s === 'bar' ? 'QR · бар' : s === 'reception' ? 'QR · ресепшен' : 'QR';

// Описание столбцов листа «Клиенты»
const CLIENT_COLS = [
  { key: 'card', title: '№ карты', w: 80, get: c => c.card, cls: 'cardno' },
  { key: 'last_name', title: 'Фамилия', w: 140, edit: 'text' },
  { key: 'first_name', title: 'Имя', w: 120, edit: 'text' },
  { key: 'phone', title: 'Телефон', w: 160, get: c => fmtPhone(c.phone), edit: 'phone' },
  { key: 'birth_date', title: 'Дата рождения', w: 120, get: c => c.birth_date ? fmtDate(c.birth_date) : '', sortVal: c => c.birth_date || '', edit: 'date' },
  { key: 'status', title: 'Статус', w: 120, get: c => c.is_regular ? 'Постоянный' : 'Новый', edit: 'status' },
  { key: 'visit_count', title: 'Визитов', w: 80, num: true, get: c => c.visit_count },
  { key: 'last_visit', title: 'Последний визит', w: 130, get: c => c.last_visit ? fmtDate(c.last_visit) : '', sortVal: c => c.last_visit || '' },
  { key: 'preferred_time', title: 'Удобное время', w: 170, get: c => c.preferred_time.split(',').filter(Boolean).join(', ') },
  { key: 'play_mode', title: 'Один / компания', w: 130, get: c => PLAY_T[c.play_mode] || '', edit: 'play' },
  { key: 'tier_name', title: 'Карта', w: 110, get: c => c.tier_name || '' },
  { key: 'discount_percent', title: 'Скидка %', w: 85, num: true, get: c => c.discount_percent },
  { key: 'comment', title: 'Комментарий', w: 260, edit: 'text' },
  { key: 'note_count', title: 'Заметок', w: 80, num: true, get: c => c.note_count },
  { key: 'source', title: 'Источник', w: 130, get: c => SRC_T(c.source) },
  { key: 'consent_at', title: 'Согласие на ПД', w: 150, get: c => c.consent_at ? fmtDate(c.consent_at) + ' ' + c.consent_at.slice(11, 16) : 'нет', sortVal: c => c.consent_at || '' },
  { key: 'ads_consent', title: 'Рассылка', w: 90, get: c => c.ads_consent ? 'да' : 'нет' },
  { key: 'created_at', title: 'В базе с', w: 110, get: c => fmtDate(c.created_at), sortVal: c => c.created_at },
];
const VISIT_COLS = [
  { key: 'visit_date', title: 'Дата', w: 110, get: v => fmtDate(v.visit_date), sortVal: v => v.visit_date + String(v.id).padStart(8, '0') },
  { key: 'card', title: '№ карты', w: 80, cls: 'cardno' },
  { key: 'client', title: 'Клиент', w: 200, get: v => v.last_name + ' ' + v.first_name },
  { key: 'phone', title: 'Телефон', w: 160, get: v => fmtPhone(v.phone) },
  { key: 'company_size', title: 'Человек', w: 80, num: true },
  { key: 'discount_percent', title: 'Скидка %', w: 85, num: true },
  { key: 'note', title: 'Заметка', w: 260 },
  { key: 'created_by', title: 'Отметил', w: 130 },
];
const cols = () => TBL.sheet === 'clients' ? CLIENT_COLS : VISIT_COLS;
const cellText = (col, r) => String(col.get ? col.get(r) : (r[col.key] ?? ''));
const sortVal = (col, r) => col.sortVal ? col.sortVal(r) : col.num ? Number(col.get ? col.get(r) : r[col.key]) || 0 : cellText(col, r).toLowerCase();

async function viewTable() {
  main().innerHTML = `
    <div class="top"><h1>Таблица</h1>
      <div class="seg" id="sheets"><button data-s="clients">Клиенты</button><button data-s="visits">Визиты</button></div>
      <button class="btn" id="colsbtn">Столбцы</button>
      <button class="btn" id="copy" title="Скопировать видимые строки — можно вставить в любую таблицу">Копировать</button>
      ${ME.role === 'owner' ? '<a class="btn" href="/api/export.csv">Скачать CSV</a>' : ''}
      <button class="btn" id="reset">Сбросить фильтры</button>
    </div>
    <div class="small muted" style="margin:-10px 0 12px">Данные берутся прямо из базы. Щёлкните по заголовку — сортировка; строка под заголовками — фильтр.
      ${'<span id="edithint">Двойной щелчок по ячейке — правка (фамилия, имя, телефон, дата рождения, статус, один/компания, комментарий).</span>'}</div>
    <div id="colmenu" class="card hidden" style="margin-bottom:12px;display:flex;flex-wrap:wrap;gap:6px"></div>
    <div class="sheet-wrap" id="sw"><div class="empty">Загрузка…</div></div>
    <div class="small muted" id="tstat" style="margin-top:8px"></div>`;
  $$('#sheets button').forEach(b => {
    b.classList.toggle('on', b.dataset.s === TBL.sheet);
    b.onclick = () => { TBL.sheet = b.dataset.s; TBL.filters = {}; TBL.sort = TBL.sheet === 'clients' ? { key: 'card', dir: 1 } : { key: 'visit_date', dir: -1 }; viewTable(); };
  });
  $('#edithint').classList.toggle('hidden', TBL.sheet !== 'clients');
  $('#reset').onclick = () => { TBL.filters = {}; renderSheet(); };
  $('#colsbtn').onclick = () => { $('#colmenu').classList.toggle('hidden'); renderColMenu(); };
  $('#copy').onclick = copySheet;
  TBL.rows = await api(TBL.sheet === 'clients' ? '/api/clients' : '/api/visits');
  renderSheet();
}

function renderColMenu() {
  $('#colmenu').innerHTML = cols().map(c => `<span class="chip ${TBL.hidden.has(TBL.sheet + c.key) ? '' : 'on'}" data-k="${c.key}">${c.title}</span>`).join('');
  $$('#colmenu .chip').forEach(ch => ch.onclick = () => {
    const k = TBL.sheet + ch.dataset.k;
    TBL.hidden.has(k) ? TBL.hidden.delete(k) : TBL.hidden.add(k);
    localStorageSet('abr_hidden_cols', JSON.stringify([...TBL.hidden]));
    renderColMenu(); renderSheet();
  });
}

function visibleRows() {
  const cs = cols();
  let rows = TBL.rows.filter(r => Object.entries(TBL.filters).every(([k, f]) => {
    if (!f) return true;
    const col = cs.find(c => c.key === k); if (!col) return true;
    const t = cellText(col, r).toLowerCase(), q = f.toLowerCase().trim();
    if (col.num && /^[<>]=?\s*\d+$/.test(q)) { // числа: >5, <=10
      const n = Number(t), v = Number(q.replace(/[^\d]/g, ''));
      return q.startsWith('>=') ? n >= v : q.startsWith('<=') ? n <= v : q[0] === '>' ? n > v : n < v;
    }
    if (col.key === 'phone') return t.replace(/\D/g, '').includes(q.replace(/\D/g, '')) || t.includes(q);
    return t.includes(q);
  }));
  const col = cs.find(c => c.key === TBL.sort.key);
  if (col) rows = [...rows].sort((a, b) => { const x = sortVal(col, a), y = sortVal(col, b); return (x > y ? 1 : x < y ? -1 : 0) * TBL.sort.dir; });
  return rows;
}

function renderSheet() {
  const sw = $('#sw'); if (!sw) return;
  const cs = cols().filter(c => !TBL.hidden.has(TBL.sheet + c.key));
  const rows = visibleRows();
  const sum = k => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  sw.innerHTML = `<table class="sheet"><thead>
    <tr><th class="rn">#</th>${cs.map(c => `<th data-k="${c.key}" style="min-width:${c.w}px" class="${c.num ? 'num' : ''}">${c.title}${TBL.sort.key === c.key ? (TBL.sort.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr>
    <tr class="filters"><th class="rn"></th>${cs.map(c => `<th><input size="3" data-f="${c.key}" value="${esc(TBL.filters[c.key] || '')}" placeholder="${c.num ? '>5' : 'фильтр'}"></th>`).join('')}</tr>
    </thead><tbody>
    ${rows.length ? rows.map((r, i) => `<tr data-id="${r.id}" data-cid="${r.client_id || r.id}"><td class="rn">${i + 1}</td>${cs.map(c =>
      `<td data-k="${c.key}" class="${c.num ? 'num' : ''} ${c.cls || ''} ${c.edit && TBL.sheet === 'clients' ? 'ed' : ''}" title="${esc(cellText(c, r))}">${esc(cellText(c, r))}</td>`).join('')}</tr>`).join('')
      : `<tr><td class="rn"></td><td colspan="${cs.length}" class="muted" style="padding:30px">Нет строк по этим фильтрам</td></tr>`}
    </tbody>
    <tfoot><tr><td class="rn">Σ</td>${cs.map(c => `<td class="${c.num ? 'num' : ''}">${
      c.key === cs[0].key ? `${rows.length} ${plural(rows.length, 'строка', 'строки', 'строк')}` :
      c.key === 'visit_count' || c.key === 'company_size' || c.key === 'note_count' ? sum(c.key) :
      c.key === 'discount_percent' && rows.length ? 'ср. ' + (sum(c.key) / rows.length).toFixed(1) : ''}</td>`).join('')}</tr></tfoot></table>`;
  $('#tstat').textContent = `Показано ${rows.length} из ${TBL.rows.length}`;

  $$('thead tr:first-child th[data-k]', sw).forEach(th => th.onclick = () => {
    TBL.sort = TBL.sort.key === th.dataset.k ? { key: th.dataset.k, dir: -TBL.sort.dir } : { key: th.dataset.k, dir: 1 };
    renderSheet();
  });
  $$('input[data-f]', sw).forEach(inp => inp.oninput = () => {
    TBL.filters[inp.dataset.f] = inp.value;
    const pos = inp.selectionStart, key = inp.dataset.f;
    renderSheet();
    const again = $(`input[data-f="${key}"]`); again.focus(); again.setSelectionRange(pos, pos);
  });
  // Открыть карточку — по клику на № карты; правка — двойной клик
  $$('tbody td[data-k=card]', sw).forEach(td => td.onclick = () => openClient(td.parentElement.dataset.cid));
  if (TBL.sheet === 'clients') $$('tbody td.ed', sw).forEach(td => td.ondblclick = () => editCell(td));
}

function editCell(td) {
  if (td.querySelector('input,select')) return;
  const id = td.parentElement.dataset.id, key = td.dataset.k;
  const col = CLIENT_COLS.find(c => c.key === key);
  const r = TBL.rows.find(x => String(x.id) === id);
  let html;
  if (col.edit === 'status') html = `<select>${Object.entries(STATUS_T).map(([v, t]) => `<option value="${v}" ${r.status_mode === v ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
  else if (col.edit === 'play') html = `<select><option value=""></option>${['solo', 'company'].map(v => `<option value="${v}" ${r.play_mode === v ? 'selected' : ''}>${PLAY_T[v]}</option>`).join('')}</select>`;
  else if (col.edit === 'date') html = `<input type="date" value="${esc(r.birth_date || '')}">`;
  else html = `<input value="${esc(col.edit === 'phone' ? fmtPhone(r.phone) : r[key])}">`;
  const old = td.innerHTML;
  td.innerHTML = html; td.classList.add('editing');
  const el = td.firstElementChild; el.focus(); if (el.select) el.select();
  if (col.edit === 'phone') phoneMask(el);
  let done = false;
  const finish = async save => {
    if (done) return; done = true;
    if (!save) { td.innerHTML = old; td.classList.remove('editing'); return; }
    const field = col.edit === 'status' ? 'status_mode' : key;
    const val = col.edit === 'date' ? (el.value || null) : el.value;
    try {
      await api('/api/clients/' + id, { method: 'PUT', body: { [field]: val } });
      TBL.rows = await api('/api/clients'); renderSheet(); toast('Сохранено');
    } catch (e) { toast(e.message, true); td.innerHTML = old; td.classList.remove('editing'); }
  };
  el.onkeydown = e => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') { e.stopPropagation(); finish(false); } };
  el.onblur = () => finish(true);
  if (el.tagName === 'SELECT') el.onchange = () => finish(true);
}

async function copySheet() {
  const cs = cols().filter(c => !TBL.hidden.has(TBL.sheet + c.key));
  const rows = visibleRows();
  const clean = s => String(s).replace(/[\t\r\n]+/g, ' ');
  const tsv = [cs.map(c => c.title).join('\t')].concat(rows.map(r => cs.map(c => clean(cellText(c, r))).join('\t'))).join('\n');
  try { await navigator.clipboard.writeText(tsv); toast(`Скопировано строк: ${rows.length}`); }
  catch { toast('Браузер не дал доступ к буферу обмена', true); }
}
