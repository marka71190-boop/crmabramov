'use strict';
/* Дизайны клубных карт «Абрамов» — общие для CRM и личного кабинета гостя */
const CARD_STYLES = {
  chalk: 'Голубой мел',
  wood: 'Орех и кий',
  felt: 'Зелёное сукно',
  duplet: 'Бордо и шары',
  master: 'Чёрное золото',
};
const cardEsc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// opts: { style, tier, card, name, pct, mini }
function clubCardHTML(o) {
  const st = CARD_STYLES[o.style] ? o.style : 'base';
  return `<div class="ccard t-${st}${o.mini ? ' mini' : ''}">
    <i class="orn"></i>
    <div class="cc-top"><span class="cc-brand"><i class="cc-mono"></i>АБРАМОВ</span>${o.tier ? `<span class="cc-tier">${cardEsc(String(o.tier).replace(/^Абрамов\s+/i, ''))}</span>` : ''}</div>
    <div class="cc-no">${cardEsc(o.card || '0000')}</div>
    <div class="cc-bot"><span class="cc-name">${cardEsc(o.name || '')}</span>
      ${o.pct != null ? `<span class="cc-pct"><small>скидка</small>${cardEsc(o.pct)}%</span>` : ''}</div>
  </div>`;
}
