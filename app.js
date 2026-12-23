'use strict';
{
// ---------- helpers ----------
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => (n < 0 ? '-' : '') + '$' + Math.abs(n).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money0 = n => (n < 0 ? '-' : '') + '$' + Math.round(Math.abs(n)).toLocaleString('en-CA');
const ymd = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const parseD = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const dayDiff = (a, b) => Math.round((parseD(b) - parseD(a)) / 864e5);
const today = () => ymd(new Date());
const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} }
};
// IndexedDB copy of the outbox and sign-in, so the service worker can sync in the background (Android).
const idb = (() => {
  let p;
  const open = () => p || (p = new Promise((res, rej) => {
    const r = indexedDB.open('trip-money', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = (mode, fn) => open().then(db => new Promise((res, rej) => {
    const t = db.transaction('kv', mode); const q = fn(t.objectStore('kv'));
    t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error);
  }));
  return {
    get: k => tx('readonly', s => s.get(k)).catch(() => undefined),
    set: (k, v) => tx('readwrite', s => s.put(v, k)).catch(() => {}),
    del: k => tx('readwrite', s => s.delete(k)).catch(() => {})
  };
})();
function saveOutbox() {
  ls.set('tm-outbox', outbox);
  idb.set('outbox', outbox);
  if (outbox.length && navigator.serviceWorker && 'SyncManager' in window) {
    navigator.serviceWorker.ready.then(r => r.sync.register('tm-sync')).catch(() => {});
  }
}

async function sha(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}

// ---------- defaults (replaced by the sheet after the first sync) ----------
const CATS = ['Stay', 'Food', 'Transport', 'Activities', 'Groceries', 'Other'];

// ---------- state ----------
let cfg = ls.get('tm-cfg', null);           // {url, name, pin}
let data = ls.get('tm-data', { rows: [], rates: { CAD: 1, EUR: 1.588, MAD: 0.146, USD: 1.478 }, names: [], me: null, at: null });
let outbox = ls.get('tm-outbox', []);        // [{op:'put',row}|{op:'del',id}]
let syncing = false, lastErr = '', editing = null, lastDel = null, filter = 'all';
let st = {};

const names = () => data.names && data.names.length ? data.names : [me() || 'Me'];
const me = () => cfg && cfg.name;
const who = n => n === me() ? 'Me' : n;
const whom = n => n === me() ? 'me' : n;   // object form: "Alex paid me"
const subj = n => n === me() ? 'I' : n;    // subject form: "I paid Alex"
// Colour per person, by their order on the People tab (first blue, second orange).
const pc = n => n === 'Both' ? 'pb' : 'p' + Math.max(0, names().indexOf(n));
const other = () => names().find(n => n !== me()) || '';

const ON = /\s*\[for (\d{4}-\d{2}-\d{2})\]$/;
const tidy = r => { const x = ON.exec(r.note || ''); return x ? Object.assign({}, r, { on: x[1], note: r.note.replace(ON, '') }) : r; };
function view() {
  const m = new Map(data.rows.map(r => [r.id, r]));
  for (const o of outbox) { if (o.op === 'put') m.set(o.row.id, Object.assign({ wait: true }, o.row)); else m.delete(o.id); }
  return [...m.values()].map(tidy);
}

// Google can take a while to wake up; give up after 30 s instead of hanging.
function post(url, body) {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), 30000);
  return fetch(url, { method: 'POST', body: JSON.stringify(body), signal: ac.signal }).finally(() => clearTimeout(t));
}

// ---------- sync ----------
async function sync() {
  if (!cfg || syncing) return;
  if (!navigator.onLine) { status(); return; }
  syncing = true; status();
  const ops = outbox.slice();
  try {
    const res = await post(cfg.url, { name: cfg.name, pin: cfg.pin, ops });
    const j = await res.json();
    if (!j.ok) throw new Error(j.error || 'Sync failed');
    outbox = outbox.slice(ops.length); saveOutbox();
    data = { rows: j.rows, rates: j.rates, names: j.names, me: j.me, at: j.at };
    ls.set('tm-data', data); lastErr = '';
  } catch (e) { lastErr = e.name === 'AbortError' ? 'Google took too long to answer. Try again in a minute.' : String(e.message || e); }
  syncing = false; render();
}
function status() {
  const n = outbox.length;
  let t = syncing ? 'Syncing…' : !navigator.onLine ? (n ? n + ' waiting · offline' : 'Offline') : lastErr ? 'Sync problem' : n ? n + ' waiting' : 'Synced';
  $('sync').textContent = t;
  $('sync').title = lastErr;
}
function queue(o) {
  outbox = outbox.filter(x => (x.op === 'put' ? x.row.id : x.id) !== (o.op === 'put' ? o.row.id : o.id));
  outbox.push(o); saveOutbox(); render(); sync();
}
const put = row => queue({ op: 'put', row });
const del = id => queue({ op: 'del', id });
addEventListener('online', sync);
addEventListener('offline', status);
setInterval(sync, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
$('sync').addEventListener('click', sync);
$('syncNow').addEventListener('click', sync);

// ---------- sign in ----------
$('loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  const url = $('lUrl').value.trim(), name = $('lName').value.trim(), pinRaw = $('lPin').value;
  $('lErr').textContent = '';
  if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(url)) { $('lErr').textContent = 'That link should start with https://script.google.com/'; return; }
  const btn = $('loginForm').querySelector('button[type=submit]');
  btn.disabled = true; btn.textContent = 'Signing in… (can take up to 30 seconds)';
  try {
    const pin = await sha(name.toLowerCase() + ':' + pinRaw);
    const res = await post(url, { name, pin, ops: [] });
    const text = await res.text();
    let j; try { j = JSON.parse(text); } catch (x) { throw new Error('notjson'); }
    if (!j.ok) { $('lErr').textContent = j.error; return; }
    cfg = { url, name: j.me.name, pin }; ls.set('tm-cfg', cfg); idb.set('cfg', cfg);
    data = { rows: j.rows, rates: j.rates, names: j.names, me: j.me, at: j.at };
    ls.set('tm-data', data);
    resetForm(); location.hash = '#add'; route();
  } catch (err) {
    $('lErr').textContent = err.name === 'AbortError' ? 'Google took too long to answer. Try again; the second try is usually quicker.'
      : err.message === 'notjson' ? 'The link answered, but not as the connector. In Apps Script, check the deployment is a Web app with access set to Anyone, and copy the link ending in /exec.'
      : 'Could not reach the connector. Check the link and that you are online.';
  } finally { btn.disabled = false; btn.textContent = 'Sign in'; }
});
$('signout').addEventListener('click', () => {
  if (outbox.length && $('signout').dataset.sure !== '1') { $('signout').dataset.sure = '1'; $('signout').textContent = outbox.length + ' unsynced. Tap again to sign out anyway'; return; }
  ls.del('tm-cfg'); ls.del('tm-data'); ls.del('tm-outbox'); idb.del('cfg'); idb.del('outbox');
  cfg = null; outbox = []; location.hash = ''; route();
});

// ---------- add / edit form ----------
function seg(el, key, opts) {
  $(el).innerHTML = opts.map(([v, l]) => `<button type="button"${key === 'paid' || key === 'for' ? ' class="' + pc(v) + '"' : ''} data-v="${esc(v)}" aria-pressed="${st[key] === v}">${esc(l)}</button>`).join('');
}
function drawForm() {
  seg('kind', 'kind', [['exp', 'Expense'], ['ref', 'Refund']]);
  $('save').textContent = editing ? 'Save changes' : st.kind === 'ref' ? 'Add refund' : 'Add expense';
  seg('cur', 'cur', [['MAD', 'MAD'], ['EUR', 'EUR'], ['USD', 'USD'], ['CAD', 'CAD']]);
  seg('cat', 'cat', (editing && st.cat === 'Payback' ? [...CATS, 'Payback'] : CATS).map(c => [c, c]));
  seg('paid', 'paid', names().map(n => [n, who(n)]));
  seg('for', 'for', [['Both', 'Both'], ...names().map(n => [n, who(n) + ' only'])]);
  const start = (data.me && data.me.start) || '2027-01-20';
  $('onWrap').classList.toggle('hide', !($('on').value || ($('date').value < start && st.cat !== 'Transport' && st.cat !== 'Payback')));
  conv();
}
function conv() {
  const a = parseFloat($('amt').value.replace(',', '.'));
  const r = data.rates[st.cur] || 1;
  $('conv').textContent = a > 0 && st.cur !== 'CAD' ? '≈ ' + money(a * r) + ' CAD' : ' ';
}
for (const k of ['kind', 'cur', 'cat', 'paid', 'for']) $(k).addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; st[k] = b.dataset.v; drawForm(); });
$('amt').addEventListener('input', conv);
$('date').addEventListener('input', drawForm);

function resetForm() {
  editing = null; const t = today();
  $('date').value = t;
  st = { kind: 'exp', cur: ls.get('tm-lastcur', 'CAD'), cat: 'Food', paid: me() || names()[0], for: 'Both' };
  $('amt').value = ''; $('note').value = ''; $('on').value = '';
  $('save').textContent = 'Add expense';
  $('cancel').classList.add('hide'); $('del').classList.add('hide');
  drawForm();
}
$('f').addEventListener('submit', e => {
  e.preventDefault();
  const amt0 = Math.abs(parseFloat($('amt').value.replace(',', '.')));
  if (!(amt0 > 0)) { $('amt').focus(); return; }
  const amt = st.kind === 'ref' ? -amt0 : amt0;
  if (st.paid !== me() && st.for !== me() && st.for !== 'Both') { toast('You can only log costs you paid or that are for you'); return; }
  const old = editing ? view().find(x => x.id === editing) : null;
  const rate = old && old.cur === st.cur ? old.rate : (data.rates[st.cur] || 1);
  const row = {
    id: editing || (Date.now().toString(36) + Math.random().toString(36).slice(2, 7)),
    date: $('date').value, amt, cur: st.cur, rate, cad: Math.round(amt * rate * 100) / 100,
    cat: st.cat, paid: st.paid, for: st.for, note: $('note').value.trim().slice(0, 80), by: me()
  };
  // The trip day rides along at the end of the note, e.g. "Riad [for 2027-01-24]", so the sheet needs no new column.
  if ($('on').value && !$('onWrap').classList.contains('hide')) row.note = (row.note ? row.note + ' ' : '') + '[for ' + $('on').value + ']';
  ls.set('tm-lastcur', row.cur);
  put(row);
  toast(editing ? 'Saved changes' : (amt < 0 ? 'Refund added ' : 'Added ') + money(Math.abs(row.cad)));
  const wasEditing = editing; resetForm();
  if (wasEditing) location.hash = '#tally';
});
$('cancel').addEventListener('click', () => { const w = editing; resetForm(); if (w) location.hash = '#tally'; });
$('del').addEventListener('click', () => {
  const x = view().find(y => y.id === editing);
  if (x) { lastDel = x; del(x.id); toast('Deleted', true); }
  resetForm(); location.hash = '#tally';
});
function edit(id) {
  const x = view().find(y => y.id === id); if (!x) return;
  editing = id; st = { kind: x.amt < 0 ? 'ref' : 'exp', cur: x.cur, cat: x.cat, paid: x.paid, for: x.for };
  $('amt').value = Math.abs(x.amt); $('date').value = x.date; $('note').value = x.note || ''; $('on').value = x.on || '';
  $('cancel').classList.remove('hide'); $('del').classList.remove('hide');
  drawForm(); location.hash = '#add';
}
$('list').addEventListener('click', e => { const b = e.target.closest('[data-id]'); if (b) edit(b.dataset.id); });
$('filt').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; filter = b.dataset.v; render(); });

// ---------- toast ----------
let tt;
function toast(m, undo) {
  $('tmsg').textContent = m; $('tundo').style.display = undo ? '' : 'none'; $('toast').style.display = 'flex';
  clearTimeout(tt); tt = setTimeout(() => { $('toast').style.display = 'none'; }, undo ? 6000 : 2500);
}
$('tundo').addEventListener('click', () => { if (lastDel) { const r = Object.assign({}, lastDel); delete r.wait; put(r); lastDel = null; } $('toast').style.display = 'none'; });

// ---------- money maths ----------
// My spending: half of shared costs, all of costs just for me. Paybacks are not spending.
const share = r => r.cat === 'Payback' ? 0 : r.for === 'Both' ? r.cad / 2 : r.for === me() ? r.cad : 0;
// What I owe for a row (paybacks included, so paying back settles the balance).
const owed = r => r.for === 'Both' ? r.cad / 2 : r.for === me() ? r.cad : 0;
function balance(rows) {
  let b = 0; for (const r of rows) { if (r.paid === me()) b += r.cad; b -= owed(r); }
  return Math.round(b * 100) / 100; // > 0: the other person owes me
}

// ---------- render ----------
function render() {
  status();
  if (!cfg) return;
  const rows = view(), t = today();
  const spend = rows.filter(r => r.cat !== 'Payback');

  // Tally
  $('filt').innerHTML = [['all', 'All'], ['mine', 'Mine'], ...CATS.map(c => [c, c]), ['Payback', 'Paybacks']]
    .map(([v, l]) => `<button type="button" data-v="${esc(v)}" aria-pressed="${filter === v}">${esc(l)}</button>`).join('');
  const shown = rows.filter(r => filter === 'all' || r.cat === filter || (filter === 'mine' && share(r) > 0))
    .sort((a, b) => b.date.localeCompare(a.date) || String(b.id).localeCompare(String(a.id)));
  const days = {}; for (const r of shown) (days[r.date] = days[r.date] || []).push(r);
  const fmtD = d => parseD(d).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' });
  $('list').innerHTML = Object.keys(days).length ? Object.entries(days).map(([d, es]) =>
    `<div class="day"><h3><span>${esc(fmtD(d))}</span><span>${money0(es.filter(e => e.cat !== 'Payback').reduce((s, e) => s + e.cad, 0))}</span></h3>${es.map(e => e.cat === 'Payback'
      ? `<button class="ex st ${pc(e.paid)}${e.wait ? ' wait' : ''}" data-id="${esc(e.id)}"><span>${esc(subj(e.paid))} paid ${esc(whom(e.for))} back</span><span class="a">${money(e.cad)}</span></button>`
      : `<button class="ex ${pc(e.paid)} ${e.for === 'Both' ? 'shared' : 'solo'}${e.wait ? ' wait' : ''}" data-id="${esc(e.id)}"><span>${esc(e.note || e.cat)}</span><span class="a">${money(e.cad)}</span><span class="m">${e.amt < 0 ? 'Refund · ' : ''}${esc(e.cat)} · ${e.on ? 'for ' + esc(fmtD(e.on)) + ' · ' : ''}${e.cur !== 'CAD' ? esc(Number(e.amt).toLocaleString('en-CA')) + ' ' + esc(e.cur) + ' · ' : ''}<b class="who">paid by ${esc(whom(e.paid))}</b> · ${e.for === 'Both' ? '<b class="tag pb">Shared</b>' : '<b class="tag ' + pc(e.for) + '">Solo · ' + esc(who(e.for)) + '</b>'}</span></button>`).join('')}</div>`).join('')
    : '<p class="mute pad">Nothing here yet. Add an expense on the Add page.</p>';

  // Summary
  const bal = balance(rows), o = other();
  if (Math.abs(bal) < 0.01) { $('owe').textContent = 'All square'; $('owe2').textContent = 'Nobody owes anything right now.'; }
  else {
    $('owe').innerHTML = bal > 0 ? `<span class="nm ${pc(o)}">${esc(o)}</span> owes me <em>${money(bal)} CAD</em>` : `I owe <span class="nm ${pc(o)}">${esc(o)}</span> <em>${money(-bal)} CAD</em>`;
    $('owe2').textContent = 'In Canadian dollars. Shared costs count as half each, plus anything one of you paid for the other.';
  }
  drawPay(bal);
  $('payFull').classList.toggle('hide', Math.abs(bal) < 0.01);
  if (Math.abs(bal) >= 0.01) $('payFull').textContent = `Paid in full (${money(Math.abs(bal))} CAD)`;
  const bars = (el, groups) => {
    const max = Math.max(1, ...groups.map(g => Math.abs(g[1])));
    $(el).innerHTML = groups.length ? groups.map(([k, v]) => `<div class="bar"><span>${esc(k)}</span><div class="t"><i style="width:${Math.max(0, v) / max * 100}%"></i></div><span class="v">${money0(v)}</span></div>`).join('') : '<p class="mute">Nothing logged yet.</p>';
  };
  const grp = f => { const m = {}; for (const e of spend) { const v = share(e); if (v) m[f(e)] = (m[f(e)] || 0) + v; } return Object.entries(m).filter(g => Math.abs(g[1]) >= 0.005); };
  bars('byCat', grp(e => e.cat).sort((a, b) => b[1] - a[1]));

  // My budget
  const pendingMe = outbox.find(o => o.op === 'me');
  const m = Object.assign({ budget: 0, start: '2027-01-20', end: '2027-02-10' }, data.me || {}, pendingMe ? pendingMe.me : {});
  if (document.activeElement && !document.activeElement.closest('#meForm')) { $('mBudget').value = m.budget || ''; $('mStart').value = m.start; $('mEnd').value = m.end; perDay(); }
  const tripDays = dayDiff(m.start, m.end) + 1;
  const before = t < m.start, after = t > m.end;
  const daysLeft = before ? tripDays : after ? 0 : dayDiff(t, m.end) + 1;
  const dayN = before ? 0 : after ? tripDays : dayDiff(m.start, t) + 1;
  const spent = spend.reduce((s, r) => s + share(r), 0);
  const spentBefore = spend.filter(r => r.date < t).reduce((s, r) => s + share(r), 0);
  const spentToday = spend.filter(r => r.date === t).reduce((s, r) => s + share(r), 0);
  const allowance = daysLeft > 0 ? (m.budget - spentBefore) / daysLeft : 0;
  const leftToday = allowance - spentToday;
  const planned = m.budget / tripDays;
  let h;
  if (after) h = `<p class="mute">Trip finished</p><div class="big">${money0(m.budget - spent)}</div><p>left of your ${money0(m.budget)} budget</p>`;
  else h = `<p class="mute">${before ? 'Trip starts in ' + dayDiff(t, m.start) + ' days · your daily allowance right now' : 'Day ' + dayN + ' of ' + tripDays + ' · today you can spend'}</p>
    <div class="big">${money0(before ? allowance : leftToday)}</div>
    ${before ? '' : `<div class="meter"><i class="${leftToday < 0 ? 'over' : ''}" style="width:${allowance > 0 ? Math.min(100, spentToday / allowance * 100) : 100}%"></i></div>
    <p>${money0(spentToday)} spent of today's ${money0(allowance)}</p>`}`;
  $('budgetHero').innerHTML = h;
  const day = r => r.on || r.date; // a pre-booked cost counts on the trip day it's for
  const spentInTrip = spend.filter(r => day(r) >= m.start && day(r) <= t).reduce((s, r) => s + share(r), 0);
  const avg = dayN > 0 ? spentInTrip / dayN : 0;
  $('figs').innerHTML = [
    ['Budget left', money0(m.budget - spent), m.budget - spent < 0],
    ['Spent so far', money0(spent), false],
    ['Days left', String(daysLeft), false],
    ['Average a day', dayN > 0 ? money0(avg) : '–', avg > planned]
  ].map(([l, v, bad]) => `<div><span class="mute">${esc(l)}</span><b class="${bad ? 'bad' : ''}">${esc(v)}</b></div>`).join('');
  // Average a day by category: trip days only (pre-booked costs left out), your share.
  const inTrip = spend.filter(r => day(r) >= m.start && day(r) <= t);
  if (dayN > 0) {
    const cm = {}; for (const r of inTrip) { const v = share(r); if (v) cm[r.cat] = (cm[r.cat] || 0) + v; }
    const cg = Object.entries(cm).map(([k, v]) => [k, v / dayN]).filter(g => g[1] >= 0.005).sort((a, b) => b[1] - a[1]);
    const cmax = Math.max(1, ...cg.map(g => g[1]));
    $('dayCat').innerHTML = cg.length ? cg.map(([k, v]) => `<div class="bar"><span>${esc(k)}</span><div class="t"><i style="width:${v / cmax * 100}%"></i></div><span class="v">${money(v)}</span></div>`).join('') : '<p class="mute">Nothing spent on the trip yet.</p>';
    $('dayCatNote').textContent = `Over ${dayN} day${dayN === 1 ? '' : 's'} so far, ${money(avg)} a day in total. Pre-booked costs count on the trip day they're for, if you set one.`;
  } else {
    $('dayCat').innerHTML = '';
    $('dayCatNote').textContent = 'This fills in from the first day of your trip. Pre-booked costs count on the trip day they\'re for, if you set one.';
  }
  const last = []; for (let i = 6; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); last.push(ymd(d)); }
  const dmax = Math.max(planned, ...last.map(d => spend.filter(r => r.date === d).reduce((s, r) => s + share(r), 0)), 1);
  $('days').innerHTML = last.map(d => { const v = spend.filter(r => r.date === d).reduce((s, r) => s + share(r), 0);
    return `<div class="bar"><span>${esc(parseD(d).toLocaleDateString('en-CA', { weekday: 'short', day: 'numeric' }))}</span><div class="t"><i class="${v > planned ? 'over' : ''}" style="width:${v / dmax * 100}%"></i></div><span class="v">${money0(v)}</span></div>`; }).join('');
  $('who').textContent = `Signed in as ${me()}. ${data.at ? 'Last synced ' + new Date(data.at).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' }) + '.' : ''} Rates: 1 EUR = ${data.rates.EUR} CAD, 1 USD = ${data.rates.USD} CAD, 1 MAD = ${data.rates.MAD} CAD (change them on the sheet's Rates tab).`;
  for (const el of document.querySelectorAll('.howto b')) if (el.textContent.endsWith(' only') && el.textContent !== 'Me only') el.textContent = other() + ' only';
  $('addHint').textContent = `Signed in as ${me()}. Entries save on this phone first and go to the Google Sheet when you have signal.`;
}

function perDay() {
  const b = parseFloat($('mBudget').value.replace(/[$,\s]/g, '')), s = $('mStart').value, e = $('mEnd').value;
  const n = s && e && s <= e ? dayDiff(s, e) + 1 : 0;
  $('mPer').textContent = b > 0 && n ? `That's ${money0(b / n)} a day over ${n} days. Your daily allowance starts there, then moves up or down with your spending.` : '';
}
for (const id of ['mBudget', 'mStart', 'mEnd']) $(id).addEventListener('input', perDay);
$('meForm').addEventListener('submit', e => {
  e.preventDefault();
  const budget = parseFloat($('mBudget').value.replace(/[$,\s]/g, ''));
  const start = $('mStart').value, end = $('mEnd').value;
  if (!(budget > 0)) { toast('Enter a budget above 0'); return; }
  if (!start || !end || start > end) { toast('The last day must be after the first day'); return; }
  $('mBudget').blur();
  queue({ op: 'me', id: '__me', me: { budget, start, end } });
  toast('Budget saved');
});

// Record a payment between us: any amount, any currency (full or partial payback).
let pay = { dir: null, cur: 'CAD' };
function drawPay(bal) {
  const debtor = bal > 0 ? other() : bal < 0 ? me() : null;
  if (!pay.chosen || !names().includes(pay.dir)) pay.dir = debtor || me();
  $('payDir').innerHTML = names().map(n => `<button type="button" data-v="${esc(n)}" aria-pressed="${pay.dir === n}">${esc(subj(n))} paid</button>`).join('');
  $('payCur').innerHTML = ['CAD', 'EUR', 'USD', 'MAD'].map(c => `<button type="button" data-v="${c}" aria-pressed="${pay.cur === c}">${c}</button>`).join('');
  if (document.activeElement !== $('payAmt') && !$('payAmt').dataset.typed) $('payAmt').value = Math.abs(bal) >= 0.01 && pay.cur === 'CAD' ? Math.abs(bal).toFixed(2) : '';
  const a = parseFloat($('payAmt').value.replace(',', '.'));
  $('payConv').textContent = a > 0 ? `${subj(pay.dir)} paid ${whom(pay.dir === me() ? other() : me())} ${money(a * (data.rates[pay.cur] || 1))} CAD` + (Math.abs(bal) >= 0.01 ? ` (full debt is ${money(Math.abs(bal))} CAD)` : '') : ' ';
}
$('payDir').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; pay.dir = b.dataset.v; pay.chosen = true; drawPay(balance(view())); });
$('payCur').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; pay.cur = b.dataset.v; drawPay(balance(view())); });
$('payAmt').addEventListener('input', () => { $('payAmt').dataset.typed = '1'; drawPay(balance(view())); });
function openPay() { $('payModal').classList.remove('hide'); delete $('payAmt').dataset.typed; pay.chosen = false; pay.cur = 'CAD'; drawPay(balance(view())); setTimeout(() => $('payAmt').focus(), 50); }
function closePay() { $('payModal').classList.add('hide'); }
$('payOther').addEventListener('click', openPay);
$('payCancel').addEventListener('click', closePay);
$('payModal').addEventListener('click', e => { if (e.target === $('payModal')) closePay(); });
addEventListener('keydown', e => { if (e.key === 'Escape') closePay(); });
$('payFull').addEventListener('click', () => {
  const bal = balance(view()); if (Math.abs(bal) < 0.01) return;
  const payer = bal > 0 ? other() : me(), payee = bal > 0 ? me() : other(), amt = Math.abs(bal);
  put({ id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), date: today(), amt, cur: 'CAD', rate: 1, cad: amt, cat: 'Payback', paid: payer, for: payee, note: '', by: me() });
  toast(`Recorded: ${subj(payer)} paid ${whom(payee)} ${money(amt)} CAD`);
});
$('payForm').addEventListener('submit', e => {
  e.preventDefault();
  const amt = parseFloat($('payAmt').value.replace(',', '.'));
  if (!(amt > 0)) { $('payAmt').focus(); return; }
  const payer = pay.dir, payee = payer === me() ? other() : me(), rate = data.rates[pay.cur] || 1;
  put({ id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), date: today(), amt, cur: pay.cur, rate, cad: Math.round(amt * rate * 100) / 100, cat: 'Payback', paid: payer, for: payee, note: '', by: me() });
  toast(`Recorded: ${subj(payer)} paid ${whom(payee)} ${money(amt * rate)} CAD`);
  delete $('payAmt').dataset.typed; $('payAmt').blur(); pay.chosen = false; closePay();
});

// ---------- routing ----------
const VIEWS = ['add', 'tally', 'summary', 'budget'];
function route() {
  try { route_(); } catch (e) { toast('Something went wrong: ' + (e.message || e)); throw e; }
}
function route_() {
  let v = location.hash.slice(1);
  if (!cfg) v = 'login'; else if (!VIEWS.includes(v)) v = 'add';
  document.body.classList.toggle('out', !cfg);
  for (const s of document.querySelectorAll('.view')) s.classList.toggle('on', s.id === 'v-' + v);
  for (const a of document.querySelectorAll('nav a')) a.classList.toggle('on', a.dataset.v === v);
  const titles = { login: 'Money Plz', add: editing ? 'Edit expense' : 'Add expense', tally: 'Tally', summary: 'Summary', budget: 'My budget' };
  $('title').textContent = titles[v];
  if (v === 'login' && !$('lUrl').value) $('lUrl').value = ls.get('tm-lasturl', '');
  render();
}
addEventListener('hashchange', route);
$('lUrl').addEventListener('change', () => ls.set('tm-lasturl', $('lUrl').value.trim()));

// ---------- start ----------
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('message', () => { idb.get('outbox').then(o => { if (Array.isArray(o)) { outbox = o; ls.set('tm-outbox', outbox); } sync(); }); });
resetForm(); route();
// The service worker may have sent some entries in the background: trust its copy of the outbox.
idb.get('outbox').then(o => {
  if (Array.isArray(o) && o.length < outbox.length) { outbox = o; ls.set('tm-outbox', outbox); }
  if (cfg) idb.set('cfg', cfg);
  render(); sync();
});
}
