'use strict';
/* Baaki: one job — make sure every fee, rent or bill gets paid on time.
   Everything lives on the owner's phone (localStorage). No server, no signup.
   Reminders go out from the owner's own WhatsApp (tap-to-send, wa.me links). */

const KEY = 'baaki.v1';
const $ = s => document.querySelector(s);
let S = load();
let view = 'today';
let query = '';
let undoState = null;
let toastTimer = null;
let queue = null;

/* ---------- storage ---------- */
function blank() { return { v: 1, settings: null, members: [], payments: [] }; }
function valid(d) { return !!d && typeof d === 'object' && Array.isArray(d.members) && Array.isArray(d.payments); }
function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return blank();
    const d = JSON.parse(raw);
    return valid(d) ? d : blank();
  } catch (e) { return blank(); }
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(S)); return true; }
  catch (e) { toast(t('saveFail')); return false; }
}

/* ---------- words ---------- */
function guessLang() { const n = (navigator.language || 'en').slice(0, 2); return UI[n] ? n : 'en'; }
let setupLang = null;   // language picked on the welcome screen, before settings exist
const L = () => (S.settings && S.settings.lang) || setupLang || guessLang();
function t(k, ...a) { const v = UI[L()][k] !== undefined ? UI[L()][k] : UI.en[k]; return typeof v === 'function' ? v(...a) : v; }
const btype = () => BIZ_TYPES[(S.settings && S.settings.type) || 'gym'] || BIZ_TYPES.gym;
const person = () => btype().person[L()];
const dueWord = (lang = L()) => btype().due[lang];

/* ---------- helpers ---------- */
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
function money(n) { return Math.round(Number(n) || 0).toLocaleString('en-IN'); }
function iso(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function parseISO(s) { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); }
function todayISO() { return iso(new Date()); }
function daysFromToday(s) { return Math.round((parseISO(s) - parseISO(todayISO())) / 86400000); }
function addDays(s, n) { const d = parseISO(s); d.setDate(d.getDate() + n); return iso(d); }
function addMonths(s, n) {
  const d = parseISO(s); const day = d.getDate();
  d.setDate(1); d.setMonth(d.getMonth() + n);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, last));
  return iso(d);
}
function fmtDate(s, lang = L()) {
  try { return new Intl.DateTimeFormat(lang + '-IN', { day: 'numeric', month: 'short' }).format(parseISO(s)); }
  catch (e) { return s; }
}
function monthKey(s) { return String(s).slice(0, 7); }
function monthLabel(key, lang = L()) {
  try { return new Intl.DateTimeFormat(lang + '-IN', { month: 'short' }).format(parseISO(key + '-01')); }
  catch (e) { return key; }
}
function normPhone(p) {
  let d = String(p || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '0') d = d.slice(1);
  if (d.length === 10) d = '91' + d;
  return d;
}
function validPhone(d) { return /^91[6-9]\d{9}$/.test(d) || (!d.startsWith('91') && d.length >= 11 && d.length <= 15); }
function showPhone(d) { return /^91\d{10}$/.test(d) ? '+91 ' + d.slice(2, 7) + ' ' + d.slice(7) : (d ? '+' + d : ''); }
const UPI_RE = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$/;
function firstName(n) { return String(n || '').trim().split(/\s+/)[0]; }

/* ---------- domain ---------- */
const active = () => S.members.filter(m => m.active !== false);
const byId = id => S.members.find(m => m.id === id);
function status(m) {
  const d = daysFromToday(m.due);
  if (d < 0) return { k: 'late', days: -d };
  if (d === 0) return { k: 'today', days: 0 };
  if (d <= 3) return { k: 'soon', days: d };
  return { k: 'ok', days: d };
}
function statusText(m) {
  const st = status(m);
  if (st.k === 'late') return t('daysLate', st.days);
  if (st.k === 'today') return t('dueToday');
  if (st.k === 'soon') return t('inDays', st.days);
  return t('onDate', fmtDate(m.due));
}
function remindedToday(m) { return m.lastReminded === todayISO(); }
function monthPaid(key = monthKey(todayISO())) { return S.payments.filter(p => monthKey(p.date) === key); }
function sum(list, f) { return list.reduce((a, x) => a + (Number(f(x)) || 0), 0); }

/* ---------- WhatsApp + UPI ---------- */
function hosted() { return location.protocol === 'https:' && !/^(localhost|127\.|\[::1\])/.test(location.hostname); }
function payBase() { return location.origin + location.pathname.replace(/[^/]*$/, '') + 'pay.html'; }
function payLink(m, amount) {
  const s = S.settings;
  if (!s || !s.upi) return null;
  const p = new URLSearchParams({ pa: s.upi, pn: s.biz, am: String(amount == null ? m.amount : amount), tn: (m.name + ' ' + btype().due.en).slice(0, 50), l: L() });
  return payBase() + '#' + p.toString();
}
function whoFor(m) {
  return m.parent && m.parent.trim()
    ? { who: firstName(m.parent), forWhom: firstName(m.name) }
    : { who: firstName(m.name), forWhom: '' };
}
function reminderText(m) {
  const s = S.settings, lang = L(), T = MSG[lang], st = status(m);
  const v = Object.assign(whoFor(m), { biz: s.biz, amt: money(m.amount), due: dueWord(lang), date: fmtDate(m.due, lang), days: st.days });
  const lines = [st.k === 'late' ? T.late(v) : T.remind(v)];
  const link = hosted() ? payLink(m) : null;
  if (link) lines.push(T.pay(link));
  if (s.upi) lines.push(T.upi(s.upi));
  lines.push(T.thanks);
  let txt = lines.join('\n');
  if (s.footer) txt += '\n\n' + FOOTER;
  return txt;
}
function receiptText(m, p) {
  const s = S.settings, lang = L();
  const v = Object.assign(whoFor(m), { biz: s.biz, amt: money(p.amount), date: fmtDate(p.date, lang), next: fmtDate(m.due, lang) });
  let txt = MSG[lang].receipt(v);
  if (s.footer) txt += '\n\n' + FOOTER;
  return txt;
}
function waLink(phone, text) { return 'https://wa.me/' + (phone || '') + '?text=' + encodeURIComponent(text); }
function openWA(m, text) { window.open(waLink(m.phone, text), '_blank', 'noopener'); }

/* ---------- icons ---------- */
const ICON = {
  today: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4"/></svg>',
  list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 4v16M9 6h11M9 10h11M9 14h11M9 18h11"/></svg>',
  report: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 20h16M7 16v-5M12 16V7M17 16v-8"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg>',
  mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  wa: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 20l1.3-4A8 8 0 1 1 8 18.7z"/><path d="M9 9.5c.5 2 2.5 4 4.5 4.5l1-1 2 1c-.3 1.2-1.3 2-2.5 1.8-3-.5-5.8-3.3-6.3-6.3C7.5 8.3 8.3 7.3 9.5 7l1 2z"/></svg>',
};

/* ---------- render ---------- */
function render() {
  document.documentElement.lang = L();
  document.body.classList.toggle('hi', L() === 'hi');
  if (!S.settings) { renderSetup(); return; }
  renderTop();
  const v = { today: renderToday, list: renderList, report: renderReport, settings: renderSettings }[view] || renderToday;
  $('#view').innerHTML = v();
  renderNav();
}

function renderTop() {
  $('#top').innerHTML = `<h1 class="brand">${esc(S.settings.biz)}<small>Baaki · ${esc(btype()[L()])}</small></h1>
    <span class="today-date">${esc(new Intl.DateTimeFormat(L() + '-IN', { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date()))}</span>`;
}

function renderNav() {
  const items = [['today', 'navToday'], ['list', 'navList'], ['report', 'navReport'], ['settings', 'navSettings']];
  const nav = $('#nav');
  nav.hidden = false;
  nav.innerHTML = '<div class="inner">' + items.map(([k, label]) =>
    `<button data-act="nav" data-view="${k}" ${view === k ? 'aria-current="page"' : ''}>${ICON[k]}<span>${esc(t(label))}</span></button>`).join('') + '</div>';
}

function row(m, withActions) {
  const st = status(m);
  const tag = m.sample ? `<span class="tag">${esc(t('sampleTag'))}</span>` : '';
  const rem = remindedToday(m) ? ` · <span class="reminded">${esc(t('remindedToday'))}</span>` : '';
  const acts = withActions ? `<div class="acts">
      <button class="btn remind" data-act="remind" data-id="${m.id}">${ICON.wa}${esc(t('remind'))}</button>
      <button class="btn paid" data-act="pay" data-id="${m.id}">${esc(t('paid'))}</button></div>` : '';
  return `<li class="row st-${st.k}">
    <button class="who" data-act="edit" data-id="${m.id}"><b>${esc(m.name)}${tag}</b><span class="sub"><span class="st">${esc(statusText(m))}</span>${rem}</span></button>
    <div class="amt">₹${money(m.amount)}</div>${acts}</li>`;
}

function quickBox() {
  return `<form class="quick" data-form="quick">
      <input id="quick" name="q" autocomplete="off" placeholder="${esc(t('quickPh'))}" aria-label="${esc(t('quickPh'))}">
      <button type="button" class="icon-btn" data-act="voice" aria-label="Voice">${ICON.mic}</button>
    </form>`;
}

function emptyState() {
  return `<div class="empty"><h2>${esc(t('emptyTitle'))}</h2><p>${esc(t('emptyBody'))}</p>
    <div class="stack">
      <button class="btn primary" data-act="add">${esc(t('addP', person()))}</button>
      <button class="btn" data-act="paste">${esc(t('paste'))}</button>
      <button class="btn ghost" data-act="sample">${esc(t('sample'))}</button>
    </div></div>`;
}

function renderToday() {
  const ms = active();
  if (!ms.length) return emptyState();
  const g = { late: [], today: [], soon: [] };
  ms.forEach(m => { const k = status(m).k; if (g[k]) g[k].push(m); });
  g.late.sort((a, b) => a.due.localeCompare(b.due));
  g.soon.sort((a, b) => a.due.localeCompare(b.due));
  const dueList = g.late.concat(g.today);
  const toCollect = sum(dueList, m => m.amount);
  const got = sum(monthPaid(), p => p.amount);
  const pending = dueList.filter(m => !remindedToday(m)).length;
  const sec = (k, label, list) => list.length
    ? `<h2 class="sec ${k}"><span>${esc(t(label))}</span><span class="count">${list.length} · ₹${money(sum(list, m => m.amount))}</span></h2><ul class="ledger">${list.map(m => row(m, true)).join('')}</ul>` : '';
  return `<div class="totals">
      <div class="total due"><span>${esc(t('toCollect'))}</span><b>₹${money(toCollect)}</b></div>
      <div class="total got"><span>${esc(t('collectedMonth'))}</span><b>₹${money(got)}</b></div>
    </div>
    ${quickBox()}
    ${dueList.length ? `<button class="btn primary remind-all" data-act="remindAll">${ICON.wa}${esc(t('remindAll', pending || dueList.length))}</button>` : ''}
    ${sec('late', 'late', g.late)}${sec('today', 'dueToday', g.today)}${sec('soon', 'soon', g.soon)}
    ${!dueList.length && !g.soon.length ? `<div class="note-card">${esc(t('nothingDue'))}</div>` : ''}`;
}

function renderList() {
  const q = query.trim().toLowerCase();
  const qd = q.replace(/\D/g, '');
  let ms = active().slice().sort((a, b) => a.due.localeCompare(b.due));
  if (q) ms = ms.filter(m => m.name.toLowerCase().includes(q) || (m.parent || '').toLowerCase().includes(q) || (qd.length >= 3 && (m.phone || '').includes(qd)));
  return `<input class="search" type="search" data-input="search" value="${esc(query)}" placeholder="${esc(t('search'))}" aria-label="${esc(t('search'))}">
    <div class="list-actions">
      <button class="btn primary" data-act="add">${esc(t('addP', person()))}</button>
      <button class="btn" data-act="paste">${esc(t('paste'))}</button>
    </div>
    <h2 class="sec"><span>${esc(t('all'))}</span><span class="count">${ms.length}</span></h2>
    ${ms.length ? `<ul class="ledger">${ms.map(m => row(m, false)).join('')}</ul>`
      : `<div class="note-card">${esc(active().length ? t('noMatch') : t('emptyBody'))}</div>`}`;
}

function renderReport() {
  const now = todayISO();
  const months = [];
  for (let i = 5; i >= 0; i--) months.push(monthKey(addMonths(now.slice(0, 7) + '-01', -i)));
  const totals = months.map(k => sum(monthPaid(k), p => p.amount));
  const max = Math.max(1, ...totals);
  const thisMonth = monthPaid();
  const pendingList = active().filter(m => status(m).k === 'late' || status(m).k === 'today');
  const recent = S.payments.slice().sort((a, b) => (b.date + b.id).localeCompare(a.date + a.id)).slice(0, 12);
  return `<div class="totals">
      <div class="total got"><span>${esc(t('collectedMonth'))}</span><b>₹${money(sum(thisMonth, p => p.amount))}</b></div>
      <div class="total due"><span>${esc(t('outstanding'))}</span><b>₹${money(sum(pendingList, m => m.amount))}</b></div>
      <div class="total"><span>${esc(t('paidCount'))}</span><b>${new Set(thisMonth.map(p => p.memberId)).size}</b></div>
      <div class="total"><span>${esc(t('peopleDue'))}</span><b>${pendingList.length}</b></div>
    </div>
    <h2 class="sec"><span>${esc(t('last6'))}</span></h2>
    <div class="bars">${months.map((k, i) => `<div class="bar"><span>${esc(monthLabel(k))}</span><i style="width:${Math.round(totals[i] / max * 100)}%"></i><b>₹${money(totals[i])}</b></div>`).join('')}</div>
    <h2 class="sec"><span>${esc(t('recent'))}</span></h2>
    ${recent.length ? `<div class="ledger">${recent.map(p => { const m = byId(p.memberId); return `<div class="pay-row"><div>${esc(m ? m.name : '—')} <span>· ${esc(fmtDate(p.date))} · ${esc(p.mode === 'cash' ? t('cash') : t('upi'))}</span></div><b>₹${money(p.amount)}</b></div>`; }).join('')}</div>`
      : `<div class="note-card">${esc(t('noPayments'))}</div>`}`;
}

function langSeg(cur) {
  return `<div class="seg" role="radiogroup" aria-label="${esc(t('language'))}">
    ${[['gu', 'ગુજરાતી'], ['hi', 'हिंदी'], ['en', 'English']].map(([k, n]) =>
      `<label><input type="radio" name="lang" value="${k}" ${cur === k ? 'checked' : ''}><span>${n}</span></label>`).join('')}</div>`;
}
function typeSelect(cur) {
  return `<select name="type">${Object.keys(BIZ_TYPES).map(k => `<option value="${k}" ${cur === k ? 'selected' : ''}>${esc(BIZ_TYPES[k][L()])}</option>`).join('')}</select>`;
}

function renderSettings() {
  const s = S.settings;
  const hasSample = S.members.some(m => m.sample);
  return `<form data-form="settings">
    <div class="settings-group">
      <label class="field"><span>${esc(t('language'))}</span>${langSeg(s.lang)}</label>
      <label class="field"><span>${esc(t('bizName'))}</span><input name="biz" value="${esc(s.biz)}" maxlength="40" required></label>
      <label class="field"><span>${esc(t('bizType'))}</span>${typeSelect(s.type)}</label>
      <label class="field"><span>${esc(t('upiId'))}</span><input name="upi" value="${esc(s.upi || '')}" placeholder="yourname@okaxis" autocapitalize="off" autocomplete="off" spellcheck="false" inputmode="email"><span class="hint">${esc(t('upiHint'))}</span><span class="err" data-err="upi" hidden></span></label>
      ${hosted() ? '' : `<div class="notice">${esc(t('payLinkOff'))}</div>`}
      <label class="check"><input type="checkbox" name="footer" ${s.footer ? 'checked' : ''}><span>${esc(t('footer'))}</span></label>
    </div>
    </form>
    <div class="settings-group">
      <h3>${esc(t('backup'))}</h3>
      <p class="small">${esc(t('backupHint'))}</p>
      <div class="btn-row"><button class="btn" data-act="export">${esc(t('exportBtn'))}</button>
      <button class="btn" data-act="restore">${esc(t('importBtn'))}</button></div>
      <input type="file" id="restoreFile" accept="application/json,.json" hidden>
    </div>
    <div class="settings-group">
      ${hasSample ? `<button class="btn block" style="margin-top:14px" data-act="removeSample">${esc(t('removeSample'))}</button>` : ''}
      <button class="btn danger block" style="margin-top:14px" data-act="wipe">${esc(t('wipe'))}</button>
    </div>
    <div class="links"><a href="privacy.html">${esc(t('privacy'))}</a><a href="terms.html">${esc(t('terms'))}</a></div>
    <p class="small" style="text-align:center">Baaki 0.1 · ${S.members.length} · ${S.payments.length}</p>`;
}

function renderSetup() {
  $('#nav').hidden = true;
  $('#top').innerHTML = '';
  const lang = L();
  $('#view').innerHTML = `<div class="welcome"><h1 class="brand">Baaki</h1>
      <p class="tagline">${esc(t('welcome'))}</p><p>${esc(t('welcomeSub'))}</p></div>
    <form data-form="setup" novalidate>
      <label class="field"><span>${esc(t('language'))}</span>${langSeg(lang)}</label>
      <label class="field"><span>${esc(t('bizName'))}</span><input name="biz" maxlength="40" placeholder="Shakti Gym" autocomplete="organization"><span class="err" data-err="biz" hidden></span></label>
      <label class="field"><span>${esc(t('bizType'))}</span>${typeSelect('gym')}</label>
      <label class="field"><span>${esc(t('upiId'))}</span><input name="upi" placeholder="yourname@okaxis" autocapitalize="off" autocomplete="off" spellcheck="false" inputmode="email"><span class="hint">${esc(t('upiHint'))}</span><span class="err" data-err="upi" hidden></span></label>
      <button class="btn primary block" style="margin-top:22px">${esc(t('start'))}</button>
    </form>`;
}

/* ---------- sheet + toast ---------- */
function openSheet(html) {
  const sh = $('#sheet');
  sh.querySelector('.sheet-card').innerHTML = html;
  sh.hidden = false;
  const f = sh.querySelector('input:not([type=hidden]):not([type=radio]), textarea, .btn.primary, .btn.wa');
  if (f) setTimeout(() => f.focus(), 30);
}
function closeSheet() { $('#sheet').hidden = true; queue = null; render(); }
function toast(msg, undo) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>` + (undo ? `<button data-act="undo">${esc(t('undo'))}</button>` : '');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, undo ? 7000 : 2600);
}
function fieldErr(form, name, msg) {
  const e = form.querySelector(`[data-err="${name}"]`);
  if (!e) return;
  e.textContent = msg || ''; e.hidden = !msg;
  const f = e.closest('.field'); if (f) f.classList.toggle('bad', !!msg);
}

/* ---------- member form ---------- */
function memberForm(m) {
  const isNew = !m;
  m = m || { name: '', phone: '', amount: '', cycle: 1, due: todayISO(), parent: '', note: '' };
  const showParent = (S.settings.type === 'class' || S.settings.type === 'yoga' || (m.parent || '').trim());
  const pays = isNew ? [] : S.payments.filter(p => p.memberId === m.id).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8);
  openSheet(`<h2>${esc(isNew ? t('addP', person()) : m.name)}</h2>
    <form data-form="member" data-id="${isNew ? '' : m.id}" novalidate>
      <label class="field"><span>${esc(t('name'))}</span><input name="name" value="${esc(m.name)}" maxlength="60" autocomplete="off"><span class="err" data-err="name" hidden></span></label>
      ${showParent ? `<label class="field"><span>${esc(t('parent'))}</span><input name="parent" value="${esc(m.parent || '')}" maxlength="60" autocomplete="off"><span class="hint">${esc(t('parentHint'))}</span></label>` : ''}
      <label class="field"><span>${esc(t('phone'))}</span><input name="phone" type="tel" inputmode="tel" value="${esc(m.phone ? showPhone(m.phone) : '')}" placeholder="98765 43210" autocomplete="off"><span class="err" data-err="phone" hidden></span></label>
      <label class="field"><span>${esc(t('amount'))}</span><input name="amount" inputmode="numeric" value="${esc(m.amount)}" placeholder="1500"><span class="err" data-err="amount" hidden></span></label>
      <label class="field"><span>${esc(t('cycle'))}</span><select name="cycle">${[1, 3, 6, 12].map(c => `<option value="${c}" ${Number(m.cycle) === c ? 'selected' : ''}>${esc(t('c' + c))}</option>`).join('')}</select></label>
      <label class="field"><span>${esc(t('nextDue'))}</span><input name="due" type="date" value="${esc(m.due)}"><span class="err" data-err="due" hidden></span></label>
      <label class="field"><span>${esc(t('note'))}</span><input name="note" value="${esc(m.note || '')}" maxlength="120" autocomplete="off"></label>
      <div class="btn-row"><button type="button" class="btn" data-act="closeSheet">${esc(t('cancel'))}</button><button class="btn primary">${esc(t('save'))}</button></div>
      ${isNew ? '' : `<div class="btn-row"><button type="button" class="btn paid" data-act="pay" data-id="${m.id}">${esc(t('markPaid'))}</button><button type="button" class="btn danger" data-act="delete" data-id="${m.id}">${esc(t('delete'))}</button></div>
        <h2 class="sec"><span>${esc(t('history'))}</span></h2>
        ${pays.length ? `<div class="ledger">${pays.map(p => `<div class="pay-row"><div>${esc(fmtDate(p.date))} <span>· ${esc(p.mode === 'cash' ? t('cash') : t('upi'))}</span></div><b>₹${money(p.amount)}</b></div>`).join('')}</div>` : `<p class="small">${esc(t('noPayments'))}</p>`}`}
    </form>`);
}

function saveMember(form) {
  const fd = new FormData(form);
  const name = String(fd.get('name') || '').trim();
  const phone = normPhone(fd.get('phone'));
  const amount = Number(String(fd.get('amount') || '').replace(/[^\d.]/g, ''));
  const due = String(fd.get('due') || '');
  let ok = true;
  fieldErr(form, 'name', name ? '' : t('required')); if (!name) ok = false;
  const existing = form.dataset.id ? byId(form.dataset.id) : null;
  const phoneOk = validPhone(phone) || (existing && existing.sample && !phone);
  fieldErr(form, 'phone', phoneOk ? '' : t('badPhone')); if (!phoneOk) ok = false;
  fieldErr(form, 'amount', amount > 0 ? '' : t('badAmount')); if (!(amount > 0)) ok = false;
  fieldErr(form, 'due', /^\d{4}-\d{2}-\d{2}$/.test(due) ? '' : t('badDate')); if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) ok = false;
  if (!ok) { const bad = form.querySelector('.field.bad input, .field.bad select'); if (bad) bad.focus(); return; }
  const data = { name, phone, amount: Math.round(amount), cycle: Number(fd.get('cycle')) || 1, due, parent: String(fd.get('parent') || '').trim(), note: String(fd.get('note') || '').trim() };
  if (existing) Object.assign(existing, data);
  else S.members.push(Object.assign({ id: uid(), active: true, created: todayISO() }, data));
  if (save()) { closeSheet(); toast(t('saved')); }
}

/* ---------- payments ---------- */
function payForm(id, amount) {
  const m = byId(id); if (!m) return;
  openSheet(`<h2>${esc(m.name)}</h2><p class="lead">${esc(statusText(m))} · ₹${money(m.amount)}</p>
    <form data-form="pay" data-id="${m.id}" novalidate>
      <label class="field"><span>${esc(t('amount'))}</span><input name="amount" inputmode="numeric" value="${esc(amount || m.amount)}"><span class="err" data-err="amount" hidden></span></label>
      <div class="field"><span>${esc(t('mode'))}</span><div class="seg">
        <label><input type="radio" name="mode" value="upi" checked><span>${esc(t('upi'))}</span></label>
        <label><input type="radio" name="mode" value="cash"><span>${esc(t('cash'))}</span></label></div></div>
      <label class="field"><span>${esc(t('date'))}</span><input name="date" type="date" value="${todayISO()}" max="${todayISO()}"></label>
      <div class="btn-row"><button type="button" class="btn" data-act="closeSheet">${esc(t('cancel'))}</button><button class="btn primary">${esc(t('markPaid'))}</button></div>
    </form>`);
}

function savePayment(form) {
  const m = byId(form.dataset.id); if (!m) return;
  const fd = new FormData(form);
  const amount = Math.round(Number(String(fd.get('amount') || '').replace(/[^\d.]/g, '')));
  if (!(amount > 0)) { fieldErr(form, 'amount', t('badAmount')); return; }
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(fd.get('date'))) ? String(fd.get('date')) : todayISO();
  const p = { id: uid(), memberId: m.id, amount, mode: fd.get('mode') === 'cash' ? 'cash' : 'upi', date };
  if (m.sample) p.sample = true;
  const prevDue = m.due;
  S.payments.push(p);
  m.due = addMonths(m.due, Number(m.cycle) || 1);
  if (!save()) return;
  undoState = { payId: p.id, memberId: m.id, due: prevDue };
  const canSend = !!m.phone || m.sample;
  openSheet(`<h2>₹${money(amount)} · ${esc(m.name)}</h2><p class="lead">${esc(t('paidSaved', fmtDate(m.due)))}</p>
    <div class="preview">${esc(receiptText(m, p))}</div>
    ${canSend ? `<button class="btn wa block" style="margin-top:14px" data-act="receipt" data-id="${m.id}" data-pay="${p.id}">${ICON.wa}${esc(t('sendReceipt'))}</button>` : ''}
    <div class="btn-row"><button class="btn ghost" data-act="undo">${esc(t('undo'))}</button><button class="btn" data-act="closeSheet">${esc(t('done'))}</button></div>`);
}

function undo() {
  if (!undoState) return;
  const m = byId(undoState.memberId);
  S.payments = S.payments.filter(p => p.id !== undoState.payId);
  if (m) m.due = undoState.due;
  undoState = null;
  save();
  $('#sheet').hidden = true; $('#toast').hidden = true;
  render(); toast(t('undone'));
}

/* ---------- remind ---------- */
function remindOne(id) {
  const m = byId(id); if (!m) return;
  openWA(m, reminderText(m));
  m.lastReminded = todayISO(); save(); render();
}
function startQueue() {
  const list = active().filter(m => ['late', 'today'].includes(status(m).k)).sort((a, b) => a.due.localeCompare(b.due));
  const fresh = list.filter(m => !remindedToday(m));
  queue = { ids: (fresh.length ? fresh : list).map(m => m.id), i: 0 };
  showQueue();
}
function showQueue() {
  if (!queue) return;
  if (queue.i >= queue.ids.length) {
    openSheet(`<h2>${esc(t('allSent'))}</h2><div class="btn-row"><button class="btn primary" data-act="closeSheet">${esc(t('done'))}</button></div>`);
    return;
  }
  const m = byId(queue.ids[queue.i]);
  if (!m) { queue.i++; return showQueue(); }
  openSheet(`<p class="progress">${esc(t('of', queue.i + 1, queue.ids.length))}</p>
    <h2>${esc(m.name)} · ₹${money(m.amount)}</h2><p class="lead">${esc(statusText(m))}</p>
    <div class="preview">${esc(reminderText(m))}</div>
    <button class="btn wa block" style="margin-top:14px" data-act="queueSend">${ICON.wa}${esc(t('sendTo', firstName(m.parent || m.name)))}</button>
    <div class="btn-row"><button class="btn" data-act="queueSkip">${esc(t('skip'))}</button><button class="btn ghost" data-act="closeSheet">${esc(t('cancel'))}</button></div>`);
}

/* ---------- quick box + voice ---------- */
function parseQuick(text) {
  const numM = String(text).match(/\d[\d,]*/);
  const amount = numM ? Number(numM[0].replace(/,/g, '')) : null;
  const words = String(text).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  let best = null, score = 0;
  active().forEach(m => {
    const toks = (m.name + ' ' + (m.parent || '')).toLowerCase().split(/\s+/).filter(Boolean);
    let s = 0;
    toks.forEach(tk => { if (words.includes(tk)) s += 1; else if (tk.length >= 4 && words.some(w => w.length >= 3 && (tk.startsWith(w) || w.startsWith(tk.slice(0, 4))))) s += 0.6; });
    if (s > 0 && amount && Number(m.amount) === amount) s += 0.5;
    if (s > score) { score = s; best = m; }
  });
  return { member: best, amount };
}
function runQuick(texts) {
  for (const tx of texts) {
    const r = parseQuick(tx);
    if (r.member) { payForm(r.member.id, r.amount && r.amount > 0 ? r.amount : null); return; }
  }
  toast(t('notFound'));
}
let rec = null;
function voice(btn) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { toast(t('noVoice')); return; }
  if (rec) { rec.stop(); return; }
  rec = new SR();
  rec.lang = 'en-IN';            // names are stored in English letters; Indian English handles "Rahul 1500 aapya"
  rec.interimResults = false;
  rec.maxAlternatives = 4;
  btn.classList.add('on'); toast(t('listening'));
  rec.onresult = e => {
    const alts = Array.from(e.results[0]).map(a => a.transcript);
    const q = $('#quick'); if (q) q.value = alts[0] || '';
    runQuick(alts);
  };
  rec.onerror = () => toast(t('notFound'));
  rec.onend = () => { btn.classList.remove('on'); rec = null; };
  try { rec.start(); } catch (e) { btn.classList.remove('on'); rec = null; toast(t('noVoice')); }
}

/* ---------- import from Excel paste ---------- */
function parseDateAny(s) {
  s = String(s || '').trim(); let m;
  const mk = (y, mo, d) => { const dt = new Date(y, mo - 1, d); return dt.getMonth() === mo - 1 && dt.getDate() === d ? iso(dt) : null; };
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) return mk(+m[1], +m[2], +m[3]);
  if ((m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/))) { let y = +m[3]; if (y < 100) y += 2000; return mk(y, +m[2], +m[1]); }
  return null;
}
function parseImport(txt) {
  const ok = [], bad = [];
  String(txt || '').split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const cells = (line.includes('\t') ? line.split('\t') : line.split(/[,;]/)).map(c => c.trim());
    const [name, phoneRaw, amtRaw, dueRaw] = cells;
    const amount = Number(String(amtRaw || '').replace(/[^\d.]/g, ''));
    if (i === 0 && !(amount > 0)) return;               // header row
    const phone = normPhone(phoneRaw);
    if (!name || !validPhone(phone) || !(amount > 0)) { bad.push(i + 1); return; }
    ok.push({ name, phone, amount: Math.round(amount), due: parseDateAny(dueRaw) || todayISO() });
  });
  return { ok, bad };
}
function pasteForm() {
  openSheet(`<h2>${esc(t('paste'))}</h2><p class="lead">${esc(t('importHint'))}</p>
    <form data-form="paste">
      <label class="field"><textarea name="rows" data-input="paste" placeholder="Rahul Patel, 9876543210, 1500, 05/12/2026"></textarea></label>
      <p class="small" data-out="pasteInfo">${esc(t('importPreview', 0, 0))}</p>
      <div class="btn-row"><button type="button" class="btn" data-act="closeSheet">${esc(t('cancel'))}</button><button class="btn primary" data-out="pasteBtn">${esc(t('importDo', 0))}</button></div>
    </form>`);
}
function doImport(form) {
  const r = parseImport(new FormData(form).get('rows'));
  if (!r.ok.length) return;
  r.ok.forEach(x => S.members.push(Object.assign({ id: uid(), active: true, cycle: 1, parent: '', note: '', created: todayISO() }, x)));
  if (save()) { closeSheet(); toast(t('imported', r.ok.length)); }
}

/* ---------- sample data (no phone numbers, so nothing reaches a real person) ---------- */
function addSample() {
  const T = todayISO();
  const rows = [['Rahul Patel', 1500, 1, -5], ['Neha Shah', 4000, 3, 0], ['Amit Desai', 1500, 1, 0], ['Priya Mehta', 1200, 1, -12],
                ['Kunal Joshi', 1500, 1, 2], ['Riya Trivedi', 2000, 1, 1], ['Hardik Parmar', 1500, 1, 9], ['Sneha Rao', 1200, 1, 20]];
  rows.forEach(([name, amount, cycle, off]) => {
    const id = uid();
    const due = addDays(T, off);
    S.members.push({ id, name, phone: '', amount, cycle, due, parent: '', note: '', active: true, sample: true, created: T });
    // past payments: one per cycle before the current due date
    for (let k = 1; k <= 5; k++) {
      const date = addMonths(due, -k * cycle);
      if (date > T || date < addMonths(T, -6)) continue;
      if (k > 1 && (name.length + k) % 4 === 0) continue;   // a few gaps so the report looks real
      S.payments.push({ id: uid(), memberId: id, amount, mode: k % 2 ? 'upi' : 'cash', date, sample: true });
    }
  });
  save(); render();
}
function removeSample() {
  const ids = new Set(S.members.filter(m => m.sample).map(m => m.id));
  S.members = S.members.filter(m => !m.sample);
  S.payments = S.payments.filter(p => !p.sample && !ids.has(p.memberId));
  save(); render();
}

/* ---------- backup ---------- */
function exportBackup() {
  const name = 'baaki-backup-' + todayISO() + '.json';
  const blob = new Blob([JSON.stringify(S, null, 1)], { type: 'application/json' });
  const file = typeof File === 'function' ? new File([blob], name, { type: 'application/json' }) : null;
  if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file], title: name }).catch(() => {});
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function restoreBackup(file) {
  const r = new FileReader();
  r.onload = () => {
    try {
      const d = JSON.parse(r.result);
      if (!valid(d) || !d.settings) throw new Error('bad');
      if (!confirm(t('restoreConfirm'))) return;
      S = d; save(); view = 'today'; render(); toast(t('restored'));
    } catch (e) { toast(t('badBackup')); }
  };
  r.readAsText(file);
}

/* ---------- events ---------- */
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act, id = el.dataset.id;
  switch (act) {
    case 'nav': view = el.dataset.view; query = ''; render(); window.scrollTo(0, 0); break;
    case 'closeSheet': closeSheet(); break;
    case 'add': memberForm(null); break;
    case 'edit': memberForm(byId(id)); break;
    case 'paste': pasteForm(); break;
    case 'sample': addSample(); break;
    case 'removeSample': removeSample(); break;
    case 'remind': remindOne(id); break;
    case 'pay': payForm(id); break;
    case 'receipt': { const m = byId(id), p = S.payments.find(x => x.id === el.dataset.pay); if (m && p) openWA(m, receiptText(m, p)); closeSheet(); break; }
    case 'undo': undo(); break;
    case 'remindAll': startQueue(); break;
    case 'queueSend': { const m = byId(queue.ids[queue.i]); if (m) { openWA(m, reminderText(m)); m.lastReminded = todayISO(); save(); } queue.i++; showQueue(); break; }
    case 'queueSkip': queue.i++; showQueue(); break;
    case 'voice': voice(el); break;
    case 'delete': { const m = byId(id); if (m && confirm(t('confirmDelete', m.name))) { S.members = S.members.filter(x => x.id !== id); S.payments = S.payments.filter(p => p.memberId !== id); save(); closeSheet(); toast(t('deleted')); } break; }
    case 'export': exportBackup(); break;
    case 'restore': $('#restoreFile').click(); break;
    case 'wipe': if (confirm(t('wipeConfirm'))) { S = blank(); try { localStorage.removeItem(KEY); } catch (x) {} view = 'today'; render(); } break;
  }
});

document.addEventListener('submit', e => {
  const f = e.target; e.preventDefault();
  switch (f.dataset.form) {
    case 'quick': { const v = new FormData(f).get('q'); if (String(v || '').trim()) runQuick([String(v)]); break; }
    case 'member': saveMember(f); break;
    case 'pay': savePayment(f); break;
    case 'paste': doImport(f); break;
    case 'setup': {
      const fd = new FormData(f);
      const biz = String(fd.get('biz') || '').trim();
      const upi = String(fd.get('upi') || '').trim();
      let ok = true;
      fieldErr(f, 'biz', biz ? '' : t('required')); if (!biz) ok = false;
      fieldErr(f, 'upi', !upi || UPI_RE.test(upi) ? '' : t('badUpi')); if (upi && !UPI_RE.test(upi)) ok = false;
      if (!ok) return;
      S.settings = { biz, type: String(fd.get('type') || 'gym'), upi, lang: String(fd.get('lang') || L()), footer: true, created: todayISO() };
      save(); view = 'today'; render();
      break;
    }
  }
});

document.addEventListener('change', e => {
  const f = e.target.closest('form');
  if (e.target.id === 'restoreFile' && e.target.files[0]) { restoreBackup(e.target.files[0]); e.target.value = ''; return; }
  if (!f) return;
  if (f.dataset.form === 'setup' && e.target.name === 'lang') {
    // re-draw the welcome screen in the chosen language, keeping what was typed
    const keep = { biz: f.biz.value, upi: f.upi.value, type: f.type.value };
    renderSetupWith(e.target.value, keep);
    return;
  }
  if (f.dataset.form === 'settings') {
    const s = S.settings, name = e.target.name, val = e.target.value.trim();
    if (name === 'upi') {
      if (val && !UPI_RE.test(val)) { fieldErr(f, 'upi', t('badUpi')); return; }
      fieldErr(f, 'upi', ''); s.upi = val;
    } else if (name === 'biz') { if (!val) return; s.biz = val; }
    else if (name === 'footer') s.footer = e.target.checked;
    else if (name === 'lang' || name === 'type') s[name] = e.target.value;
    if (save()) { render(); toast(t('saved')); }
  }
});

function renderSetupWith(lang, keep) {
  setupLang = lang;
  render();
  const f = document.querySelector('[data-form=setup]');
  if (!f) return;
  f.biz.value = keep.biz; f.upi.value = keep.upi; f.type.value = keep.type;
}

document.addEventListener('input', e => {
  const k = e.target.dataset.input;
  if (k === 'search') {
    query = e.target.value;
    const pos = e.target.selectionStart;
    $('#view').innerHTML = renderList();
    const s = document.querySelector('[data-input=search]');
    if (s) { s.focus(); try { s.setSelectionRange(pos, pos); } catch (x) {} }
  } else if (k === 'paste') {
    const r = parseImport(e.target.value);
    const info = document.querySelector('[data-out=pasteInfo]'), btn = document.querySelector('[data-out=pasteBtn]');
    if (info) info.textContent = t('importPreview', r.ok.length, r.bad.length);
    if (btn) btn.textContent = t('importDo', r.ok.length);
  }
});

document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet(); });

/* ---------- start ---------- */
render();
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
