/**
 * Daily tab - clock, stopwatch, countdown timer, calendar, weather.
 * Pure logic in daily.js (Node-tested); this file is UI only.
 * All timers are torn down whenever the panel re-renders or the tab hides,
 * so nothing ticks (or beeps) in the background after you leave.
 */
import {
  formatHMS, monthGrid, MONTHS, dateFacts, clampDateYear,
  zoneClock, localZone, zoneMeta, zoneOffset, validTimeZone,
  searchZones, nearestZone, listZones, mapPoint, lonLatFromMap, nightPath,
  clampMapView, zoomMapView, panMapView,
  lookupCity, getWeather, createCalc, evalExpression, formatCalcNumber,
  parseStatsInput, statsSummary, linearRegression, everydaySummary,
  ALARM_DAY_LABELS, parseAlarmTime, alarmDaySummary, nextAlarmAt, alarmDueKey,
  CURRENCIES, getRatesCached, convertMoney, rateSourceLabel,
} from './daily.js';
import { WORLD_MAP } from './worldMap.js';
import { revealPanel } from '../utils/scrollPanel.js';
import {
  WORD_LENGTH, MAX_GUESSES, normalizeGuess, buildWordSet, scoreGuess,
  letterStatesFromGuesses, gameStatus, dayKeyOf, pickPuzzleAnswer, emptyStats,
  sanitizeStats, updateStats, buildShareText, hintPosition, hintMask, KEY_ROWS,
} from './wordGame.js';

const $ = (id) => document.getElementById(id);

export const DAILY_TOOLS = [
  { id: 'clock', label: '🕐 Clock', short: '🕐 Clock' },
  { id: 'watch', label: '⏱ Stopwatch', short: '⏱ Watch' },
  { id: 'timer', label: '⏲ Timer', short: '⏲ Timer' },
  { id: 'alarm', label: '⏰ Alarms', short: '⏰ Alarm' },
  { id: 'calendar', label: '📅 Calendar', short: '📅 Cal' },
  { id: 'weather', label: '⛅ Weather', short: '⛅ Sky' },
  { id: 'calc', label: '🧮 Calculator', short: '🧮 Calc' },
  { id: 'currency', label: '💱 Currency', short: '💱 FX' },
  { id: 'word', label: '🔤 Word Game', short: '🔤 Word' },
];

let activeTool = 'clock';
let clockTimer = null;
let watchTimer = null;
let timerTimer = null;
let calcKeys = null;
let clockCleanup = null;
let wordCleanup = null;
let calcMode = 'basic';
let everydayKind = 'percentage';
let sciAngle = 'deg';
let sciAns = null;
let sciHistory = [];

const ALARMS_KEY = 'ffx-daily-alarms-v1';
const MAX_ALARMS = 20;
let alarmTimer = null;
let alarmListRefresh = null;
let ringing = null;
let alarmCtx = null;

function stopClocks() {
  for (const t of [clockTimer, watchTimer, timerTimer]) {
    if (t) clearInterval(t);
  }
  clockTimer = watchTimer = timerTimer = null;
  if (clockCleanup) {
    clockCleanup();
    clockCleanup = null;
  }
  if (wordCleanup) {
    wordCleanup();
    wordCleanup = null;
  }
}

function toast(msg) {
  let t = $('app-toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'app-toast';
    t.className = 'toast';
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), 3200);
}

/* Mobile browsers only let audio start after a tap. Creating and resuming the
   context while the user is pressing Add alarm unlocks sound for later rings. */
function primeAlarmAudio() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!alarmCtx) alarmCtx = new AC();
    if (alarmCtx.state === 'suspended') alarmCtx.resume();
    const o = alarmCtx.createOscillator();
    const g = alarmCtx.createGain();
    g.gain.value = 0.0001;
    o.connect(g);
    g.connect(alarmCtx.destination);
    o.start();
    o.stop(alarmCtx.currentTime + 0.01);
  } catch { /* sound stays optional */ }
}

function alarm() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!alarmCtx) alarmCtx = new AC();
    if (alarmCtx.state === 'suspended') alarmCtx.resume();
    const ac = alarmCtx;
    [0, 0.35, 0.7].forEach((off) => {
      const o = ac.createOscillator();
      const g = ac.createGain();
      o.connect(g);
      g.connect(ac.destination);
      o.frequency.value = 880;
      const t0 = ac.currentTime + off;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.5, t0 + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.3);
      o.start(t0);
      o.stop(t0 + 0.32);
    });
  } catch { /* silent alarm is better than a crash */ }
}

/* ---------------- alarms (storage, scheduler, ringing banner) ---------------- */

function loadAlarms() {
  try {
    const raw = JSON.parse(localStorage.getItem(ALARMS_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((a) => a && parseAlarmTime(a.time))
      .slice(0, MAX_ALARMS)
      .map((a) => ({
        id: String(a.id || newAlarmId()),
        time: a.time,
        label: String(a.label || '').slice(0, 40),
        days: Array.isArray(a.days)
          ? a.days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
          : [],
        enabled: a.enabled !== false,
        lastFired: typeof a.lastFired === 'string' ? a.lastFired : null,
      }));
  } catch {
    return [];
  }
}

function saveAlarms(list) {
  try { localStorage.setItem(ALARMS_KEY, JSON.stringify(list)); } catch { /* private mode */ }
}

function newAlarmId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function ensureAlarmBanner() {
  let b = $('ffx-alarm-banner');
  if (b) return b;
  b = document.createElement('div');
  b.id = 'ffx-alarm-banner';
  b.className = 'alarm-banner';
  b.hidden = true;
  b.setAttribute('role', 'alert');
  b.setAttribute('aria-live', 'assertive');
  b.innerHTML = `
    <span class="alarm-bell" aria-hidden="true">⏰</span>
    <div class="alarm-copy">
      <strong data-alarm-time>07:00</strong>
      <span data-alarm-label>Alarm</span>
    </div>
    <button type="button" class="btn-secondary btn-mini" data-alarm-snooze>Snooze 5 min</button>
    <button type="button" class="btn-primary btn-mini" data-alarm-stop>Stop</button>`;
  b.querySelector('[data-alarm-stop]').addEventListener('click', stopRinging);
  b.querySelector('[data-alarm-snooze]').addEventListener('click', () => {
    if (ringing) snoozeAlarm(ringing.alarm);
  });
  document.body.appendChild(b);
  return b;
}

function stopRinging() {
  if (ringing) {
    clearInterval(ringing.beep);
    clearTimeout(ringing.auto);
    ringing = null;
  }
  const b = $('ffx-alarm-banner');
  if (b) b.hidden = true;
}

function ringAlarm(a) {
  stopRinging();
  const banner = ensureAlarmBanner();
  banner.querySelector('[data-alarm-time]').textContent = a.time;
  banner.querySelector('[data-alarm-label]').textContent = a.label || 'Alarm';
  banner.hidden = false;
  alarm();
  ringing = {
    alarm: a,
    beep: setInterval(alarm, 3000),
    auto: setTimeout(stopRinging, 60000),
  };
}

function snoozeAlarm(a) {
  const target = new Date(Date.now() + 5 * 60000);
  const pad = (n) => String(n).padStart(2, '0');
  const time = `${pad(target.getHours())}:${pad(target.getMinutes())}`;
  const list = loadAlarms();
  if (list.length < MAX_ALARMS) {
    list.push({
      id: newAlarmId(),
      time,
      label: `${a.label || 'Alarm'} (snoozed)`,
      days: [],
      enabled: true,
      lastFired: null,
    });
    saveAlarms(list);
  } else {
    toast(`Up to ${MAX_ALARMS} alarms - remove one before snoozing.`);
  }
  stopRinging();
  if (alarmListRefresh) alarmListRefresh();
  toast(`Snoozed to ${time}.`);
}

async function notifyAlarm(a) {
  const title = `⏰ ${a.time}`;
  const body = a.label || 'Alarm';
  try {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
      toast(`${title} · ${body}`);
      return;
    }
    if (navigator.serviceWorker && navigator.serviceWorker.getRegistration) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && reg.showNotification) {
        await reg.showNotification(title, {
          body,
          tag: 'ffx-alarm',
          renotify: true,
          requireInteraction: true,
          icon: '/icons/icon-192.png',
          badge: '/icons/icon-192.png',
          data: { url: '/' },
        });
        return;
      }
    }
    new Notification(title, { body, tag: 'ffx-alarm', icon: '/icons/icon-192.png' });
  } catch {
    toast(`${title} · ${body}`);
  }
}

function startAlarmScheduler() {
  if (alarmTimer) return;
  let lastRefresh = Date.now();
  const tick = () => {
    const now = new Date();
    const list = loadAlarms();
    let changed = false;
    for (const a of list) {
      const key = alarmDueKey(a, now);
      if (!key) continue;
      a.lastFired = key;
      if (!a.days.length) a.enabled = false; // one-shot alarms ring once
      changed = true;
      ringAlarm(a);
      notifyAlarm(a);
    }
    if (changed) {
      saveAlarms(list);
      lastRefresh = now.getTime();
      if (alarmListRefresh) alarmListRefresh();
    } else if (alarmListRefresh && now.getTime() - lastRefresh > 60000) {
      // Keep "next in 19 min" honest without touching the add form.
      lastRefresh = now.getTime();
      alarmListRefresh();
    }
  };
  alarmTimer = setInterval(tick, 5000);
  tick();
}

export function setupDailyTab() {
  $('daily-toolbar').addEventListener('click', (e) => {
    const btn = e.target.closest('.audio-tool-btn');
    if (!btn) return;
    activeTool = btn.dataset.tool;
    renderDailyTools();
    renderDailyPanel();
    revealPanel($('daily-panel'));
  });
  if (window.matchMedia) {
    window.matchMedia('(max-width: 640px)').addEventListener('change', () => renderDailyTools());
  }
  document.addEventListener('visibilitychange', () => {
    // Background tabs get throttled timers; stop ours rather than lie.
    if (document.hidden) stopClocks();
    else if (!document.getElementById('tab-content-daily').classList.contains('hidden')) renderDailyPanel();
  });
  // Leaving the tab stops the clocks; returning re-renders fresh.
  document.querySelectorAll('.nav-tab').forEach((b) => {
    b.addEventListener('click', () => {
      if (b.dataset.tab !== 'daily') stopClocks();
      else renderDailyPanel();
    });
  });
  renderDailyTools();
  startAlarmScheduler();
  window.addEventListener('storage', (e) => {
    if (e.key === ALARMS_KEY && alarmListRefresh) alarmListRefresh();
  });
  renderDailyPanel();
}

function renderDailyTools() {
  const narrow = window.matchMedia && window.matchMedia('(max-width: 640px)').matches;
  $('daily-toolbar').innerHTML = DAILY_TOOLS.map((t) =>
    `<button type="button" class="audio-tool-btn${activeTool === t.id ? ' active' : ''}" data-tool="${t.id}">${narrow && t.short ? t.short : t.label}</button>`
  ).join('');
}

/* ---------------- interactive world clock ---------------- */

const CLOCK_PINS_KEY = 'ffx-daily-clocks-v1';
const MAX_CLOCK_PINS = 24;
const MAX_MAP_ZOOM = 8;
const DEFAULT_PIN_ZONES = ['America/New_York', 'Europe/London', 'Asia/Tokyo', 'Australia/Sydney'];
let zoneOptionsCache = null;

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function loadClockPins() {
  const fallback = () => DEFAULT_PIN_ZONES.map((tz) => {
    const m = zoneMeta(tz);
    return { tz, city: m.city, country: m.country };
  });
  try {
    const raw = localStorage.getItem(CLOCK_PINS_KEY);
    if (!raw) return fallback();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return fallback();
    const seen = new Set();
    const out = [];
    for (const item of parsed) {
      const tz = typeof item === 'string' ? item : item && item.tz;
      if (!tz || seen.has(tz) || !validTimeZone(tz)) continue;
      seen.add(tz);
      const meta = zoneMeta(tz);
      out.push({
        tz,
        city: (item && item.city) || meta.city,
        country: (item && item.country) || meta.country,
        noMap: !!(item && item.noMap),
      });
    }
    return out;
  } catch {
    return fallback();
  }
}

function saveClockPins(pins) {
  try { localStorage.setItem(CLOCK_PINS_KEY, JSON.stringify(pins)); } catch { /* private mode */ }
}

function zoneDaySuffix(z) {
  return z.dayDiff === 1 ? ' - tomorrow' : z.dayDiff === -1 ? ' - yesterday' : '';
}

function renderClock(el) {
  const pins = loadClockPins();
  const localTz = localZone();
  let selected = null;
  let nightAt = 0;
  let sugItems = [];
  let sugIndex = -1;

  const grid = (() => {
    const lines = [];
    for (let lon = -150; lon < 180; lon += 30) {
      const a = mapPoint(lon, 90);
      const b = mapPoint(lon, -90);
      lines.push(`M${a.x} ${a.y}L${b.x} ${b.y}`);
    }
    for (let lat = -60; lat <= 60; lat += 30) {
      const a = mapPoint(-180, lat);
      const b = mapPoint(180, lat);
      lines.push(`M${a.x} ${a.y}L${b.x} ${b.y}`);
    }
    return lines.join('');
  })();

  const zoneOptions = zoneOptionsCache || (zoneOptionsCache = (() => {
    const groups = new Map();
    for (const tz of listZones()) {
      const region = tz.includes('/') ? tz.split('/')[0] : 'Other';
      if (!groups.has(region)) groups.set(region, []);
      groups.get(region).push(tz);
    }
    const order = ['Africa', 'America', 'Antarctica', 'Arctic', 'Asia', 'Atlantic', 'Australia', 'Europe', 'Indian', 'Pacific', 'Etc', 'Other'];
    const rank = (r) => { const i = order.indexOf(r); return i < 0 ? 99 : i; };
    return [...groups.entries()]
      .sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))
      .map(([region, zones]) => `<optgroup label="${escapeHtml(region)}">${zones
        .map((tz) => `<option value="${escapeHtml(tz)}">${escapeHtml(tz)}</option>`).join('')}</optgroup>`)
      .join('');
  })());

  el.innerHTML = `
    <div class="dy-clock-head">
      <div id="dy-clock-big" class="dy-clock-big">--:--:--</div>
      <div id="dy-clock-date" class="dy-clock-date"></div>
      <div id="dy-clock-local" class="dy-clock-local"></div>
    </div>
    <div class="dy-search">
      <input type="search" id="dy-clock-q" class="form-input" placeholder="Search any city, country or time zone" autocomplete="off" spellcheck="false" role="combobox" aria-autocomplete="list" aria-label="Search a city or time zone" aria-expanded="false" aria-controls="dy-clock-sug" />
      <div id="dy-clock-sug" class="dy-sug" role="listbox" hidden></div>
    </div>
    <div class="dy-map-card">
      <div class="dy-map-zoom" role="group" aria-label="Map zoom">
        <button type="button" class="dy-zoom-btn" id="dy-zoom-out" aria-label="Zoom out" title="Zoom out">-</button>
        <span class="dy-zoom-level" id="dy-zoom-level" aria-live="polite">1x</span>
        <button type="button" class="dy-zoom-btn" id="dy-zoom-in" aria-label="Zoom in" title="Zoom in">+</button>
        <button type="button" class="dy-zoom-btn dy-zoom-reset" id="dy-zoom-reset" aria-label="Reset zoom" title="Reset zoom">&#8634;</button>
      </div>
      <svg id="dy-map" class="dy-map" viewBox="0 0 1000 500" role="img" aria-label="World map. Click a region to see its local time. Scroll or pinch to zoom, drag to pan.">
        <rect x="0" y="0" width="1000" height="500" class="dy-map-sea"></rect>
        <path class="dy-map-grid" d="${grid}"></path>
        <path class="dy-map-land" d="${WORLD_MAP.path}"></path>
        <path id="dy-map-night" class="dy-map-night" d=""></path>
        <g id="dy-map-dots"></g>
        <circle id="dy-map-marker" class="dy-map-marker" r="8" style="display:none"></circle>
      </svg>
      <div class="dy-map-hint">
        <span id="dy-map-label">Tap the map to pick a place. Scroll or pinch to zoom.</span>
        <button type="button" class="btn-secondary btn-mini" id="dy-clock-local-btn">My location</button>
      </div>
    </div>
    <div id="dy-clock-selected" class="dy-sel" hidden></div>
    <details class="dy-zone-pick">
      <summary>Browse all ${listZones().length} time zones</summary>
      <select id="dy-clock-zone" class="form-input" aria-label="Choose any time zone">
        <option value="">Choose a time zone...</option>
        ${zoneOptions}
      </select>
    </details>
    <div class="dy-list-head">
      <span>My clocks</span>
      <span class="field-hint" id="dy-clock-count"></span>
    </div>
    <div id="dy-world" class="dy-pins"></div>
    <p class="field-hint">Pins stay in this browser. Times use your device's built-in IANA time-zone data, so daylight saving is handled automatically.</p>`;

  const svg = $('dy-map');
  const nightEl = $('dy-map-night');
  const marker = $('dy-map-marker');
  const dotsEl = $('dy-map-dots');
  const pinsEl = $('dy-world');
  const selectedEl = $('dy-clock-selected');
  const mapLabel = $('dy-map-label');
  const searchInput = $('dy-clock-q');
  const sugEl = $('dy-clock-sug');
  const zoomLevelEl = $('dy-zoom-level');
  const zoomInBtn = $('dy-zoom-in');
  const zoomOutBtn = $('dy-zoom-out');
  let view = { x: 0, y: 0, w: WORLD_MAP.width, h: WORLD_MAP.height };
  let suppressClick = false;
  let drag = null;
  let pinch = null;
  const pointers = new Map();

  const applyView = () => {
    svg.setAttribute('viewBox', `${view.x} ${view.y} ${view.w} ${view.h}`);
    const level = WORLD_MAP.width / view.w;
    zoomLevelEl.textContent = `${level >= 1.05 ? level.toFixed(1) : '1'}x`;
    svg.classList.toggle('zoomed', view.w < WORLD_MAP.width - 0.5);
    zoomInBtn.disabled = view.w <= WORLD_MAP.width / MAX_MAP_ZOOM + 0.5;
    zoomOutBtn.disabled = view.w >= WORLD_MAP.width - 0.5;
  };

  const setView = (next) => {
    view = clampMapView(next, WORLD_MAP.width, WORLD_MAP.height, MAX_MAP_ZOOM);
    applyView();
  };

  const zoomAt = (factor, px, py) => {
    view = zoomMapView(view, factor, px, py, WORLD_MAP.width, WORLD_MAP.height, MAX_MAP_ZOOM);
    applyView();
  };

  const svgPoint = (clientX, clientY) => {
    const ctm = svg.getScreenCTM && svg.getScreenCTM();
    if (!ctm) return { x: 0, y: 0 };
    const pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    return pt.matrixTransform(ctm.inverse());
  };

  const ensureVisible = () => {
    if (!selected || selected.noMap || selected.lat == null || selected.lon == null) return;
    if (view.w >= WORLD_MAP.width - 0.5) return;
    const p = mapPoint(selected.lon, selected.lat, WORLD_MAP.width, WORLD_MAP.height);
    const marginX = view.w * 0.12;
    const marginY = view.h * 0.12;
    const outside = p.x < view.x + marginX || p.x > view.x + view.w - marginX
      || p.y < view.y + marginY || p.y > view.y + view.h - marginY;
    if (outside) setView({ ...view, x: p.x - view.w / 2, y: p.y - view.h / 2 });
  };

  const updateSelectedTime = (now = new Date()) => {
    if (!selected) return;
    const z = zoneClock(selected.tz, now);
    const timeEl = $('dy-sel-time');
    if (!timeEl) return;
    timeEl.textContent = z.time;
    $('dy-sel-date').textContent = `${z.date}${zoneDaySuffix(z)}`;
    $('dy-sel-off').textContent = z.offsetLabel;
  };

  const updatePinTimes = (now = new Date()) => {
    pins.forEach((p, i) => {
      const z = zoneClock(p.tz, now);
      const timeEl = $(`dy-pin-t-${i}`);
      if (!timeEl) return;
      timeEl.textContent = z.time;
      $(`dy-pin-d-${i}`).textContent = `${z.date}${zoneDaySuffix(z)}`;
      $(`dy-pin-o-${i}`).textContent = z.offsetLabel;
    });
  };

  const placeMarker = () => {
    if (!selected || selected.noMap) { marker.style.display = 'none'; return; }
    const meta = zoneMeta(selected.tz);
    const lat = selected.lat != null ? selected.lat : meta.lat;
    const lon = selected.lon != null ? selected.lon : meta.lon;
    if (lat == null || lon == null) { marker.style.display = 'none'; return; }
    const p = mapPoint(lon, lat);
    marker.setAttribute('cx', p.x);
    marker.setAttribute('cy', p.y);
    marker.style.display = '';
  };

  const renderSelected = () => {
    if (!selected) {
      selectedEl.hidden = true;
      selectedEl.innerHTML = '';
      mapLabel.textContent = 'Tap the map to pick a place. Scroll or pinch to zoom.';
      placeMarker();
      return;
    }
    const pinned = pins.some((p) => p.tz === selected.tz);
    selectedEl.hidden = false;
    selectedEl.innerHTML = `
      <div class="dy-sel-top">
        <div class="dy-sel-place">
          <span class="dy-sel-name">${escapeHtml(selected.city)}</span>
          <span class="dy-sel-where">${escapeHtml(selected.country || selected.tz)}</span>
        </div>
        <span class="dy-off" id="dy-sel-off"></span>
      </div>
      <div class="dy-sel-time" id="dy-sel-time">--:--:--</div>
      <div class="dy-sel-date" id="dy-sel-date"></div>
      <div class="dy-sel-actions">
        <button type="button" class="btn-primary btn-mini" id="dy-sel-pin">${pinned ? 'Unpin' : 'Pin clock'}</button>
        <button type="button" class="btn-secondary btn-mini" id="dy-sel-close">Close</button>
      </div>`;
    $('dy-sel-pin').addEventListener('click', () => togglePin(selected));
    $('dy-sel-close').addEventListener('click', () => { selected = null; renderSelected(); });
    if (selected.distanceKm != null && selected.distanceKm > 0) {
      mapLabel.textContent = `Closest clock: ${selected.city}${selected.country ? ', ' + selected.country : ''} - about ${Math.round(selected.distanceKm)} km from your tap.`;
    } else {
      mapLabel.textContent = `Showing ${selected.city}${selected.country ? ', ' + selected.country : ''}.`;
    }
    placeMarker();
    updateSelectedTime();
  };

  const renderPins = () => {
    $('dy-clock-count').textContent = pins.length ? `${pins.length} pinned` : '';
    if (!pins.length) {
      pinsEl.innerHTML = '<p class="dy-empty">No clocks pinned. Search a city or tap the map, then press Pin clock.</p>';
      return;
    }
    pinsEl.innerHTML = pins.map((p, i) => `
      <div class="dy-pin">
        <button type="button" class="dy-pin-main" data-pin="${i}" title="Show ${escapeHtml(p.city)} on the map">
          <span class="dy-pin-name">${escapeHtml(p.city)}</span>
          <span class="dy-pin-country">${escapeHtml(p.country || p.tz)}</span>
        </button>
        <span class="dy-pin-time" id="dy-pin-t-${i}">--:--:--</span>
        <span class="dy-pin-meta"><span id="dy-pin-d-${i}"></span><span id="dy-pin-o-${i}" class="dy-off"></span></span>
        <button type="button" class="dy-pin-del" data-del="${i}" aria-label="Remove ${escapeHtml(p.city)}">&#10005;</button>
      </div>`).join('');
    updatePinTimes();
  };

  const renderDots = () => {
    const seen = new Set();
    const parts = [];
    for (const p of pins) {
      if (seen.has(p.tz)) continue;
      seen.add(p.tz);
      if (p.noMap) continue;
      const meta = zoneMeta(p.tz);
      if (meta.lat == null) continue;
      const pt = mapPoint(meta.lon, meta.lat);
      parts.push(`<circle class="dy-map-dot" data-zone="${escapeHtml(p.tz)}" cx="${pt.x}" cy="${pt.y}" r="6"><title>${escapeHtml(p.city)}</title></circle>`);
    }
    dotsEl.innerHTML = parts.join('');
  };

  const togglePin = (entry) => {
    if (!entry || !entry.tz) return;
    const idx = pins.findIndex((p) => p.tz === entry.tz);
    if (idx >= 0) pins.splice(idx, 1);
    else {
      if (pins.length >= MAX_CLOCK_PINS) {
        toast(`Up to ${MAX_CLOCK_PINS} clocks - remove one first.`);
        return;
      }
      const meta = zoneMeta(entry.tz);
      pins.push({
        tz: entry.tz,
        city: entry.city || meta.city,
        country: entry.country || meta.country,
        noMap: !!entry.noMap,
      });
    }
    saveClockPins(pins);
    renderPins();
    renderDots();
    renderSelected();
  };

  const selectZone = (entry) => {
    if (!entry || !validTimeZone(entry.tz)) return;
    const meta = zoneMeta(entry.tz);
    const pinned = pins.find((p) => p.tz === entry.tz);
    selected = {
      tz: entry.tz,
      city: entry.city || (pinned && pinned.city) || meta.city,
      country: entry.country != null ? entry.country : ((pinned && pinned.country) || meta.country),
      lat: entry.noMap ? null : (entry.lat != null ? entry.lat : meta.lat),
      lon: entry.noMap ? null : (entry.lon != null ? entry.lon : meta.lon),
      distanceKm: entry.distanceKm,
      noMap: !!entry.noMap,
    };
    renderSelected();
    ensureVisible();
  };

  const closeSuggestions = () => {
    sugEl.hidden = true;
    sugEl.innerHTML = '';
    sugItems = [];
    sugIndex = -1;
    searchInput.setAttribute('aria-expanded', 'false');
  };

  const paintSuggestion = () => {
    sugEl.querySelectorAll('.dy-sug-item').forEach((b, i) => {
      b.classList.toggle('active', i === sugIndex);
      b.setAttribute('aria-selected', i === sugIndex ? 'true' : 'false');
    });
  };

  const showSuggestions = () => {
    const q = searchInput.value.trim();
    if (!q) { closeSuggestions(); return; }
    sugItems = searchZones(q, 8);
    sugIndex = -1;
    if (!sugItems.length) {
      sugEl.innerHTML = '<p class="dy-sug-empty">No match. Try a city, country or zone such as Asia/Kolkata.</p>';
      sugEl.hidden = false;
      searchInput.setAttribute('aria-expanded', 'true');
      return;
    }
    sugEl.innerHTML = sugItems.map((it, i) => `
      <button type="button" class="dy-sug-item" role="option" aria-selected="false" data-sug="${i}">
        <span class="dy-sug-name">${escapeHtml(it.city)}${it.country ? `<small>${escapeHtml(it.country)}</small>` : ''}</span>
        <span class="dy-sug-zone">${escapeHtml(zoneOffset(it.tz).label)} - ${escapeHtml(it.tz)}</span>
      </button>`).join('');
    sugEl.hidden = false;
    searchInput.setAttribute('aria-expanded', 'true');
  };

  const chooseSuggestion = (item) => {
    if (!item) return;
    selectZone(item);
    searchInput.value = '';
    closeSuggestions();
  };

  searchInput.addEventListener('input', showSuggestions);
  searchInput.addEventListener('focus', showSuggestions);
  searchInput.addEventListener('blur', () => { setTimeout(closeSuggestions, 120); });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeSuggestions(); searchInput.blur(); return; }
    if (sugEl.hidden || !sugItems.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      sugIndex = (sugIndex + 1) % sugItems.length;
      paintSuggestion();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      sugIndex = sugIndex <= 0 ? sugItems.length - 1 : sugIndex - 1;
      paintSuggestion();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      chooseSuggestion(sugItems[sugIndex >= 0 ? sugIndex : 0]);
    }
  });

  sugEl.addEventListener('mousedown', (e) => e.preventDefault());
  sugEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sug]');
    if (!btn) return;
    chooseSuggestion(sugItems[Number(btn.dataset.sug)]);
  });

  const onMapClick = (e) => {
    if (suppressClick) { suppressClick = false; return; }
    const dot = e.target.closest('[data-zone]');
    if (dot) {
      const tz = dot.dataset.zone;
      const pin = pins.find((p) => p.tz === tz);
      const meta = zoneMeta(tz);
      selectZone(pin ? { ...meta, city: pin.city, country: pin.country } : meta);
      return;
    }
    const local = svgPoint(e.clientX, e.clientY);
    const { lon, lat } = lonLatFromMap(local.x, local.y, WORLD_MAP.width, WORLD_MAP.height);
    selectZone(nearestZone(lon, lat));
  };
  svg.addEventListener('click', onMapClick);

  const onWheel = (e) => {
    e.preventDefault();
    const p = svgPoint(e.clientX, e.clientY);
    zoomAt(e.deltaY < 0 ? 1.28 : 1 / 1.28, p.x, p.y);
  };
  svg.addEventListener('wheel', onWheel, { passive: false });

  zoomInBtn.addEventListener('click', () => zoomAt(1.6, view.x + view.w / 2, view.y + view.h / 2));
  zoomOutBtn.addEventListener('click', () => zoomAt(1 / 1.6, view.x + view.w / 2, view.y + view.h / 2));
  $('dy-zoom-reset').addEventListener('click', () => setView({
    x: 0, y: 0, w: WORLD_MAP.width, h: WORLD_MAP.height,
  }));

  const endPointer = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size === 0) {
      const moved = (drag && drag.moved) || !!pinch;
      drag = null;
      pinch = null;
      svg.classList.remove('dragging');
      if (moved) {
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 0);
      }
    } else if (pointers.size === 1) {
      const p = [...pointers.values()][0];
      drag = { x: p.x, y: p.y, moved: true };
      pinch = null;
    }
  };

  const onPointerDown = (e) => {
    if (e.button != null && e.button !== 0) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      drag = { x: e.clientX, y: e.clientY, moved: false };
      pinch = null;
      svg.classList.add('dragging');
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = {
        startDist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        center: svgPoint((a.x + b.x) / 2, (a.y + b.y) / 2),
        startView: { ...view },
      };
      drag = null;
    }
  };

  const onPointerMove = (e) => {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size >= 2 && pinch) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const start = pinch.startView;
      const w = Math.min(WORLD_MAP.width, Math.max(
        WORLD_MAP.width / MAX_MAP_ZOOM,
        start.w / (dist / pinch.startDist),
      ));
      const h = (w / WORLD_MAP.width) * WORLD_MAP.height;
      const rx = (pinch.center.x - start.x) / start.w;
      const ry = (pinch.center.y - start.y) / start.h;
      setView({ w, x: pinch.center.x - rx * w, y: pinch.center.y - ry * h });
      return;
    }
    if (!drag) return;
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    if (!dx && !dy) return;
    if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 4) drag.moved = true;
    const ctm = svg.getScreenCTM && svg.getScreenCTM();
    if (!ctm || !ctm.a || !ctm.d) return;
    setView(panMapView(view, dx / ctm.a, dy / ctm.d, WORLD_MAP.width, WORLD_MAP.height, MAX_MAP_ZOOM));
  };

  svg.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', endPointer);
  window.addEventListener('pointercancel', endPointer);
  clockCleanup = () => {
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', endPointer);
    window.removeEventListener('pointercancel', endPointer);
  };

  pinsEl.addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (del) {
      const i = Number(del.dataset.del);
      if (Number.isInteger(i) && pins[i]) {
        pins.splice(i, 1);
        saveClockPins(pins);
        renderPins();
        renderDots();
        renderSelected();
      }
      return;
    }
    const row = e.target.closest('[data-pin]');
    if (row) {
      const p = pins[Number(row.dataset.pin)];
      if (p) selectZone(p);
    }
  });

  $('dy-clock-local-btn').addEventListener('click', () => selectZone({
    tz: localTz, city: 'My location', country: '', noMap: true,
  }));
  $('dy-clock-zone').addEventListener('change', (e) => {
    const tz = e.target.value;
    e.target.value = '';
    if (tz) selectZone(zoneMeta(tz));
  });

  const refreshNight = () => nightEl.setAttribute('d', nightPath(new Date(), WORLD_MAP.width, WORLD_MAP.height));

  const tick = () => {
    const now = new Date();
    const local = zoneClock(localTz, now);
    $('dy-clock-big').textContent = local.time;
    $('dy-clock-date').textContent = local.date;
    $('dy-clock-local').textContent = `Your local time - ${local.offsetLabel}`;
    updatePinTimes(now);
    updateSelectedTime(now);
    if (now.getTime() - nightAt > 30000) {
      nightAt = now.getTime();
      refreshNight();
    }
  };

  renderPins();
  renderDots();
  renderSelected();
  applyView();
  tick();
  clockTimer = setInterval(tick, 1000);
}

/* ---------------- calculator (basic / scientific / statistics) ---------------- */

function renderCalc(el) {
  if (calcKeys) {
    document.removeEventListener('keydown', calcKeys);
    calcKeys = null;
  }
  const MODES = [['basic', 'Basic'], ['sci', 'Scientific'], ['stats', 'Statistics'], ['everyday', 'Everyday']];
  el.innerHTML = `
    <div class="dy-seg" role="tablist" aria-label="Calculator mode">
      ${MODES.map(([id, label]) => `<button type="button" role="tab" class="dy-seg-btn" data-calc-mode="${id}" aria-selected="${calcMode === id}">${label}</button>`).join('')}
    </div>
    <div id="dy-calc-pane"></div>`;
  const pane = $('dy-calc-pane');
  const drawPane = () => {
    if (calcKeys) {
      document.removeEventListener('keydown', calcKeys);
      calcKeys = null;
    }
    pane.innerHTML = '';
    if (calcMode === 'sci') renderSciCalc(pane);
    else if (calcMode === 'stats') renderStatsCalc(pane);
    else if (calcMode === 'everyday') renderEverydayCalc(pane);
    else renderBasicCalc(pane);
  };
  el.querySelectorAll('[data-calc-mode]').forEach((b) => {
    b.addEventListener('click', () => {
      if (calcMode === b.dataset.calcMode) return;
      calcMode = b.dataset.calcMode;
      el.querySelectorAll('[data-calc-mode]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
      drawPane();
    });
  });
  drawPane();
}

function renderBasicCalc(pane) {
  const calc = createCalc();
  const KEYS = [
    ['C', 'clear', 'btn-secondary'], ['⌫', 'back', 'btn-secondary'], ['%', 'percent', 'btn-secondary'], ['÷', '/', 'btn-secondary'],
    ['7', '7', 'btn-secondary'], ['8', '8', 'btn-secondary'], ['9', '9', 'btn-secondary'], ['×', '*', 'btn-secondary'],
    ['4', '4', 'btn-secondary'], ['5', '5', 'btn-secondary'], ['6', '6', 'btn-secondary'], ['−', '-', 'btn-secondary'],
    ['1', '1', 'btn-secondary'], ['2', '2', 'btn-secondary'], ['3', '3', 'btn-secondary'], ['+', '+', 'btn-secondary'],
    ['±', 'negate', 'btn-secondary'], ['0', '0', 'btn-secondary'], ['.', 'dot', 'btn-secondary'], ['=', 'equals', 'btn-primary'],
  ];
  pane.innerHTML = `
    <div id="dy-cc-out" class="tt-calc-out">0</div>
    <div class="tt-calc">
      ${KEYS.map(([label, act, cls]) => `<button type="button" class="${cls}" data-cc="${act}">${label}</button>`).join('')}
    </div>
    <p class="editor-hint">Your physical keyboard works too (0-9 + − × ÷ . %). Immediate execution, like a pocket calculator.</p>`;
  const show = () => { $('dy-cc-out').textContent = calc.display(); };
  const press = (act) => {
    if (/^[0-9]$/.test(act)) calc.digit(act);
    else if (act === 'dot') calc.dot();
    else if (['+', '-', '*', '/'].includes(act)) calc.setOp(act);
    else if (act === 'equals') calc.equals();
    else if (act === 'clear') calc.clear();
    else if (act === 'back') calc.back();
    else if (act === 'negate') calc.negate();
    else if (act === 'percent') calc.percent();
    show();
  };
  pane.querySelectorAll('[data-cc]').forEach((b) => b.addEventListener('click', () => press(b.dataset.cc)));
  const onKey = (e) => {
    if (activeTool !== 'calc' || document.getElementById('tab-content-daily').classList.contains('hidden')) return;
    const tgt = e.target;
    if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.tagName === 'SELECT' || tgt.isContentEditable)) return;
    const map = { '+': '+', '-': '-', '*': '*', '/': '/', '.': 'dot', ',': 'dot', Enter: 'equals', '=': 'equals', Backspace: 'back', '%': 'percent' };
    if (/^[0-9]$/.test(e.key)) { press(e.key); e.preventDefault(); }
    else if (e.key in map) { press(map[e.key]); e.preventDefault(); }
    else if (e.key === 'Delete' || e.key.toLowerCase() === 'c') { press('clear'); }
  };
  document.addEventListener('keydown', onKey);
  calcKeys = onKey;
  show();
}

const SCI_KEYS = [
  ['sin(', 'sin('], ['cos(', 'cos('], ['tan(', 'tan('], ['C', 'clear'],
  ['ln(', 'ln('], ['log(', 'log('], ['√(', 'sqrt('], ['⌫', 'back'],
  ['(', '('], [')', ')'], ['^', '^'], ['÷', '/'],
  ['7', '7'], ['8', '8'], ['9', '9'], ['×', '*'],
  ['4', '4'], ['5', '5'], ['6', '6'], ['−', '-'],
  ['1', '1'], ['2', '2'], ['3', '3'], ['+', '+'],
  ['0', '0'], ['.', '.'], ['±', 'negate'], ['=', 'equals'],
];

function renderSciCalc(pane) {
  pane.innerHTML = `
    <div class="dy-sci-display">
      <input id="dy-sci-expr" class="dy-sci-expr" type="text" inputmode="text" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Expression" placeholder="0" />
      <div id="dy-sci-out" class="dy-sci-out" aria-live="polite">0</div>
    </div>
    <div class="dy-sci-chips">
      <button type="button" class="dy-chip" data-sci="π">π</button>
      <button type="button" class="dy-chip" data-sci="e">e</button>
      <button type="button" class="dy-chip" data-sci="!">x!</button>
      <button type="button" class="dy-chip" data-sci="^2">x²</button>
      <button type="button" class="dy-chip" data-sci="inv">1/x</button>
      <button type="button" class="dy-chip" data-sci="%">%</button>
      <button type="button" class="dy-chip" data-sci="ans">Ans</button>
      <button type="button" class="dy-chip" id="dy-sci-angle" aria-pressed="${sciAngle === 'deg'}" title="Toggle degrees / radians">${sciAngle === 'deg' ? 'DEG' : 'RAD'}</button>
    </div>
    <div class="tt-calc dy-sci-pad">
      ${SCI_KEYS.map(([label, token]) => `<button type="button" class="${token === 'equals' ? 'btn-primary' : 'btn-secondary'}" data-sci="${escapeHtml(token)}">${label}</button>`).join('')}
    </div>
    <div id="dy-sci-hist" class="dy-sci-hist"></div>
    <p class="editor-hint">Type or tap a full expression: brackets, ^ powers, ! factorial, sin/cos/tan (degrees by default), ln/log, √, π and e. Enter evaluates, Escape clears.</p>`;

  const input = $('dy-sci-expr');
  const out = $('dy-sci-out');
  const histEl = $('dy-sci-hist');
  const pad = pane.querySelector('.dy-sci-pad');
  const angleBtn = $('dy-sci-angle');

  const update = () => {
    const expr = input.value;
    if (!expr.trim()) {
      out.textContent = '0';
      out.classList.remove('err');
      return;
    }
    const r = evalExpression(expr, { angle: sciAngle });
    out.textContent = r.ok ? `= ${formatCalcNumber(r.value)}` : r.error;
    out.classList.toggle('err', !r.ok);
  };

  const insert = (text) => {
    const start = input.selectionStart == null ? input.value.length : input.selectionStart;
    const end = input.selectionEnd == null ? start : input.selectionEnd;
    input.setRangeText(text, start, end, 'end');
    input.focus();
    update();
  };

  const backspace = () => {
    const start = input.selectionStart == null ? input.value.length : input.selectionStart;
    const end = input.selectionEnd == null ? start : input.selectionEnd;
    if (start !== end) input.setRangeText('', start, end, 'end');
    else if (start > 0) input.setRangeText('', start - 1, start, 'end');
    input.focus();
    update();
  };

  const invert = () => {
    const start = input.selectionStart == null ? 0 : input.selectionStart;
    const end = input.selectionEnd == null ? start : input.selectionEnd;
    if (start !== end) {
      input.setRangeText(`1/(${input.value.slice(start, end)})`, start, end, 'end');
    } else if (input.value.trim()) {
      input.value = `1/(${input.value.trim()})`;
      input.setSelectionRange(input.value.length, input.value.length);
    } else {
      input.value = '1/(';
      input.setSelectionRange(input.value.length, input.value.length);
    }
    input.focus();
    update();
  };

  const negate = () => {
    const start = input.selectionStart == null ? 0 : input.selectionStart;
    const end = input.selectionEnd == null ? start : input.selectionEnd;
    if (start !== end) {
      input.setRangeText(`-(${input.value.slice(start, end)})`, start, end, 'end');
    } else {
      const v = input.value;
      input.value = v.trim().startsWith('-') ? v.replace('-', '') : `-${v}`;
      input.setSelectionRange(input.value.length, input.value.length);
    }
    input.focus();
    update();
  };

  const renderHistory = () => {
    if (!sciHistory.length) {
      histEl.innerHTML = '';
      return;
    }
    histEl.innerHTML = `<span class="dy-sci-hist-label">Recent</span>${sciHistory.map((h, i) =>
      `<button type="button" class="dy-sci-hist-item" data-hist="${i}" title="Use this expression again">${escapeHtml(h.expr)} = ${escapeHtml(h.value)}</button>`).join('')}`;
  };

  const equals = () => {
    const expr = input.value.trim();
    if (!expr) return;
    const r = evalExpression(expr, { angle: sciAngle });
    if (!r.ok) {
      out.textContent = r.error;
      out.classList.add('err');
      return;
    }
    const value = formatCalcNumber(r.value);
    sciAns = value;
    sciHistory = [{ expr, value }, ...sciHistory].slice(0, 5);
    renderHistory();
    input.value = value;
    input.setSelectionRange(value.length, value.length);
    update();
  };

  const onSci = (token) => {
    if (token === 'clear') { input.value = ''; input.focus(); update(); return; }
    if (token === 'back') { backspace(); return; }
    if (token === 'equals') { equals(); return; }
    if (token === 'negate') { negate(); return; }
    if (token === 'inv') { invert(); return; }
    if (token === 'ans') {
      if (sciAns == null) { toast('Nothing to reuse yet - press = first.'); input.focus(); return; }
      insert(sciAns);
      return;
    }
    insert(token);
  };

  pad.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sci]');
    if (b) onSci(b.dataset.sci);
  });
  const chips = pane.querySelector('.dy-sci-chips');
  chips.querySelectorAll('[data-sci]').forEach((b) => {
    b.addEventListener('click', () => onSci(b.dataset.sci));
  });
  // Keep the caret in the expression when a keypad button is pressed.
  const keepFocus = (e) => {
    if (e.target.closest('[data-sci]')) e.preventDefault();
  };
  pad.addEventListener('mousedown', keepFocus);
  chips.addEventListener('mousedown', keepFocus);
  angleBtn.addEventListener('click', () => {
    sciAngle = sciAngle === 'deg' ? 'rad' : 'deg';
    angleBtn.textContent = sciAngle === 'deg' ? 'DEG' : 'RAD';
    angleBtn.setAttribute('aria-pressed', String(sciAngle === 'deg'));
    update();
  });
  histEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-hist]');
    if (!b) return;
    const h = sciHistory[Number(b.dataset.hist)];
    if (!h) return;
    input.value = h.expr;
    input.setSelectionRange(input.value.length, input.value.length);
    input.focus();
    update();
  });
  input.addEventListener('input', update);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); equals(); }
    else if (e.key === 'Escape') { e.preventDefault(); input.value = ''; update(); }
  });

  renderHistory();
  update();
}

const STAT_TILES = [
  ['n', (s) => String(s.n)],
  ['Sum', (s) => fmtStat(s.sum)],
  ['Mean', (s) => fmtStat(s.mean)],
  ['Median', (s) => fmtStat(s.median)],
  ['Mode', (s) => (s.modes.length ? s.modes.map(fmtStat).join(', ') : 'none')],
  ['Min', (s) => fmtStat(s.min)],
  ['Max', (s) => fmtStat(s.max)],
  ['Range', (s) => fmtStat(s.range)],
  ['Q1', (s) => fmtStat(s.q1)],
  ['Q3', (s) => fmtStat(s.q3)],
  ['IQR', (s) => fmtStat(s.iqr)],
  ['σ² (pop)', (s) => fmtStat(s.variance)],
  ['σ (pop)', (s) => fmtStat(s.sd)],
  ['s² (sample)', (s) => fmtStat(s.sampleVariance)],
  ['s (sample)', (s) => fmtStat(s.sampleSd)],
];

function fmtStat(v) {
  if (v == null || !Number.isFinite(v)) return '-';
  return formatCalcNumber(Number(v.toPrecision(6)));
}

function statTilesHTML(summary) {
  return `<div class="dy-stat-grid">${STAT_TILES.map(([label, get]) =>
    `<div class="dy-stat"><span>${label}</span><strong>${escapeHtml(get(summary))}</strong></div>`).join('')}</div>`;
}

function renderStatsCalc(pane) {
  pane.innerHTML = `
    <label class="control-label" for="dy-stats-in">Values</label>
    <textarea id="dy-stats-in" class="form-input dy-stats-in" rows="4" placeholder="12, 15, 9, 22, 30&#10;One (x, y) pair per line also gives correlation"></textarea>
    <div class="editor-actions">
      <button type="button" class="btn-secondary btn-mini" id="dy-stats-example-values">Example values</button>
      <button type="button" class="btn-secondary btn-mini" id="dy-stats-example-pairs">Example pairs</button>
      <button type="button" class="btn-secondary btn-mini" id="dy-stats-clear">Clear</button>
    </div>
    <div id="dy-stats-out" class="dy-stats-out"></div>
    <p class="editor-hint">Separate numbers with commas, spaces or new lines. If every line holds exactly two numbers they are read as (x, y) pairs and you also get Pearson r and the least-squares line. Nothing is uploaded.</p>`;
  const input = $('dy-stats-in');
  const out = $('dy-stats-out');
  const EXAMPLE_VALUES = '12, 15, 9, 22, 30, 18, 25, 27, 14, 19';
  const EXAMPLE_PAIRS = '1 2.1\n2 4.3\n3 6.2\n4 7.9\n5 10.4\n6 12.1';

  const draw = () => {
    const parsed = parseStatsInput(input.value);
    const rejected = parsed.rejected.length
      ? `<p class="editor-hint">Ignored: ${escapeHtml(parsed.rejected.slice(0, 6).join(', '))}</p>`
      : '';
    if (!parsed.numbers.length) {
      out.innerHTML = '<p class="editor-hint">Type a few numbers, or load an example.</p>';
      return;
    }
    if (parsed.pairs) {
      const reg = linearRegression(parsed.pairs);
      const xs = statsSummary(parsed.pairs.map((p) => p[0]));
      const ys = statsSummary(parsed.pairs.map((p) => p[1]));
      const card = reg
        ? `<div class="dy-stat-card">
            <div class="dy-stat-line">y = ${fmtStat(reg.slope)}x ${reg.intercept < 0 ? '-' : '+'} ${fmtStat(Math.abs(reg.intercept))}</div>
            <div class="dy-stat-card-row"><span>r</span><strong>${fmtStat(reg.r)}</strong></div>
            <div class="dy-stat-card-row"><span>r²</span><strong>${fmtStat(reg.r2)}</strong></div>
            <div class="dy-stat-card-row"><span>Pairs</span><strong>${reg.n}</strong></div>
          </div>`
        : '<p class="editor-hint">Every x value is the same, so there is no unique line.</p>';
      out.innerHTML = `
        ${card}
        <div class="dy-stat-cols">
          <div><h4 class="dy-stat-title">X values</h4>${statTilesHTML(xs)}</div>
          <div><h4 class="dy-stat-title">Y values</h4>${statTilesHTML(ys)}</div>
        </div>
        ${rejected}`;
      return;
    }
    out.innerHTML = `${statTilesHTML(statsSummary(parsed.numbers))}${rejected}`;
  };

  input.addEventListener('input', draw);
  $('dy-stats-example-values').addEventListener('click', () => {
    input.value = EXAMPLE_VALUES;
    draw();
  });
  $('dy-stats-example-pairs').addEventListener('click', () => {
    input.value = EXAMPLE_PAIRS;
    draw();
  });
  $('dy-stats-clear').addEventListener('click', () => {
    input.value = '';
    draw();
    input.focus();
  });
  draw();
}


/* ---------------- everyday calculators (percentage, age, loans...) ---------------- */

const EVERYDAY_TABS = [
  ['percentage', '％ Percentage'],
  ['age', '🎂 Age'],
  ['discount', '🏷️ Discount'],
  ['tip', '💵 Tip'],
  ['tipbeforetax', '🧾 Tip before tax'],
  ['bmi', '⚖️ BMI'],
  ['loan', '🏦 Loan'],
  ['rent', '🏠 Prorated rent'],
];

function isoToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function everydayField(id, label, value, opts = {}) {
  if (opts.options) {
    return `<label class="dy-ed-field"><span>${escapeHtml(label)}</span>
      <select class="form-select" data-ed-field="${id}">${opts.options.map(([v, t]) =>
        `<option value="${escapeHtml(v)}"${String(value) === String(v) ? ' selected' : ''}>${escapeHtml(t)}</option>`).join('')}</select></label>`;
  }
  return `<label class="dy-ed-field"><span>${escapeHtml(label)}</span>
    <input class="form-input" type="${opts.type || 'number'}" ${opts.step ? `step="${opts.step}"` : ''} ${opts.min != null ? `min="${opts.min}"` : ''} ${(opts.type || 'number') === 'number' ? 'inputmode="decimal"' : ''} data-ed-field="${id}" value="${escapeHtml(value)}" /></label>`;
}

function everydayFormHTML(kind) {
  if (kind === 'percentage') {
    return `
      <div class="dy-ed-grid">
        ${everydayField('mode', 'Work out', 'of', { options: [['of', 'A% of B'], ['is', 'A is what % of B'], ['change', 'Change from A to B']] })}
        ${everydayField('a', 'First number (A)', '20')}
        ${everydayField('b', 'Second number (B)', '75')}
      </div>
      <p class="editor-hint">Example: 20% of 75 → 15. Switch “Work out” for “A is what % of B” or percentage change.</p>`;
  }
  if (kind === 'age') {
    return `
      <div class="dy-ed-grid">
        ${everydayField('dob', 'Date of birth', '1990-01-01', { type: 'date' })}
        ${everydayField('asOf', 'Age at', isoToday(), { type: 'date' })}
      </div>
      <p class="editor-hint">Uses calendar years, months and days in your time zone’s date; leap-day birthdays are handled from the end of February.</p>`;
  }
  if (kind === 'discount') {
    return `
      <div class="dy-ed-grid">
        ${everydayField('price', 'Original price', '100')}
        ${everydayField('pct', 'Discount %', '20')}
      </div>
      <p class="editor-hint">Shows the sale price and how much you save.</p>`;
  }
  if (kind === 'tip') {
    return `
      <div class="dy-ed-grid">
        ${everydayField('bill', 'Bill amount', '50')}
        ${everydayField('pct', 'Tip %', '15')}
        ${everydayField('people', 'Split between', '2')}
      </div>
      <p class="editor-hint">Tip is calculated on the bill amount and split evenly between people.</p>`;
  }
  if (kind === 'tipbeforetax') {
    return `
      <div class="dy-ed-grid">
        ${everydayField('subtotal', 'Subtotal before tax', '100')}
        ${everydayField('taxPct', 'Tax %', '8')}
        ${everydayField('tipPct', 'Tip %', '15')}
        ${everydayField('people', 'Split between', '2')}
      </div>
      <p class="editor-hint">The tip is calculated only on the pre-tax subtotal, then tax is added.</p>`;
  }
  if (kind === 'bmi') {
    return `
      <div class="dy-ed-grid">
        ${everydayField('units', 'Units', 'metric', { options: [['metric', 'Metric (kg / cm)'], ['imperial', 'Imperial (lb / inches)']] })}
        ${everydayField('weight', 'Weight', '70')}
        ${everydayField('height', 'Height', '175')}
      </div>
      <p class="editor-hint" id="dy-ed-bmi-hint">Enter weight in kilograms and height in centimetres.</p>`;
  }
  if (kind === 'loan') {
    return `
      <div class="dy-ed-grid">
        ${everydayField('principal', 'Loan amount', '10000')}
        ${everydayField('rate', 'Annual interest rate %', '5')}
        ${everydayField('years', 'Term (years)', '5')}
      </div>
      <p class="editor-hint">Fixed-rate principal-and-interest payment. Fees, insurance and APR variations are not included.</p>`;
  }
  return `
    <div class="dy-ed-grid">
      ${everydayField('rent', 'Monthly rent', '1500')}
      ${everydayField('used', 'Days occupied', '10', { step: '1', min: '0' })}
      ${everydayField('period', 'Days in billing period', '30', { step: '1', min: '1' })}
    </div>
    <p class="editor-hint">For the calendar method enter the days in that month (28–31); for the 30-day method enter 30. Prorated rent = rent × occupied days ÷ period days.</p>`;
}

function renderEverydayCalc(pane) {
  pane.innerHTML = `
    <div class="dy-ed-tabs" role="tablist" aria-label="Everyday calculator">
      ${EVERYDAY_TABS.map(([id, label]) => `<button type="button" role="tab" class="dy-ed-tab${everydayKind === id ? ' active' : ''}" data-ed-kind="${id}" aria-selected="${everydayKind === id}">${label}</button>`).join('')}
    </div>
    <div id="dy-ed-form" class="dy-ed-form"></div>
    <div id="dy-ed-out" class="dy-ed-out" aria-live="polite"></div>
    <p class="editor-hint">Everyday calculators run entirely on this device. Amounts have no fixed currency symbol, so they work in any currency.</p>`;

  const formEl = $('dy-ed-form');
  const outEl = $('dy-ed-out');

  const draw = () => {
    formEl.innerHTML = everydayFormHTML(everydayKind);
    if (everydayKind === 'bmi') updateBmiUnits();
    update();
  };

  function updateBmiUnits() {
    const units = formEl.querySelector('[data-ed-field="units"]');
    const weight = formEl.querySelector('[data-ed-field="weight"]');
    const height = formEl.querySelector('[data-ed-field="height"]');
    const hint = $('dy-ed-bmi-hint');
    if (!units || !weight || !height) return;
    if (units.value === 'imperial') {
      weight.closest('.dy-ed-field').querySelector('span').textContent = 'Weight (lb)';
      height.closest('.dy-ed-field').querySelector('span').textContent = 'Height (inches)';
      if (hint) hint.textContent = 'Enter weight in pounds and height in inches (for example 5 ft 9 in = 69 in).';
    } else {
      weight.closest('.dy-ed-field').querySelector('span').textContent = 'Weight (kg)';
      height.closest('.dy-ed-field').querySelector('span').textContent = 'Height (cm)';
      if (hint) hint.textContent = 'Enter weight in kilograms and height in centimetres.';
    }
  }

  const readValues = () => {
    const vals = {};
    formEl.querySelectorAll('[data-ed-field]').forEach((el) => { vals[el.dataset.edField] = el.value; });
    return vals;
  };

  function update() {
    const values = readValues();
    const res = everydaySummary(everydayKind, values);
    if (!res.ok) {
      outEl.innerHTML = `<p class="dy-ed-error">${escapeHtml(res.error)}</p>`;
      return;
    }
    outEl.innerHTML = `
      <div class="dy-ed-primary-label">Result</div>
      <div class="dy-ed-primary">${escapeHtml(res.primary)}</div>
      <div class="dy-ed-rows">
        ${res.rows.map((r) => `<div class="dy-ed-row"><span>${escapeHtml(r.label)}</span><strong>${escapeHtml(r.value)}</strong></div>`).join('')}
      </div>
      ${res.note ? `<p class="editor-hint">${escapeHtml(res.note)}</p>` : ''}`;
  }

  pane.querySelector('.dy-ed-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ed-kind]');
    if (!b || b.dataset.edKind === everydayKind) return;
    everydayKind = b.dataset.edKind;
    pane.querySelectorAll('[data-ed-kind]').forEach((x) => {
      x.classList.toggle('active', x === b);
      x.setAttribute('aria-selected', String(x === b));
    });
    draw();
  });
  formEl.addEventListener('input', update);
  formEl.addEventListener('change', (e) => {
    if (everydayKind === 'bmi' && e.target.dataset.edField === 'units') updateBmiUnits();
    update();
  });

  draw();
}

/* ---------------- alarms UI ---------------- */

function renderAlarms(el) {
  const DAY_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  let days = [];

  el.innerHTML = `
    <div class="dy-alarm-add">
      <input type="time" id="dy-alarm-time" class="form-input dy-alarm-time" value="07:00" step="60" aria-label="Alarm time" />
      <input type="text" id="dy-alarm-label" class="form-input" maxlength="40" placeholder="Label (optional)" aria-label="Alarm label" />
    </div>
    <div id="dy-alarm-days" class="dy-alarm-days" role="group" aria-label="Repeat days">
      ${ALARM_DAY_LABELS.map((d, i) => `<button type="button" class="dy-day" data-day="${i}" aria-pressed="false" aria-label="${DAY_FULL[i]}">${d.slice(0, 2)}</button>`).join('')}
    </div>
    <div class="editor-actions">
      <button type="button" class="btn-primary btn-mini" id="dy-alarm-add-btn">Add alarm</button>
    </div>
    <div class="dy-alarm-notify-row">
      <button type="button" class="btn-secondary btn-mini" id="dy-alarm-notify">Enable notifications</button>
      <span class="dy-alarm-status" id="dy-alarm-status"></span>
    </div>
    <div id="dy-alarm-list" class="dy-alarm-list"></div>
    <p class="editor-hint">No days selected = rings once at the next occurrence. Alarms are checked every 5 seconds while FileForgeX is open. Browsers pause background web apps, so keep the app open - installing it as an app gives Android a better chance of showing the notification.</p>`;

  const listEl = $('dy-alarm-list');
  const labelInput = $('dy-alarm-label');
  const timeInput = $('dy-alarm-time');

  const relativeTo = (date) => {
    if (!date) return 'no upcoming time';
    const mins = Math.max(0, Math.round((date.getTime() - Date.now()) / 60000));
    const d = Math.floor(mins / 1440);
    const h = Math.floor((mins % 1440) / 60);
    const m = mins % 60;
    if (d > 0) return `next in ${d}d ${h}h`;
    if (h > 0) return `next in ${h}h ${m}m`;
    return `next in ${m} min`;
  };

  const renderList = () => {
    const alarms = loadAlarms().sort((a, b) => parseAlarmTime(a.time).minutes - parseAlarmTime(b.time).minutes);
    if (!alarms.length) {
      listEl.innerHTML = '<p class="editor-hint">No alarms yet. Pick a time above and press Add alarm.</p>';
      return;
    }
    listEl.innerHTML = alarms.map((a) => {
      const next = a.enabled ? nextAlarmAt(a) : null;
      const meta = a.enabled ? `${alarmDaySummary(a.days)} · ${relativeTo(next)}` : 'Off';
      return `<div class="dy-alarm${a.enabled ? '' : ' off'}">
        <div class="dy-alarm-main">
          <strong>${escapeHtml(a.time)}</strong>
          <span class="dy-alarm-meta">${escapeHtml(meta)}</span>
          ${a.label ? `<span class="dy-alarm-sub">${escapeHtml(a.label)}</span>` : ''}
        </div>
        <label class="dy-switch" title="Enable or pause this alarm">
          <input type="checkbox" data-alarm-toggle="${escapeHtml(a.id)}" ${a.enabled ? 'checked' : ''} aria-label="Enable alarm ${escapeHtml(a.time)}" />
          <span></span>
        </label>
        <button type="button" class="dy-alarm-del" data-alarm-del="${escapeHtml(a.id)}" aria-label="Delete alarm ${escapeHtml(a.time)}">✕</button>
      </div>`;
    }).join('');
  };

  $('dy-alarm-days').addEventListener('click', (e) => {
    const b = e.target.closest('[data-day]');
    if (!b) return;
    const d = Number(b.dataset.day);
    days = days.includes(d) ? days.filter((x) => x !== d) : [...days, d];
    b.setAttribute('aria-pressed', String(days.includes(d)));
  });

  const resetDays = () => {
    days = [];
    el.querySelectorAll('#dy-alarm-days [data-day]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
  };

  $('dy-alarm-add-btn').addEventListener('click', () => {
    primeAlarmAudio();
    const time = timeInput.value;
    if (!parseAlarmTime(time)) {
      toast('Pick a valid time first.');
      timeInput.focus();
      return;
    }
    const alarms = loadAlarms();
    if (alarms.length >= MAX_ALARMS) {
      toast(`Up to ${MAX_ALARMS} alarms - remove one first.`);
      return;
    }
    alarms.push({
      id: newAlarmId(),
      time,
      label: labelInput.value.trim().slice(0, 40),
      days: [...days],
      enabled: true,
      lastFired: null,
    });
    saveAlarms(alarms);
    labelInput.value = '';
    resetDays();
    renderList();
    toast(`Alarm set for ${time}.`);
  });

  listEl.addEventListener('change', (e) => {
    const cb = e.target.closest('[data-alarm-toggle]');
    if (!cb) return;
    const id = cb.dataset.alarmToggle;
    const alarms = loadAlarms();
    const a = alarms.find((x) => x.id === id);
    if (!a) return;
    a.enabled = cb.checked;
    saveAlarms(alarms);
    renderList();
  });

  listEl.addEventListener('click', (e) => {
    const del = e.target.closest('[data-alarm-del]');
    if (!del) return;
    saveAlarms(loadAlarms().filter((x) => x.id !== del.dataset.alarmDel));
    renderList();
    toast('Alarm removed.');
  });

  const notifyBtn = $('dy-alarm-notify');
  const statusEl = $('dy-alarm-status');
  const updateNotify = () => {
    if (typeof Notification === 'undefined') {
      notifyBtn.disabled = true;
      notifyBtn.textContent = 'No notifications';
      statusEl.textContent = 'This browser has no notification support - the alarm still rings in the page.';
      return;
    }
    const perm = Notification.permission;
    notifyBtn.disabled = perm === 'denied';
    notifyBtn.textContent = perm === 'granted' ? 'Notifications on' : perm === 'denied' ? 'Notifications blocked' : 'Enable notifications';
    statusEl.textContent = perm === 'granted'
      ? 'System notifications are allowed while the app is open.'
      : perm === 'denied'
        ? 'Re-allow notifications in your browser site settings.'
        : 'Optional - alarms ring inside the app without this.';
  };
  notifyBtn.addEventListener('click', async () => {
    primeAlarmAudio();
    if (typeof Notification === 'undefined') return;
    try { await Notification.requestPermission(); } catch { /* older browsers */ }
    updateNotify();
  });
  updateNotify();

  renderList();
  alarmListRefresh = renderList;
}


function renderDailyPanel() {
  stopClocks();
  alarmListRefresh = null;
  const el = $('daily-panel');
  const t = activeTool;

  if (t === 'clock') {
    renderClock(el);
    return;
  }

  if (t === 'watch') {
    el.innerHTML = `
      <div id="dy-sw" style="text-align:center;font-size:2.6rem;font-weight:700;font-variant-numeric:tabular-nums">0:00.0</div>
      <div class="editor-actions" style="justify-content:center">
        <button type="button" class="btn-primary" id="dy-sw-go">Start</button>
        <button type="button" class="btn-secondary" id="dy-sw-lap" disabled>Lap</button>
        <button type="button" class="btn-secondary" id="dy-sw-reset">Reset</button>
      </div>
      <div id="dy-sw-laps"></div>`;
    let base = 0, acc = 0, running = false;
    const laps = [];
    const show = () => { $('dy-sw').textContent = formatHMS(running ? acc + (performance.now() - base) : acc); };
    const tickSw = () => show();
    $('dy-sw-go').addEventListener('click', () => {
      if (running) {
        acc += performance.now() - base;
        running = false;
        clearInterval(watchTimer);
        watchTimer = null;
        $('dy-sw-go').textContent = 'Start';
        $('dy-sw-lap').disabled = true;
      } else {
        base = performance.now();
        running = true;
        watchTimer = setInterval(tickSw, 100);
        $('dy-sw-go').textContent = 'Pause';
        $('dy-sw-lap').disabled = false;
      }
      show();
    });
    $('dy-sw-lap').addEventListener('click', () => {
      if (!running || laps.length >= 20) return;
      laps.unshift(formatHMS(acc + (performance.now() - base)));
      $('dy-sw-laps').innerHTML = laps.map((l, i) => `<div class="audio-result"><span class="ar-name">Lap ${laps.length - i}</span><span class="ar-meta">${l}</span></div>`).join('');
    });
    $('dy-sw-reset').addEventListener('click', () => {
      acc = 0; laps.length = 0; running = false;
      clearInterval(watchTimer);
      watchTimer = null;
      $('dy-sw-go').textContent = 'Start';
      $('dy-sw-lap').disabled = true;
      $('dy-sw-laps').innerHTML = '';
      show();
    });
    show();
    return;
  }

  if (t === 'timer') {
    el.innerHTML = `
      <div class="sliders-row">
        <div><label class="control-label" for="dy-t-min">Minutes</label>
        <input type="number" id="dy-t-min" class="form-input" min="0" max="600" value="5" /></div>
        <div><label class="control-label" for="dy-t-sec">Seconds</label>
        <input type="number" id="dy-t-sec" class="form-input" min="0" max="59" value="0" /></div>
      </div>
      <div id="dy-t-left" style="text-align:center;font-size:2.6rem;font-weight:700;font-variant-numeric:tabular-nums">5:00.0</div>
      <div class="editor-actions" style="justify-content:center">
        <button type="button" class="btn-primary" id="dy-t-go">Start</button>
        <button type="button" class="btn-secondary" id="dy-t-reset">Reset</button>
      </div>
      <p class="editor-hint" id="dy-t-note"></p>`;
    let endAt = 0, total = 0, left = 0;
    const show = () => { $('dy-t-left').textContent = formatHMS(left); };
    const arm = () => {
      total = Math.max(0, (+$('dy-t-min').value || 0) * 60000 + (+$('dy-t-sec').value || 0) * 1000);
      left = total;
      show();
    };
    $('dy-t-min').addEventListener('input', arm);
    $('dy-t-sec').addEventListener('input', arm);
    $('dy-t-go').addEventListener('click', () => {
      if (timerTimer) {
        clearInterval(timerTimer);
        timerTimer = null;
        $('dy-t-go').textContent = 'Start';
        $('dy-t-note').textContent = 'Paused.';
        return;
      }
      if (left <= 0) arm();
      if (left <= 0) { $('dy-t-note').textContent = 'Set a duration first.'; return; }
      $('dy-t-note').textContent = '';
      endAt = performance.now() + left;
      $('dy-t-go').textContent = 'Pause';
      timerTimer = setInterval(() => {
        left = Math.max(0, endAt - performance.now());
        show();
        if (left <= 0) {
          clearInterval(timerTimer);
          timerTimer = null;
          $('dy-t-go').textContent = 'Start';
          $('dy-t-note').textContent = "Time's up!";
          alarm();
          toast("Time's up!");
        }
      }, 200);
    });
    $('dy-t-reset').addEventListener('click', () => {
      clearInterval(timerTimer);
      timerTimer = null;
      $('dy-t-go').textContent = 'Start';
      $('dy-t-note').textContent = '';
      arm();
    });
    arm();
    return;
  }

  if (t === 'alarm') {
    renderAlarms(el);
    return;
  }

  if (t === 'calendar') {
    const now = new Date();
    let y = now.getFullYear();
    let m = now.getMonth();
    let sel = { y, m, d: now.getDate() };
    const pad2 = (n) => String(n).padStart(2, '0');
    const isoDate = (year, month, day) => `${String(year).padStart(4, '0')}-${pad2(month + 1)}-${pad2(day)}`;
    el.innerHTML = `
      <div class="dy-cal-head">
        <button type="button" class="btn-secondary btn-mini dy-cal-arrow" id="dy-cal-py" title="Previous year" aria-label="Previous year">«</button>
        <button type="button" class="btn-secondary btn-mini dy-cal-arrow" id="dy-cal-prev" title="Previous month" aria-label="Previous month">‹</button>
        <div class="dy-cal-title">
          <select id="dy-cal-month" class="form-select dy-cal-month" aria-label="Month">
            ${MONTHS.map((name, i) => `<option value="${i}">${name}</option>`).join('')}
          </select>
          <input id="dy-cal-year" class="form-input dy-cal-year" type="number" inputmode="numeric" min="100" max="9999" step="1" aria-label="Year" />
        </div>
        <button type="button" class="btn-secondary btn-mini dy-cal-arrow" id="dy-cal-next" title="Next month" aria-label="Next month">›</button>
        <button type="button" class="btn-secondary btn-mini dy-cal-arrow" id="dy-cal-ny" title="Next year" aria-label="Next year">»</button>
      </div>
      <div class="dy-cal-jump">
        <input type="date" id="dy-cal-date" class="form-input" aria-label="Jump to date" min="0100-01-01" max="9999-12-31" />
        <button type="button" class="btn-secondary btn-mini" id="dy-cal-today">Today</button>
      </div>
      <div id="dy-cal-grid" class="tt-cal"></div>
      <p class="dy-cal-facts" id="dy-cal-facts" aria-live="polite"></p>
      <p class="editor-hint">Jump by month with ‹ ›, by year with « », or type any year. Week numbers follow ISO 8601 (weeks start Monday).</p>`;
    const gridEl = $('dy-cal-grid');
    const titleMonth = $('dy-cal-month');
    const titleYear = $('dy-cal-year');
    const dateInput = $('dy-cal-date');
    const factsEl = $('dy-cal-facts');

    const clampMonth = () => {
      while (m < 0) { m += 12; y--; }
      while (m > 11) { m -= 12; y++; }
      y = clampDateYear(y);
    };

    const showFacts = () => {
      if (!sel) {
        factsEl.textContent = 'Pick any day to see its weekday, ISO week and day of the year.';
        return;
      }
      const f = dateFacts(sel.y, sel.m, sel.d);
      const rel = f.dayDiff === 0 ? 'today'
        : f.dayDiff === 1 ? 'tomorrow'
          : f.dayDiff === -1 ? 'yesterday'
            : f.dayDiff > 0 ? `in ${f.dayDiff} days` : `${-f.dayDiff} days ago`;
      factsEl.textContent = [
        `${f.weekday}, ${f.day} ${MONTHS[f.month]} ${f.year}`,
        `ISO week ${f.isoWeek} of ${f.isoWeekYear}`,
        `day ${f.dayOfYear} of ${f.daysInYear}`,
        rel,
        f.leap ? 'leap year' : '',
      ].filter(Boolean).join(' · ');
    };

    const draw = (opts = {}) => {
      clampMonth();
      titleMonth.value = String(m);
      if (opts.force || document.activeElement !== titleYear) titleYear.value = String(y);
      if (!opts.keepDate) {
        const dayForInput = sel && sel.y === y && sel.m === m ? sel.d : 1;
        dateInput.value = isoDate(y, m, dayForInput);
      }
      const g = monthGrid(y, m);
      const today = new Date();
      const todayDay = today.getFullYear() === y && today.getMonth() === m ? today.getDate() : -1;
      const selDay = sel && sel.y === y && sel.m === m ? sel.d : -1;
      gridEl.innerHTML =
        ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d) => `<span class="tt-cal-h">${d}</span>`).join('') +
        g.weeks.flat().map((d) => d == null
          ? '<span></span>'
          : `<button type="button" class="tt-cal-d${d === todayDay ? ' today' : ''}${d === selDay ? ' sel' : ''}" data-day="${d}"${d === todayDay ? ' aria-current="date"' : ''} aria-label="${MONTHS[m]} ${d}, ${y}">${d}</button>`).join('');
      showFacts();
    };

    const goMonth = (step) => {
      m += step;
      draw();
    };
    const goYear = (step) => {
      y = clampDateYear(y + step);
      draw({ force: true });
    };
    const pickDate = (year, month, day) => {
      y = clampDateYear(year);
      m = Math.min(11, Math.max(0, month));
      sel = { y, m, d: day };
      dateInput.value = isoDate(y, m, day);
      draw({ force: true, keepDate: true });
    };

    gridEl.addEventListener('click', (e) => {
      const b = e.target.closest('[data-day]');
      if (!b) return;
      const d = Number(b.dataset.day);
      sel = { y, m, d };
      dateInput.value = isoDate(y, m, d);
      draw({ keepDate: true });
    });
    titleMonth.addEventListener('change', () => {
      m = Number(titleMonth.value) || 0;
      draw();
    });
    const commitYear = () => {
      y = clampDateYear(titleYear.value);
      draw({ force: true });
    };
    titleYear.addEventListener('change', commitYear);
    titleYear.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitYear();
        titleYear.blur();
      }
    });
    $('dy-cal-prev').addEventListener('click', () => goMonth(-1));
    $('dy-cal-next').addEventListener('click', () => goMonth(1));
    $('dy-cal-py').addEventListener('click', () => goYear(-1));
    $('dy-cal-ny').addEventListener('click', () => goYear(1));
    dateInput.addEventListener('change', () => {
      const parts = dateInput.value.split('-').map(Number);
      if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return;
      pickDate(parts[0], parts[1] - 1, parts[2]);
    });
    $('dy-cal-today').addEventListener('click', () => {
      const n = new Date();
      pickDate(n.getFullYear(), n.getMonth(), n.getDate());
    });

    draw({ force: true });
    return;
  }

  if (t === 'weather') {
    el.innerHTML = `
      <label class="control-label" for="dy-w-city">City</label>
      <input type="text" id="dy-w-city" class="form-input" value="London" maxlength="60" />
      <div class="editor-actions">
        <button type="button" class="btn-primary btn-mini" id="dy-w-go">Get weather</button>
      </div>
      <div id="dy-w-out"></div>
      <p class="field-hint">Free Open-Meteo data, no account. Needs network, like everything that leaves this page.</p>`;
    const go = async () => {
      const box = $('dy-w-out');
      box.innerHTML = '<p class="editor-hint">Asking the sky…</p>';
      try {
        const place = await lookupCity($('dy-w-city').value);
        const w = await getWeather(place.lat, place.lon);
        box.innerHTML = `
          <div class="audio-result"><span class="ar-name">${place.name}</span>
          <span class="ar-meta">${Math.round(w.temp)}°C · ${w.condition}</span></div>
          <p class="editor-hint">Wind ${Math.round(w.wind)} km/h · humidity ${w.humidity ?? '?'}% · observed ${String(w.time || '').replace('T', ' ')}</p>`;
      } catch (err) {
        box.innerHTML = `<p class="editor-hint">Weather unavailable: ${err && err.message ? err.message : err}</p>`;
      }
    };
    $('dy-w-go').addEventListener('click', go);
    return;
  }

  if (t === 'calc') {
    renderCalc(el);
    return;
  }

  if (t === 'word') {
    renderWordGame(el);
    return;
  }

  if (t === 'currency') {
    const opts = CURRENCIES.map((c) => `<option>${c}</option>`).join('');
    el.innerHTML = `
      <label class="control-label" for="dy-fx-amt">Amount</label>
      <input type="number" id="dy-fx-amt" class="form-input" value="100" min="0" step="any" />
      <div class="sliders-row">
        <div><label class="control-label" for="dy-fx-from">From</label><select id="dy-fx-from" class="form-select">${opts}</select></div>
        <div><label class="control-label" for="dy-fx-to">To</label><select id="dy-fx-to" class="form-select">${opts}</select></div>
      </div>
      <div class="editor-actions">
        <button type="button" class="btn-secondary btn-mini" id="dy-fx-swap">⇄ Swap</button>
        <button type="button" class="btn-secondary btn-mini" id="dy-fx-retry" hidden>↻ Retry</button>
      </div>
      <div id="dy-fx-out" class="tt-out" hidden></div>
      <p class="editor-hint" id="dy-fx-note">Free ECB rates (Frankfurter), no account or key. Needs network.</p>`;
    $('dy-fx-from').value = 'USD';
    $('dy-fx-to').value = 'INR';
    let table = null;
    let seq = 0;
    let pending = 0; // loads in flight - stops convert() from re-triggering itself
    const retryBtn = $('dy-fx-retry');
    const fail = (msg) => {
      const box = $('dy-fx-out');
      box.hidden = false;
      box.classList.add('tt-err');
      box.textContent = msg;
      retryBtn.hidden = false;
    };
    const convert = () => {
      const box = $('dy-fx-out');
      const from = $('dy-fx-from').value;
      const to = $('dy-fx-to').value;
      const r = convertMoney($('dy-fx-amt').value, from, to, table);
      if (!r.ok) {
        // The cached ECB table has no AED/SAR: fetch a wider table instead of
        // leaving the user with "No AED rate".
        if (table && from !== to && !table.rates[to] && !pending) { load(); return; }
        fail(r.error);
        return;
      }
      retryBtn.hidden = true;
      box.hidden = false;
      box.classList.remove('tt-err');
      box.textContent = `${$('dy-fx-amt').value} ${from} = ${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(r.out)} ${to}`;
    };
    const load = async () => {
      const my = ++seq;
      pending++;
      $('dy-fx-note').textContent = 'Fetching rates…';
      retryBtn.hidden = true;
      try {
        // The old table stays in place while this runs, so typing an amount
        // mid-fetch keeps converting instead of flashing "Rates not loaded".
        const fresh = await getRatesCached($('dy-fx-from').value, $('dy-fx-to').value);
        if (my !== seq) return; // a newer request won
        table = fresh;
        $('dy-fx-note').textContent = `Rates as of ${table.date || 'today'} (${rateSourceLabel(table)}, cached 12h).`;
        convert();
      } catch (err) {
        if (my !== seq) return;
        table = null;
        $('dy-fx-note').textContent = 'Rates are fetched live - nothing is stored on a server.';
        fail('Rates unavailable: ' + (err && err.message ? err.message : err));
      } finally {
        pending = Math.max(0, pending - 1);
      }
    };
    $('dy-fx-from').addEventListener('change', load);
    $('dy-fx-to').addEventListener('change', () => {
      const to = $('dy-fx-to').value;
      if (!table || $('dy-fx-from').value === to || table.rates[to]) convert();
      else load();
    });
    $('dy-fx-amt').addEventListener('input', convert);
    retryBtn.addEventListener('click', load);
    $('dy-fx-swap').addEventListener('click', () => {
      const a = $('dy-fx-from').value;
      $('dy-fx-from').value = $('dy-fx-to').value;
      $('dy-fx-to').value = a;
      load();
    });
    load();
  }
}

/* ---------------- offline 5-letter word game ---------------- */

const WORD_SAVE_KEY = 'ffx-word-game-v1';
let wordDict = null;
let wordAnswers = null;

function emptyWordSave() {
  return { daily: null, practice: null, stats: emptyStats() };
}

function cleanWordRecord(r, daily) {
  if (!r || typeof r !== 'object') return null;
  const guesses = Array.isArray(r.guesses)
    ? r.guesses.map(normalizeGuess).filter((g) => g.length === WORD_LENGTH).slice(0, MAX_GUESSES)
    : [];
  if (daily) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r.dayKey || ''))) return null;
    return { dayKey: r.dayKey, guesses, hintUsed: !!r.hintUsed, finished: !!r.finished };
  }
  if (!/^[a-z]{5}$/.test(String(r.answer || ''))) return null;
  return { answer: r.answer, guesses, hintUsed: !!r.hintUsed, finished: !!r.finished };
}

function loadWordSave() {
  try {
    const raw = JSON.parse(localStorage.getItem(WORD_SAVE_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return emptyWordSave();
    return {
      daily: cleanWordRecord(raw.daily, true),
      practice: cleanWordRecord(raw.practice, false),
      stats: sanitizeStats(raw.stats),
    };
  } catch {
    return emptyWordSave();
  }
}

function saveWordSave(save) {
  try { localStorage.setItem(WORD_SAVE_KEY, JSON.stringify(save)); } catch { /* private mode / quota */ }
}

async function copyWordText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall through to legacy path */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

async function renderWordGame(pane) {
  pane.innerHTML = '<p class="editor-hint">Loading the offline word list…</p>';
  let data;
  try {
    data = await import('./wordData.js');
  } catch (err) {
    pane.innerHTML = `<p class="dy-ed-error">Could not load the word list: ${escapeHtml(err && err.message ? err.message : 'unknown error')}</p>`;
    return;
  }
  if (activeTool !== 'word') return;
  if (!wordDict) wordDict = buildWordSet(data.WORD_GAME_WORDS);
  if (!wordAnswers) wordAnswers = data.ANSWER_WORDS.split(/\s+/).filter((w) => /^[a-z]{5}$/.test(w));
  const dict = wordDict;
  const answers = wordAnswers;
  const saved = loadWordSave();
  let mode = 'daily';
  let current = '';
  let shakeTimer = null;

  const dailyAnswer = (rec) => pickPuzzleAnswer({ mode: 'daily', dayKey: rec.dayKey, answers });
  const answerOf = (rec) => (mode === 'daily' ? dailyAnswer(rec) : rec.answer);

  pane.innerHTML = `
    <div class="wg-wrap">
      <div class="wg-head">
        <div>
          <h3 class="wg-title">Word Game</h3>
          <p class="editor-hint">Guess the 5-letter word in 6 tries. Green = right letter, right spot; yellow = right letter, wrong spot. Runs fully offline in this browser.</p>
        </div>
        <div class="dy-seg wg-mode-seg" role="tablist" aria-label="Word game mode">
          <button type="button" role="tab" class="dy-seg-btn" data-wg-mode="daily" aria-selected="true">📅 Daily</button>
          <button type="button" role="tab" class="dy-seg-btn" data-wg-mode="practice" aria-selected="false">∞ Unlimited</button>
        </div>
      </div>
      <div class="wg-layout">
        <div class="wg-main">
          <div id="wg-board" class="wg-board" role="group" aria-label="Word guess board"></div>
          <div id="wg-msg" class="wg-msg" aria-live="polite"></div>
          <div id="wg-hint-row" class="wg-hint-row hidden"></div>
          <div id="wg-result" class="wg-result hidden"></div>
          <div id="wg-keys" class="wg-keys" aria-label="On-screen keyboard"></div>
          <div class="wg-actions">
            <button type="button" class="btn-secondary btn-mini" id="wg-hint">💡 Hint (1 per game)</button>
          </div>
        </div>
        <aside class="wg-side">
          <div id="wg-stats" class="wg-stats"></div>
        </aside>
      </div>
    </div>`;

  const boardEl = $('wg-board');
  const msgEl = $('wg-msg');
  const hintRow = $('wg-hint-row');
  const resultEl = $('wg-result');
  const keysEl = $('wg-keys');
  const hintBtn = $('wg-hint');
  const statsEl = $('wg-stats');

  function getRecord() {
    if (mode === 'daily') {
      const today = dayKeyOf(new Date());
      if (!saved.daily || saved.daily.dayKey !== today) {
        saved.daily = { dayKey: today, guesses: [], hintUsed: false, finished: false };
        current = '';
        saveWordSave(saved);
      }
      const status = gameStatus(saved.daily.guesses, dailyAnswer(saved.daily), MAX_GUESSES);
      if (status !== 'playing' && !saved.daily.finished) {
        // Recovered already-finished game from storage: never count it twice.
        saved.daily.finished = true;
        saveWordSave(saved);
      }
      return saved.daily;
    }
    if (!saved.practice || !answers.includes(saved.practice.answer)) {
      const previous = saved.practice && saved.practice.answer;
      saved.practice = {
        answer: pickPuzzleAnswer({ mode: 'unlimited', answers, previous, rng: Math.random }) || 'crane',
        guesses: [], hintUsed: false, finished: false,
      };
      current = '';
      saveWordSave(saved);
    }
    return saved.practice;
  }

  function say(msg) {
    msgEl.textContent = msg || '';
  }

  function shake() {
    boardEl.classList.remove('wg-shake');
    void boardEl.offsetWidth;
    boardEl.classList.add('wg-shake');
    clearTimeout(shakeTimer);
    shakeTimer = setTimeout(() => boardEl.classList.remove('wg-shake'), 400);
  }

  function renderBoard() {
    const rec = getRecord();
    const answer = answerOf(rec);
    const status = gameStatus(rec.guesses, answer, MAX_GUESSES);
    const rows = [];
    for (let r = 0; r < MAX_GUESSES; r++) {
      const tiles = [];
      let word = '';
      let score = null;
      if (r < rec.guesses.length) {
        word = rec.guesses[r];
        score = scoreGuess(word, answer);
      } else if (r === rec.guesses.length && status === 'playing') {
        word = current;
      }
      for (let c = 0; c < WORD_LENGTH; c++) {
        const ch = word[c] || '';
        let cls = 'wg-tile';
        if (score) cls += ` ${score[c]}`;
        else if (ch) cls += ' filled';
        else if (r === rec.guesses.length && status === 'playing') cls += ' current';
        tiles.push(`<span class="${cls}" aria-hidden="true">${ch ? escapeHtml(ch.toUpperCase()) : ''}</span>`);
      }
      const label = r < rec.guesses.length ? `Guess ${r + 1}: ${word.toUpperCase()}` : `Row ${r + 1}`;
      rows.push(`<div class="wg-row" role="group" aria-label="${escapeHtml(label)}">${tiles.join('')}</div>`);
    }
    boardEl.innerHTML = rows.join('');
  }

  function renderKeys() {
    const rec = getRecord();
    const answer = answerOf(rec);
    const status = gameStatus(rec.guesses, answer, MAX_GUESSES);
    const over = status !== 'playing';
    const states = letterStatesFromGuesses(rec.guesses, answer);
    const rowHtml = (row, specialStart, specialEnd) => {
      const keys = row.split('').map((ch) => {
        const st = states[ch] ? ` ${states[ch]}` : '';
        return `<button type="button" class="wg-key${st}" data-wg-key="${ch}"${over ? ' disabled' : ''} aria-label="Letter ${ch.toUpperCase()}">${ch.toUpperCase()}</button>`;
      });
      if (specialStart) keys.unshift(`<button type="button" class="wg-key wg-key-special" data-wg-key="enter"${over ? ' disabled' : ''}>Enter</button>`);
      if (specialEnd) keys.push(`<button type="button" class="wg-key wg-key-special" data-wg-key="back"${over ? ' disabled' : ''} aria-label="Backspace">⌫</button>`);
      return `<div class="wg-key-row">${keys.join('')}</div>`;
    };
    keysEl.innerHTML = rowHtml(KEY_ROWS[0]) + rowHtml(KEY_ROWS[1], true, false) + rowHtml(KEY_ROWS[2], false, true);
  }

  function renderHint() {
    const rec = getRecord();
    const answer = answerOf(rec);
    const status = gameStatus(rec.guesses, answer, MAX_GUESSES);
    if (rec.hintUsed && status === 'playing') {
      const pos = hintPosition(answer, rec.guesses);
      hintRow.textContent = pos == null ? '💡 Hint: all positions are already revealed by green letters.' : `💡 Hint: ${hintMask(answer, pos)}`;
      hintRow.classList.remove('hidden');
    } else {
      hintRow.classList.add('hidden');
      hintRow.textContent = '';
    }
    hintBtn.disabled = rec.hintUsed || status !== 'playing';
    hintBtn.textContent = rec.hintUsed ? '💡 Hint used' : '💡 Hint (1 per game)';
  }

  function renderResult() {
    const rec = getRecord();
    const answer = answerOf(rec);
    const status = gameStatus(rec.guesses, answer, MAX_GUESSES);
    if (status === 'playing') {
      resultEl.classList.add('hidden');
      resultEl.innerHTML = '';
      return;
    }
    const won = status === 'won';
    const dayKey = mode === 'daily' ? rec.dayKey : '';
    const share = buildShareText({ dayKey, guesses: rec.guesses, answer, maxGuesses: MAX_GUESSES, hint: rec.hintUsed });
    const title = won
      ? (mode === 'daily' ? `🎉 Solved the daily in ${rec.guesses.length}/${MAX_GUESSES}!` : `🎉 Solved in ${rec.guesses.length}/${MAX_GUESSES}!`)
      : `The word was ${answer.toUpperCase()}.`;
    const sub = won
      ? (mode === 'daily' ? 'A new daily word arrives at midnight UTC. Come back tomorrow, or keep practising below.' : 'Nice work. Start a fresh unlimited word whenever you like.')
      : (mode === 'daily' ? 'A new daily word arrives at midnight UTC. Unlimited practice never runs out.' : 'Keep going - unlimited words have no limit.');
    const actions = mode === 'daily'
      ? `<button type="button" class="btn-secondary btn-mini" data-wg-action="copy">📋 Copy result</button>
         <button type="button" class="btn-primary btn-mini" data-wg-action="practice">∞ Play unlimited</button>`
      : `<button type="button" class="btn-secondary btn-mini" data-wg-action="copy">📋 Copy result</button>
         <button type="button" class="btn-primary btn-mini" data-wg-action="new">New word</button>`;
    resultEl.innerHTML = `
      <div class="wg-result-title">${escapeHtml(title)}</div>
      <p class="editor-hint">${escapeHtml(sub)}</p>
      <textarea id="wg-share-text" class="wg-share-text" readonly rows="${rec.guesses.length + 1}" aria-label="Spoiler-free result to share">${escapeHtml(share)}</textarea>
      <div class="editor-actions">${actions}</div>`;
    resultEl.classList.remove('hidden');
  }

  function renderStats() {
    const s = sanitizeStats(saved.stats);
    const pct = s.played ? Math.round((s.wins / s.played) * 100) : 0;
    const max = Math.max(1, ...Object.values(s.distribution));
    const bars = [1, 2, 3, 4, 5, 6].map((n) => {
      const count = s.distribution[n] || 0;
      const width = Math.round((count / max) * 100);
      return `<div class="wg-bar-row"><span class="wg-bar-n">${n}</span><div class="wg-bar-track"><div class="wg-bar-fill" style="width:${width}%"></div></div><span class="wg-bar-count">${count}</span></div>`;
    }).join('');
    statsEl.innerHTML = `
      <div class="wg-stats-title">Statistics</div>
      <div class="wg-stats-grid">
        <div><strong>${s.played}</strong><span>Played</span></div>
        <div><strong>${pct}%</strong><span>Win rate</span></div>
        <div><strong>${s.currentStreak}</strong><span>Current streak</span></div>
        <div><strong>${s.maxStreak}</strong><span>Max streak</span></div>
      </div>
      <div class="wg-dist-title">Guess distribution</div>
      <div class="wg-dist">${bars}</div>
      <p class="editor-hint">Saved only in this browser. Daily and unlimited finished games both count; a win extends the streak, a loss resets it.</p>`;
  }

  function renderModeButtons() {
    pane.querySelectorAll('[data-wg-mode]').forEach((b) => {
      const on = b.dataset.wgMode === mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
  }

  function refreshAll() {
    renderModeButtons();
    renderBoard();
    renderKeys();
    renderHint();
    renderResult();
    renderStats();
  }

  function pressKey(key) {
    const rec = getRecord();
    const answer = answerOf(rec);
    const status = gameStatus(rec.guesses, answer, MAX_GUESSES);
    if (status !== 'playing') return;

    if (key === 'enter') {
      if (current.length < WORD_LENGTH) { say('Not enough letters.'); shake(); return; }
      if (!dict.has(current)) { say('Not in the word list. Try another 5-letter word.'); shake(); return; }
      rec.guesses.push(current);
      const won = scoreGuess(current, answer).every((s) => s === 'correct');
      const guessCount = rec.guesses.length;
      current = '';
      if (won || guessCount >= MAX_GUESSES) {
        rec.finished = true;
        saved.stats = updateStats(saved.stats, { won, guessCount });
        say(won ? `Solved in ${guessCount}/${MAX_GUESSES}!` : `Out of guesses - the word was ${answer.toUpperCase()}.`);
      } else {
        const left = MAX_GUESSES - guessCount;
        say(`${left} guess${left === 1 ? '' : 'es'} left.`);
      }
      saveWordSave(saved);
      refreshAll();
      return;
    }
    if (key === 'back') {
      if (!current.length) return;
      current = current.slice(0, -1);
      say('');
      renderBoard();
      return;
    }
    if (/^[a-z]$/.test(key) && current.length < WORD_LENGTH) {
      current += key;
      say('');
      renderBoard();
    }
  }

  function startPractice() {
    mode = 'practice';
    const previous = saved.practice && saved.practice.answer;
    saved.practice = {
      answer: pickPuzzleAnswer({ mode: 'unlimited', answers, previous, rng: Math.random }) || 'crane',
      guesses: [], hintUsed: false, finished: false,
    };
    current = '';
    say('');
    saveWordSave(saved);
    refreshAll();
  }

  pane.querySelectorAll('[data-wg-mode]').forEach((b) => {
    b.addEventListener('click', () => {
      if (b.dataset.wgMode === mode) return;
      mode = b.dataset.wgMode === 'practice' ? 'practice' : 'daily';
      current = '';
      say('');
      refreshAll();
    });
  });

  keysEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-wg-key]');
    if (!b || b.disabled) return;
    b.blur();
    pressKey(b.dataset.wgKey);
  });

  hintBtn.addEventListener('click', () => {
    const rec = getRecord();
    const answer = answerOf(rec);
    if (rec.hintUsed || gameStatus(rec.guesses, answer, MAX_GUESSES) !== 'playing') return;
    const pos = hintPosition(answer, rec.guesses);
    if (pos == null) { say('All positions are already revealed by green letters.'); return; }
    rec.hintUsed = true;
    saveWordSave(saved);
    renderHint();
    say('Hint used: one answer letter is revealed above the keyboard.');
  });

  resultEl.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-wg-action]');
    if (!b) return;
    const act = b.dataset.wgAction;
    if (act === 'new') {
      startPractice();
      return;
    }
    if (act === 'practice') {
      mode = 'practice';
      current = '';
      say('');
      refreshAll();
      return;
    }
    if (act === 'copy') {
      const ta = $('wg-share-text');
      const text = ta ? ta.value : '';
      if (!text) return;
      const ok = await copyWordText(text);
      if (ok) {
        b.textContent = '✅ Copied';
        say('Spoiler-free result copied to the clipboard.');
      } else {
        if (ta) { ta.focus(); ta.select(); }
        say('Automatic copy was blocked - the result text is selected so you can copy it.');
      }
    }
  });

  const onKeyDown = (e) => {
    if (activeTool !== 'word' || e.ctrlKey || e.metaKey || e.altKey) return;
    const tab = $('tab-content-daily');
    if (!tab || tab.classList.contains('hidden')) return;
    const tgt = e.target;
    const tag = tgt && tgt.tagName ? tgt.tagName.toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (tgt && tgt.isContentEditable)) return;
    if (e.key === 'Enter') {
      if (tgt && tgt.closest && tgt.closest('button, a, #wg-result')) return; // let controls work normally
      e.preventDefault();
      pressKey('enter');
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      pressKey('back');
    } else if (/^[a-zA-Z]$/.test(e.key)) {
      e.preventDefault();
      pressKey(e.key.toLowerCase());
    }
  };
  document.addEventListener('keydown', onKeyDown);
  wordCleanup = () => {
    document.removeEventListener('keydown', onKeyDown);
    clearTimeout(shakeTimer);
  };

  refreshAll();
}
