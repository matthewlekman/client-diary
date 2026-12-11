import { API_URL } from './config.js';

// ---------- Dates (local, as YYYY-MM-DD strings) ----------

const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseIso = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parseIso(s); d.setDate(d.getDate() + n); return iso(d); };
const mondayOf = s => { const d = parseIso(s); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return iso(d); };
const today = () => iso(new Date());
const fmt = (s, opts) => parseIso(s).toLocaleDateString('en-GB', opts);

// ---------- Storage (IndexedDB) ----------

const dbReady = new Promise((resolve, reject) => {
  const req = indexedDB.open('client-diary', 1);
  req.onupgradeneeded = () => {
    const db = req.result;
    db.createObjectStore('entries', { keyPath: 'date' });
    db.createObjectStore('notes', { keyPath: 'week' });
    db.createObjectStore('meta');
  };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

function store(name, mode, fn) {
  return dbReady.then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(name, mode);
    const r = fn(tx.objectStore(name));
    tx.oncomplete = () => resolve(r && 'result' in r ? r.result : undefined);
    tx.onerror = () => reject(tx.error);
  }));
}
const db = {
  get: (s, k) => store(s, 'readonly', o => o.get(k)),
  all: s => store(s, 'readonly', o => o.getAll()),
  put: (s, v, k) => store(s, 'readwrite', o => (k === undefined ? o.put(v) : o.put(v, k))),
  del: (s, k) => store(s, 'readwrite', o => o.delete(k)),
  clear: s => store(s, 'readwrite', o => o.clear()),
};

// ---------- State ----------

const state = {
  token: null,
  config: null,
  entries: new Map(),  // date -> { date, values, updatedAt, syncedAt }
  notes: new Map(),    // week (Monday) -> { week, text, updatedAt, syncedAt }
  selected: today(),
  lastCheckIn: null,
  sending: false,
};

const isPending = r => r && (!r.syncedAt || r.updatedAt > r.syncedAt);
const hasData = e => e && Object.values(e.values || {}).some(v => v !== null && v !== '');
const pendingEntries = () => [...state.entries.values()].filter(isPending);
const pendingNotes = () => [...state.notes.values()].filter(isPending);
// Days to send: anything with data, plus days that were synced and then cleared.
const toSend = () => pendingEntries().filter(e => hasData(e) || e.syncedAt);

// ---------- API ----------

async function api(method, payload) {
  const url = method === 'GET' ? `${API_URL}?t=${encodeURIComponent(state.token)}` : API_URL;
  const res = await fetch(url, method === 'GET' ? {} : {
    method: 'POST',
    // text/plain avoids the CORS preflight that Apps Script can't answer
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ t: state.token, ...payload }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// ---------- Boot ----------

async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  const urlToken = new URLSearchParams(location.search).get('t');
  const savedToken = await db.get('meta', 'token');
  if (urlToken && urlToken !== savedToken) {
    // A different client's link on this phone: start fresh.
    await Promise.all([db.clear('entries'), db.clear('notes'), db.clear('meta')]);
    await db.put('meta', urlToken, 'token');
  }
  state.token = urlToken || savedToken;
  if (!state.token) return renderNoLink();

  state.config = await db.get('meta', 'config');
  state.lastCheckIn = await db.get('meta', 'lastCheckIn');
  (await db.all('entries')).forEach(e => state.entries.set(e.date, e));
  (await db.all('notes')).forEach(n => state.notes.set(n.week, n));

  if (state.config) render();
  await refreshConfig();
  await prune();
}

async function refreshConfig() {
  try {
    const cfg = await api('GET');
    if (!cfg.ok) {
      if (cfg.error === 'unknown_link') return renderNoLink('This link is no longer active. Ask your coach for a new one.');
      throw new Error(cfg.message || cfg.error);
    }
    state.config = cfg;
    await db.put('meta', cfg, 'config');
    if (cfg.lastCheckIn && (!state.lastCheckIn || cfg.lastCheckIn > state.lastCheckIn)) {
      state.lastCheckIn = cfg.lastCheckIn;
      await db.put('meta', cfg.lastCheckIn, 'lastCheckIn');
    }
    render();
  } catch (err) {
    if (!state.config) renderMessage('Can’t reach the server', 'Connect to the internet and open the app again. Nothing you’ve logged is lost.');
  }
}

// Drop synced entries older than 10 weeks so the phone doesn't fill up.
async function prune() {
  const cutoff = addDays(mondayOf(today()), -70);
  for (const e of state.entries.values()) {
    if (e.date < cutoff && !isPending(e)) { state.entries.delete(e.date); await db.del('entries', e.date); }
  }
  for (const n of state.notes.values()) {
    if (n.week < cutoff && !isPending(n)) { state.notes.delete(n.week); await db.del('notes', n.week); }
  }
}

// ---------- Rendering ----------

const app = document.getElementById('app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function renderNoLink(msg) {
  renderMessage('Open your link', msg || 'Open the link your coach sent you, then add the app to your home screen from that page.');
}

function renderMessage(title, text) {
  app.innerHTML = `<section class="message"><h1>${esc(title)}</h1><p>${esc(text)}</p></section>`;
}

function render() {
  const cfg = state.config;
  const firstName = String(cfg.name || '').split(' ')[0];
  const week = mondayOf(state.selected);
  const minWeek = cfg.startMonday && cfg.startMonday <= mondayOf(today()) ? cfg.startMonday : addDays(mondayOf(today()), -70);

  app.innerHTML = `
    <header class="top">
      <div>
        <p class="eyebrow">${esc(firstName ? `Hi ${firstName}` : 'Daily log')}</p>
        <h1>${esc(fmt(state.selected, { weekday: 'long', day: 'numeric', month: 'long' }))}</h1>
      </div>
      <p class="status" id="status">${lastCheckInText()}</p>
    </header>

    ${installHint()}

    <nav class="week" aria-label="Week">
      <button class="nav" data-week="-1" ${week <= minWeek ? 'disabled' : ''} aria-label="Previous week">‹</button>
      <ol class="days">${weekDays(week).map(dayChip).join('')}</ol>
      <button class="nav" data-week="1" ${week >= mondayOf(today()) ? 'disabled' : ''} aria-label="Next week">›</button>
    </nav>

    <form class="card fields" id="fields" autocomplete="off">
      ${cfg.fields.map(fieldHtml).join('')}
    </form>

    <section class="card">
      <label class="label" for="notes">Notes for the week of ${esc(fmt(week, { day: 'numeric', month: 'short' }))}</label>
      <textarea id="notes" rows="3" placeholder="Anything off-plan or worth mentioning: a meal out, a busy week, a niggle.">${esc(state.notes.get(week)?.text || '')}</textarea>
    </section>

    <p class="saved" id="saved">Saved on this phone</p>

    <footer class="checkin">
      <button id="checkin" class="primary" type="button"></button>
      <p id="checkin-sub" class="sub"></p>
    </footer>
  `;

  bind();
  updateCheckIn();
}

function weekDays(monday) {
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

function dayChip(date) {
  const e = state.entries.get(date);
  const future = date > today();
  const cls = [
    'day',
    date === state.selected && 'selected',
    date === today() && 'today',
    hasData(e) && (isPending(e) ? 'pending' : 'synced'),
  ].filter(Boolean).join(' ');
  return `<li><button type="button" class="${cls}" data-date="${date}" ${future ? 'disabled' : ''}
      aria-label="${esc(fmt(date, { weekday: 'long', day: 'numeric', month: 'long' }))}">
      <span class="dow">${esc(fmt(date, { weekday: 'narrow' }))}</span>
      <span class="num">${parseIso(date).getDate()}</span>
      <span class="dot" aria-hidden="true"></span>
    </button></li>`;
}

function fieldHtml(f) {
  const v = state.entries.get(state.selected)?.values?.[f.key];
  const id = `f-${f.key}`;
  const text = `${esc(f.label)}${f.unit && f.type !== 'scale' ? ` <span class="unit">${esc(f.unit)}</span>` : ''}`;
  const label = `<label class="label" for="${id}">${text}</label>`;
  const groupLabel = `<span class="label" id="${id}">${text}</span>`;

  switch (f.type) {
    case 'decimal':
    case 'int':
      return `<div class="field">${label}
        <input id="${id}" data-key="${f.key}" data-type="${f.type}" type="number"
          inputmode="${f.type === 'int' ? 'numeric' : 'decimal'}" step="${f.step ?? 'any'}"
          min="${f.min ?? ''}" max="${f.max ?? ''}" value="${v ?? ''}" placeholder="–"></div>`;
    case 'time':
      return `<div class="field">${label}
        <select id="${id}" data-key="${f.key}" data-type="time">
          <option value="">–</option>
          ${(f.options || []).map(o => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}
        </select></div>`;
    case 'bool':
      return `<div class="field">${groupLabel}
        <div class="seg" role="group" aria-labelledby="${id}" data-key="${f.key}" data-type="bool">
          <button type="button" data-value="true" aria-pressed="${v === true}">Yes</button>
          <button type="button" data-value="false" aria-pressed="${v === false}">No</button>
        </div></div>`;
    case 'scale':
      return `<div class="field">${groupLabel}
        <div class="seg scale" role="group" aria-labelledby="${id}" data-key="${f.key}" data-type="scale">
          ${[1, 2, 3, 4, 5].map(n => `<button type="button" data-value="${n}" aria-pressed="${v === n}">${n}</button>`).join('')}
        </div>
        <div class="scale-hint"><span>Low</span><span>High</span></div></div>`;
  }
  return '';
}

function installHint() {
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (standalone || localStorage.getItem('hideInstallHint')) return '';
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const how = ios ? 'In Safari, tap Share, then “Add to Home Screen”.' : 'Open your browser menu and choose “Add to Home screen” or “Install app”.';
  return `<aside class="hint" id="hint"><p><strong>Add this to your home screen</strong> so your logs stay safe on this phone. ${how}</p>
    <button type="button" id="hide-hint" aria-label="Dismiss">×</button></aside>`;
}

function lastCheckInText() {
  if (!state.lastCheckIn) return 'No check-ins yet';
  const d = new Date(state.lastCheckIn);
  return `Last check-in ${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}`;
}

function updateCheckIn() {
  const days = toSend().length;
  const notes = pendingNotes().length;
  const btn = document.getElementById('checkin');
  const sub = document.getElementById('checkin-sub');
  if (!btn) return;
  btn.disabled = state.sending || (days === 0 && notes === 0);
  btn.textContent = state.sending ? 'Checking in…' : 'Check in';
  const parts = [];
  if (days) parts.push(`${days} day${days === 1 ? '' : 's'}`);
  if (notes) parts.push('notes');
  sub.textContent = parts.length ? `Ready to send: ${parts.join(' and ')}` : 'All caught up';
}

function refreshChips() {
  document.querySelectorAll('.days button').forEach(b => {
    const e = state.entries.get(b.dataset.date);
    b.classList.toggle('pending', !!(hasData(e) && isPending(e)));
    b.classList.toggle('synced', !!(hasData(e) && !isPending(e)));
  });
}

// ---------- Events ----------

let saveTimer;
function flashSaved() {
  const el = document.getElementById('saved');
  if (!el) return;
  el.classList.add('show');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => el.classList.remove('show'), 1200);
}

async function setValue(key, value) {
  const date = state.selected;
  const e = state.entries.get(date) || { date, values: {}, updatedAt: 0, syncedAt: 0 };
  e.values = { ...e.values, [key]: value };
  e.updatedAt = Date.now();
  state.entries.set(date, e);
  await db.put('entries', e);
  refreshChips();
  updateCheckIn();
  flashSaved();
}

async function setNotes(text) {
  const week = mondayOf(state.selected);
  const n = state.notes.get(week) || { week, text: '', updatedAt: 0, syncedAt: 0 };
  n.text = text;
  n.updatedAt = Date.now();
  state.notes.set(week, n);
  await db.put('notes', n);
  updateCheckIn();
  flashSaved();
}

function bind() {
  document.querySelectorAll('.days button').forEach(b => b.addEventListener('click', () => {
    state.selected = b.dataset.date;
    render();
  }));

  document.querySelectorAll('.nav').forEach(b => b.addEventListener('click', () => {
    const target = addDays(mondayOf(state.selected), Number(b.dataset.week) * 7);
    // Land on the same weekday, but never in the future.
    const same = addDays(target, (parseIso(state.selected).getDay() + 6) % 7);
    state.selected = same > today() ? today() : same;
    render();
  }));

  document.querySelectorAll('#fields input, #fields select').forEach(el => el.addEventListener('input', () => {
    const raw = el.value.trim();
    let v = raw === '' ? null : raw;
    if (v !== null && el.dataset.type !== 'time') v = Number(v);
    if (v !== null && el.dataset.type === 'int') v = Math.round(v);
    if (typeof v === 'number' && !Number.isFinite(v)) return;
    setValue(el.dataset.key, v);
  }));

  document.querySelectorAll('.seg').forEach(group => group.addEventListener('click', ev => {
    const btn = ev.target.closest('button');
    if (!btn) return;
    const raw = btn.dataset.value;
    const value = group.dataset.type === 'bool' ? raw === 'true' : Number(raw);
    const already = btn.getAttribute('aria-pressed') === 'true';
    group.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', 'false'));
    if (!already) btn.setAttribute('aria-pressed', 'true');
    setValue(group.dataset.key, already ? null : value);
  }));

  const notes = document.getElementById('notes');
  let notesTimer;
  notes.addEventListener('input', () => {
    clearTimeout(notesTimer);
    notesTimer = setTimeout(() => setNotes(notes.value), 400);
  });

  document.getElementById('checkin').addEventListener('click', checkIn);

  const hide = document.getElementById('hide-hint');
  if (hide) hide.addEventListener('click', () => {
    localStorage.setItem('hideInstallHint', '1');
    document.getElementById('hint').remove();
  });
}

// ---------- Check-in ----------

async function checkIn() {
  if (state.sending) return;
  const entries = toSend();
  const notes = pendingNotes();
  if (!entries.length && !notes.length) return;
  if (!navigator.onLine) return toast('You’re offline. Your logs are saved here, so check in when you’re back online.');

  state.sending = true;
  updateCheckIn();
  // Remember exactly what was sent, so edits made while sending stay pending.
  const sentEntries = entries.map(e => ({ date: e.date, updatedAt: e.updatedAt }));
  const sentNotes = notes.map(n => ({ week: n.week, updatedAt: n.updatedAt }));

  try {
    const res = await api('POST', {
      entries: entries.map(e => ({ date: e.date, values: e.values })),
      notes: notes.map(n => ({ week: n.week, text: n.text })),
    });
    if (!res.ok) throw new Error(res.error === 'unknown_link' ? 'This link is no longer active.' : (res.message || res.error));

    const skipped = new Set((res.skipped || []).map(s => s.date));
    for (const s of sentEntries) {
      if (skipped.has(s.date)) continue;
      const e = state.entries.get(s.date);
      e.syncedAt = s.updatedAt;
      await db.put('entries', e);
    }
    for (const s of sentNotes) {
      if (skipped.has(s.week)) continue;
      const n = state.notes.get(s.week);
      n.syncedAt = s.updatedAt;
      await db.put('notes', n);
    }
    state.lastCheckIn = res.checkedInAt;
    await db.put('meta', res.checkedInAt, 'lastCheckIn');

    const invalid = (res.saved || []).filter(s => s.invalid && s.invalid.length);
    if (skipped.size) toast(`Checked in, but ${skipped.size} item${skipped.size === 1 ? '' : 's'} couldn’t be added. Let your coach know.`);
    else if (invalid.length) toast('Checked in. A few values looked wrong and were left out. Have a look and check in again.');
    else toast('Checked in. Your coach has this week’s logs.');
  } catch (err) {
    toast(`Check-in didn’t go through: ${err.message}. Your logs are still saved here.`);
  } finally {
    state.sending = false;
    const status = document.getElementById('status');
    if (status) status.textContent = lastCheckInText();
    refreshChips();
    updateCheckIn();
  }
}

let toastTimer;
function toast(text) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 4500);
}

boot();
