/**
 * Daily tab - clock, stopwatch, countdown timer, calendar, weather.
 * Pure logic in daily.js (Node-tested); this file is UI only.
 * All timers are torn down whenever the panel re-renders or the tab hides,
 * so nothing ticks (or beeps) in the background after you leave.
 */
import {
  formatHMS, monthGrid, MONTHS,
  zoneClock, localZone, zoneMeta, zoneOffset, validTimeZone,
  searchZones, nearestZone, listZones, mapPoint, lonLatFromMap, nightPath,
  clampMapView, zoomMapView, panMapView,
  lookupCity, getWeather, createCalc,
  CURRENCIES, getRatesCached, convertMoney, rateSourceLabel,
} from './daily.js';
import { WORLD_MAP } from './worldMap.js';
import { revealPanel } from '../utils/scrollPanel.js';

const $ = (id) => document.getElementById(id);

export const DAILY_TOOLS = [
  { id: 'clock', label: '🕐 Clock', short: '🕐 Clock' },
  { id: 'watch', label: '⏱ Stopwatch', short: '⏱ Watch' },
  { id: 'timer', label: '⏲ Timer', short: '⏲ Timer' },
  { id: 'calendar', label: '📅 Calendar', short: '📅 Cal' },
  { id: 'weather', label: '⛅ Weather', short: '⛅ Sky' },
  { id: 'calc', label: '🧮 Calculator', short: '🧮 Calc' },
  { id: 'currency', label: '💱 Currency', short: '💱 FX' },
];

let activeTool = 'clock';
let clockTimer = null;
let watchTimer = null;
let timerTimer = null;
let calcKeys = null;
let clockCleanup = null;

function stopClocks() {
  for (const t of [clockTimer, watchTimer, timerTimer]) {
    if (t) clearInterval(t);
  }
  clockTimer = watchTimer = timerTimer = null;
  if (clockCleanup) {
    clockCleanup();
    clockCleanup = null;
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

function alarm() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ac = new AC();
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
    setTimeout(() => ac.close(), 1500);
  } catch { /* silent alarm is better than a crash */ }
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

function renderDailyPanel() {
  stopClocks();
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

  if (t === 'calendar') {
    const now = new Date();
    let y = now.getFullYear(), m = now.getMonth();
    el.innerHTML = `
      <div class="audio-head-row">
        <button type="button" class="btn-secondary btn-mini" id="dy-cal-prev">←</button>
        <h3 class="controls-title" id="dy-cal-title"></h3>
        <button type="button" class="btn-secondary btn-mini" id="dy-cal-next">→</button>
      </div>
      <div id="dy-cal-grid" class="tt-cal"></div>
      <div class="editor-actions" style="justify-content:center">
        <button type="button" class="btn-secondary btn-mini" id="dy-cal-today">Today</button>
      </div>`;
    const draw = () => {
      const g = monthGrid(y, m);
      $('dy-cal-title').textContent = `${MONTHS[m]} ${y}`;
      const today = new Date();
      const isThis = today.getFullYear() === y && today.getMonth() === m ? today.getDate() : -1;
      $('dy-cal-grid').innerHTML =
        ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d) => `<span class="tt-cal-h">${d}</span>`).join('') +
        g.weeks.flat().map((d) => d == null
          ? '<span></span>'
          : `<span class="tt-cal-d${d === isThis ? ' today' : ''}">${d}</span>`).join('');
    };
    $('dy-cal-prev').addEventListener('click', () => { m--; if (m < 0) { m = 11; y--; } draw(); });
    $('dy-cal-next').addEventListener('click', () => { m++; if (m > 11) { m = 0; y++; } draw(); });
    $('dy-cal-today').addEventListener('click', () => { const n = new Date(); y = n.getFullYear(); m = n.getMonth(); draw(); });
    draw();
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
    const calc = createCalc();
    const KEYS = [
      ['C', 'clear', 'btn-secondary'], ['⌫', 'back', 'btn-secondary'], ['%', 'percent', 'btn-secondary'], ['÷', '/', 'btn-secondary'],
      ['7', '7', 'btn-secondary'], ['8', '8', 'btn-secondary'], ['9', '9', 'btn-secondary'], ['×', '*', 'btn-secondary'],
      ['4', '4', 'btn-secondary'], ['5', '5', 'btn-secondary'], ['6', '6', 'btn-secondary'], ['−', '-', 'btn-secondary'],
      ['1', '1', 'btn-secondary'], ['2', '2', 'btn-secondary'], ['3', '3', 'btn-secondary'], ['+', '+', 'btn-secondary'],
      ['±', 'negate', 'btn-secondary'], ['0', '0', 'btn-secondary'], ['.', 'dot', 'btn-secondary'], ['=', 'equals', 'btn-primary'],
    ];
    el.innerHTML = `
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
    el.querySelectorAll('[data-cc]').forEach((b) => b.addEventListener('click', () => press(b.dataset.cc)));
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
    // renderDailyPanel re-renders on every visit; drop the stale listener first.
    if (calcKeys) document.removeEventListener('keydown', calcKeys);
    calcKeys = onKey;
    show();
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
