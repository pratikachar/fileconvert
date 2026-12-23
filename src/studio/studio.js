/**
 * Image Studio - batch image workflows inside the Convert tab:
 * exact-KB compression, resize presets, 2x2 -> 4x6 print sheets, an
 * interactive passport-photo cropper, and a standards-valid "meet minimum KB"
 * JPEG padder. Everything is local Canvas work; results are ZIP-able.
 */
import JSZip from 'jszip';
import {
  formatBytes, computeDrawRect, sheetLayout, computePassportDraw,
  jpegWithDpiAndPad, makeOutputName, mimeForExt, clampTargetKb,
  PASSPORT_PX, SHEET_W, SHEET_H,
} from './imageStudio.js';
import { loadImageForCanvas, isSupportedImageFile } from '../utils/imageDecode.js';
import { prepareTaskNotify, notifyTaskDone, taskStartedAt } from '../utils/notify.js';

const $ = (id) => document.getElementById(id);
const STUDIO_MAX_DIM = 4096;
const MAX_FILES = 40;
const RESIZE_PRESETS = {
  shopify: { w: 2048, h: 2048, fit: 'contain', bg: '#ffffff', ext: 'webp', quality: 0.82 },
  square3000: { w: 3000, h: 3000, fit: 'contain', bg: '#ffffff', ext: 'jpg', quality: 0.92 },
  custom: { w: 1280, h: 1280, fit: 'contain', bg: '#ffffff', ext: 'jpg', quality: 0.9 },
};
const MODES = [
  ['target', '🎯 Target KB', 'Compress to a target size', 'Finds the best quality that fits under your KB limit, then shrinks dimensions in steps only if needed.'],
  ['resize', '📐 Resize / Preset', 'Resize batch images', 'Square social/marketplace presets or custom dimensions, with contain / cover / stretch fit.'],
  ['sheet', '🖨️ Photo Sheet', '2×2 photos on a 4×6 sheet', 'Crops each image to a 600×600 (2×2 inch at 300 DPI) tile and tiles copies on a 1800×1200 print sheet with cut guides.'],
  ['passport', '🪪 Passport Photo', 'Crop one 2×2 portrait', 'Zoom and pan one photo, then download a 600×600 JPG or a 4×6 sheet with six copies. Not an official compliance check.'],
  ['minkb', '🔼 Meet Minimum KB', 'Reach a minimum upload size', 'Adds valid JPEG comment segments after encoding. It meets minimum-size upload rules only - it adds no image quality.'],
];

let shellReady = false;
let state = {
  mode: 'target',
  queue: [],
  busy: false,
  passport: null, // { file, canvas, width, height, name }
  passportZoom: 1,
  passportPanX: 0,
  passportPanY: 0,
  passportGuides: true,
  seq: 0,
};

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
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

function canvasToBlob(canvas, mime, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) { reject(new Error('The browser could not encode this image.')); return; }
      if (mime === 'image/webp' && blob.type !== 'image/webp') {
        reject(new Error('WebP encoding is not supported in this browser. Choose JPG or PNG.'));
        return;
      }
      resolve(blob);
    }, mime, quality);
  });
}

async function withJpegDpi(blob, extra = {}) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const out = jpegWithDpiAndPad(bytes, { dpi: 300, minBytes: 0, ...extra });
  return new Blob([out], { type: 'image/jpeg' });
}

function triggerDownload(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function fillBackground(ctx, w, h, color) {
  if (!color) return;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, w, h);
}

function renderPresetCanvas(source, { width, height, fit = 'contain', bg = '#ffffff', focusY = 0.5, opaque = true }) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is not available.');
  if (opaque) fillBackground(ctx, width, height, bg);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const r = computeDrawRect(source.width, source.height, width, height, fit, focusY);
  ctx.drawImage(source, r.sx, r.sy, r.sw, r.sh, r.dx, r.dy, r.dw, r.dh);
  return canvas;
}

/** Binary-search quality, then step down dimensions if needed. */
async function compressToTarget(source, { targetBytes, mime, allowDownscale }) {
  const sw = source.width;
  const sh = source.height;
  const isJpeg = mime === 'image/jpeg';
  let scale = 1;
  let last = null;
  for (let pass = 0; pass < 7; pass++) {
    const w = Math.max(1, Math.round(sw * scale));
    const h = Math.max(1, Math.round(sh * scale));
    let canvas = null;
    if (scale !== 1 || isJpeg) {
      canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (isJpeg) fillBackground(ctx, w, h, '#ffffff');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, 0, 0, w, h);
    } else {
      canvas = source;
    }
    const encode = (q) => canvasToBlob(canvas, mime, q);
    const top = await encode(0.95);
    if (top.size <= targetBytes) {
      return { blob: top, width: w, height: h, quality: 0.95, withinTarget: true };
    }
    last = await encode(0.2);
    let low = 0.2, high = 0.95, best = null;
    for (let i = 0; i < 8; i++) {
      const q = (low + high) / 2;
      const blob = await encode(q);
      if (blob.size <= targetBytes) {
        best = { blob, quality: q };
        last = blob;
        low = q;
      } else {
        high = q;
      }
    }
    if (best) return { blob: best.blob, width: w, height: h, quality: best.quality, withinTarget: true };
    if (!allowDownscale || Math.min(w, h) <= 200) break;
    scale *= 0.82;
  }
  return { blob: last, width: Math.round(sw * scale), height: Math.round(sh * scale), quality: 0.2, withinTarget: false };
}

/** Draw 600x600 passport tile into a destination context at (dx, dy). */
function drawPassportTile(ctx, source, dx, dy) {
  const g = computePassportDraw(source.width, source.height, PASSPORT_PX, state.passportZoom, state.passportPanX, state.passportPanY);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(dx, dy, PASSPORT_PX, PASSPORT_PX);
  ctx.save();
  ctx.beginPath();
  ctx.rect(dx, dy, PASSPORT_PX, PASSPORT_PX);
  ctx.clip();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, g.dx + dx, g.dy + dy, g.drawW, g.drawH);
  ctx.restore();
}

function passportCanvasFromSource(source) {
  const canvas = document.createElement('canvas');
  canvas.width = PASSPORT_PX;
  canvas.height = PASSPORT_PX;
  drawPassportTile(canvas.getContext('2d'), source, 0, 0);
  return canvas;
}

function sheetCanvasFromTile(tileCanvas, copies) {
  const layout = sheetLayout(copies);
  const sheet = document.createElement('canvas');
  sheet.width = SHEET_W;
  sheet.height = SHEET_H;
  const ctx = sheet.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, SHEET_W, SHEET_H);
  for (const c of layout.cells) ctx.drawImage(tileCanvas, c.x, c.y, c.size, c.size);
  // Faint dashed cut guides just inside each tile's border.
  ctx.save();
  ctx.strokeStyle = 'rgba(100, 116, 139, 0.55)';
  ctx.lineWidth = 2;
  ctx.setLineDash([12, 10]);
  for (const c of layout.cells) {
    ctx.strokeRect(c.x + 4, c.y + 4, c.size - 8, c.size - 8);
  }
  ctx.restore();
  return sheet;
}

/* ---------------- shell ---------------- */

export function setupStudio() {
  const bar = document.querySelector('.conv-mode-bar');
  if (bar) {
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('[data-conv-mode]');
      if (!b) return;
      setConvMode(b.dataset.convMode);
    });
  }
  // Change handler is attached in renderShell once the studio markup exists.
}

function setConvMode(mode) {
  if (mode === 'studio' && !shellReady) {
    renderShell();
    shellReady = true;
  }
  document.querySelectorAll('.conv-mode-btn').forEach((b) => {
    const on = b.dataset.convMode === mode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  const main = $('converter-main');
  const studio = $('studio-main');
  if (main) main.classList.toggle('hidden', mode !== 'converter');
  if (studio) studio.classList.toggle('hidden', mode !== 'studio');
}

function renderShell() {
  $('studio-main').innerHTML = `
    <section class="studio-shell">
      <div class="studio-head">
        <h1 class="studio-title">Image <span class="gradient-text">Studio</span></h1>
        <p class="studio-subtitle">Batch compress to exact KB, resize with presets, tile passport photos on a 4×6 print sheet, and prepare uploads - all in your browser. Nothing is uploaded.</p>
      </div>
      <div class="studio-mode-bar" id="studio-modes" role="tablist" aria-label="Image Studio workflow"></div>
      <div class="studio-grid">
        <div class="studio-card studio-config-card">
          <h3 id="studio-config-title"></h3>
          <p class="studio-config-desc" id="studio-config-desc"></p>
          <div id="studio-config"></div>
          <div id="studio-batch-actions" class="editor-actions studio-actions">
            <button type="button" class="btn-primary" id="studio-run">Process files</button>
            <button type="button" class="btn-secondary" id="studio-zip" disabled>Download ZIP</button>
            <button type="button" class="btn-secondary" id="studio-clear">Clear</button>
          </div>
          <div id="studio-progress" class="studio-progress hidden">
            <div class="studio-progress-track"><div id="studio-progress-bar"></div></div>
            <span id="studio-progress-text"></span>
          </div>
        </div>
        <div class="studio-card studio-input-card">
          <div id="studio-drop" class="studio-drop" tabindex="0" role="button" aria-label="Add images">
            <div class="studio-drop-icon" aria-hidden="true">🖼️</div>
            <div id="studio-drop-text">Drop images here</div>
            <button type="button" class="btn-secondary btn-mini" id="studio-pick">Choose images</button>
            <input id="studio-file" type="file" multiple accept="image/*,.heic,.heif,.avif,.jfif" class="editor-file-hidden" aria-hidden="true" tabindex="-1" />
          </div>
          <p class="field-hint" id="studio-input-hint"></p>
          <div id="studio-passport" class="studio-passport hidden"></div>
          <div id="studio-queue" class="studio-queue"></div>
        </div>
      </div>
    </section>`;

  const drop = $('studio-drop');
  const fileInput = $('studio-file');
  $('studio-pick').addEventListener('click', (e) => { e.stopPropagation(); fileInput.click(); });
  fileInput.addEventListener('change', (e) => {
    addFiles([...e.target.files]);
    e.target.value = '';
  });
  drop.addEventListener('click', (e) => {
    if (e.target.closest('button, input')) return;
    fileInput.click();
  });
  drop.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
  });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('dragover'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('dragover');
    addFiles([...(e.dataTransfer?.files || [])]);
  });
  $('studio-run').addEventListener('click', runBatch);
  $('studio-zip').addEventListener('click', downloadZip);
  $('studio-clear').addEventListener('click', clearAll);
  $('studio-modes').addEventListener('click', (e) => {
    const b = e.target.closest('[data-studio-mode]');
    if (!b || b.dataset.studioMode === state.mode || state.busy) return;
    state.mode = b.dataset.studioMode;
    resetQueueResults();
    setProgress(false);
    renderMode();
  });
  renderMode();
}

/** Switching workflow keeps the picked files but clears old-mode results. */
function resetQueueResults() {
  for (const it of state.queue) {
    if (it.resultUrl) { try { URL.revokeObjectURL(it.resultUrl); } catch { /* ignore */ } }
    it.resultUrl = null;
    it.resultBlob = null;
    it.outputName = '';
    it.detail = '';
    it.overTarget = false;
    it.status = 'queued';
    it.message = '';
  }
}

function renderMode() {
  if (!shellReady) return;
  $('studio-modes').innerHTML = MODES.map(([id, label]) =>
    `<button type="button" role="tab" class="studio-mode-btn${state.mode === id ? ' active' : ''}" data-studio-mode="${id}" aria-selected="${state.mode === id}">${label}</button>`).join('');
  const meta = MODES.find((m) => m[0] === state.mode);
  $('studio-config-title').textContent = meta[2];
  $('studio-config-desc').textContent = meta[3];
  $('studio-batch-actions').classList.toggle('hidden', state.mode === 'passport');
  $('studio-queue').classList.toggle('hidden', state.mode === 'passport');
  $('studio-passport').classList.toggle('hidden', state.mode !== 'passport');
  $('studio-file').multiple = state.mode !== 'passport';
  $('studio-input-hint').textContent = state.mode === 'passport'
    ? 'Choose or drop one portrait photo (JPG, PNG, WebP, AVIF, HEIC or JFIF). Very large photos are decoded at up to 4096 px on the long side.'
    : 'JPG, PNG, WebP, AVIF, HEIC/HEIF, GIF, BMP or JFIF. Up to 40 files per batch, processed one at a time on this device. Very large photos are decoded at up to 4096 px on the long side.';
  bindConfig(state.mode);
  renderQueue();
  updateActionButtons();
  if (state.mode === 'passport') renderPassport();
}

function configHtml(mode) {
  if (mode === 'target') {
    return `
      <div class="studio-fields">
        <label class="studio-field"><span>Target size (KB)</span><input class="form-input" id="st-target-kb" type="number" inputmode="numeric" min="1" max="102400" value="100" /></label>
        <label class="studio-field"><span>Output format</span><select class="form-select" id="st-target-fmt"><option value="jpg">JPG</option><option value="webp">WebP</option></select></label>
      </div>
      <label class="control-inline"><input type="checkbox" id="st-target-downscale" checked /> Shrink dimensions if quality alone cannot reach the target</label>
      <label class="studio-field"><span>Filename pattern</span><input class="form-input" id="st-target-pattern" type="text" value="{NAME}-{KB}kb" /></label>
      <p class="editor-hint">1 KB = 1,000 bytes, so a 100 KB setting stays under portals that measure 100 KB = 100,000 bytes. The final encoded file is checked; if the target cannot be reached it is marked “over target”. PNG is not offered because it cannot hit exact byte targets reliably.</p>`;
  }
  if (mode === 'resize') {
    return `
      <div class="studio-fields">
        <label class="studio-field"><span>Preset</span><select class="form-select" id="st-resize-preset">
          <option value="shopify">Shopify-style 2048×2048 WebP</option>
          <option value="square3000">3000×3000 JPG</option>
          <option value="custom" selected>Custom…</option>
        </select></label>
        <label class="studio-field"><span>Width (px)</span><input class="form-input" id="st-resize-w" type="number" inputmode="numeric" min="1" max="12000" value="1280" /></label>
        <label class="studio-field"><span>Height (px)</span><input class="form-input" id="st-resize-h" type="number" inputmode="numeric" min="1" max="12000" value="1280" /></label>
        <label class="studio-field"><span>Fit</span><select class="form-select" id="st-resize-fit">
          <option value="contain">Contain (pad to fit)</option><option value="cover">Cover (crop to fill)</option><option value="stretch">Stretch (may distort)</option>
        </select></label>
        <label class="studio-field"><span>Padding / background</span><select class="form-select" id="st-resize-bg">
          <option value="#ffffff">White</option><option value="#000000">Black</option><option value="transparent">Transparent (PNG/WebP only)</option>
        </select></label>
        <label class="studio-field"><span>Output format</span><select class="form-select" id="st-resize-fmt"><option value="jpg">JPG</option><option value="png">PNG</option><option value="webp">WebP</option></select></label>
        <label class="studio-field"><span>Quality: <b id="st-resize-q-v">90</b></span><input type="range" id="st-resize-q" min="30" max="100" step="1" value="90" /></label>
        <label class="studio-field"><span>Filename pattern</span><input class="form-input" id="st-resize-pattern" type="text" value="{NAME}-{W}x{H}" /></label>
      </div>
      <p class="editor-hint">Pattern tokens: {NAME}, {INDEX}, {W} and {H}. JPG gets a white background even if Transparent is selected; 300 DPI metadata is written to JPG outputs.</p>`;
  }
  if (mode === 'sheet') {
    return `
      <div class="studio-fields">
        <label class="studio-field"><span>Copies on the sheet</span><select class="form-select" id="st-sheet-copies"><option value="6">6 (3 × 2 grid)</option><option value="4">4 (2 × 2 grid, centered)</option><option value="2">2 (side by side, centered)</option></select></label>
        <label class="studio-field"><span>Crop focus (vertically)</span><select class="form-select" id="st-sheet-focus"><option value="0.5">Center</option><option value="0.35">Slightly toward the top</option><option value="0.65">Slightly toward the bottom</option></select></label>
        <label class="studio-field"><span>Filename pattern</span><input class="form-input" id="st-sheet-pattern" type="text" value="{NAME}-4x6" /></label>
      </div>
      <p class="editor-hint">Each photo is cover-cropped to a 600×600 (2×2 inch at 300 DPI) tile; the sheet is 1800×1200 (4×6 inch at 300 DPI) with faint dashed cut guides. For manual zoom/pan of one portrait, use Passport Photo mode. Print at 100% / actual size.</p>`;
  }
  if (mode === 'passport') {
    return `
      <ol class="studio-steps">
        <li>Choose one front-facing portrait on the right.</li>
        <li>Zoom and shift the crop so the head and shoulders are centered in the guide oval.</li>
        <li>Download the 600×600 JPG or the 4×6 sheet (six copies) and print the sheet at 100% / actual size.</li>
      </ol>
      <p class="editor-hint">This is a cropping and print-layout helper, not an official passport compliance check. Plain background, neutral expression, lighting, recency and country-specific rules remain your responsibility. Both JPG outputs carry 300 DPI metadata.</p>`;
  }
  return `
    <div class="studio-fields">
      <label class="studio-field"><span>Minimum size (KB)</span><input class="form-input" id="st-min-kb" type="number" inputmode="numeric" min="1" max="102400" value="100" /></label>
      <label class="studio-field"><span>Filename pattern</span><input class="form-input" id="st-min-pattern" type="text" value="{NAME}-min{KB}kb" /></label>
    </div>
    <p class="editor-hint">1 KB = 1,000 bytes. The image is encoded as high-quality JPG at its original dimensions, then valid JPEG comment (COM) segments are inserted before the end marker until the minimum is reached (300 DPI is also written). This does not add detail or quality, and strict upload portals may still reject padded files.</p>`;
}

function bindConfig(mode) {
  const el = $('studio-config');
  if (mode === 'resize') {
    const preset = $('st-resize-preset');
    const applyPreset = () => {
      const p = RESIZE_PRESETS[preset.value];
      if (!p) return;
      $('st-resize-w').value = p.w;
      $('st-resize-h').value = p.h;
      $('st-resize-fit').value = p.fit;
      $('st-resize-bg').value = p.bg;
      $('st-resize-fmt').value = p.ext;
      $('st-resize-q').value = Math.round(p.quality * 100);
      $('st-resize-q-v').textContent = String(Math.round(p.quality * 100));
    };
    preset.addEventListener('change', applyPreset);
    ['st-resize-w', 'st-resize-h'].forEach((id) => $(id).addEventListener('input', () => { preset.value = 'custom'; }));
    $('st-resize-q').addEventListener('input', () => { $('st-resize-q-v').textContent = $('st-resize-q').value; });
  }
}

function addFiles(files) {
  const list = [...(files || [])].filter(isSupportedImageFile);
  if (!list.length) { toast('Choose an image file (JPG, PNG, WebP, AVIF, HEIC, GIF, BMP or JFIF).'); return; }
  if (state.mode === 'passport') {
    loadPassportFile(list[0]);
    return;
  }
  const room = MAX_FILES - state.queue.length;
  if (room <= 0) { toast(`This batch is full (${MAX_FILES} files). Process or clear it first.`); return; }
  if (list.length > room) toast(`Only ${room} more file${room === 1 ? '' : 's'} added (batch cap ${MAX_FILES}).`);
  for (const file of list.slice(0, room)) {
    state.queue.push({
      id: `st-${++state.seq}`,
      file,
      thumbUrl: URL.createObjectURL(file),
      status: 'queued',
      resultBlob: null,
      resultUrl: null,
      outputName: '',
    });
  }
  renderQueue();
  updateActionButtons();
}

function renderQueue() {
  const el = $('studio-queue');
  if (!el) return;
  if (state.mode === 'passport') { el.innerHTML = ''; return; }
  if (!state.queue.length) {
    el.innerHTML = '<p class="editor-hint studio-empty">No images added yet. Drop files above or use “Choose images”.</p>';
    return;
  }
  el.innerHTML = state.queue.map((it) => {
    let statusText = `${formatBytes(it.file.size)} · queued`;
    let statusCls = '';
    if (it.status === 'working') { statusText = `${formatBytes(it.file.size)} · working…`; statusCls = 'working'; }
    else if (it.status === 'done') {
      const saved = it.file.size - it.resultBlob.size;
      const delta = saved >= 0
        ? `${formatBytes(it.resultBlob.size)} (${it.overTarget ? 'over target' : `${Math.round((saved / it.file.size) * 100)}% smaller`})`
        : `${formatBytes(it.resultBlob.size)} (${formatBytes(-saved)} larger)`;
      statusText = `${formatBytes(it.file.size)} → ${delta}${it.detail ? ` · ${it.detail}` : ''}`;
      statusCls = it.overTarget ? 'warn' : 'done';
    } else if (it.status === 'error') {
      statusText = it.message || 'Failed'; statusCls = 'error';
    }
    const actions = [];
    if (it.status === 'done' && it.resultUrl) {
      actions.push(`<a class="btn-secondary btn-mini" href="${it.resultUrl}" download="${escapeHtml(it.outputName)}">Download</a>`);
    }
    actions.push(`<button type="button" class="btn-ghost btn-mini studio-remove" data-remove="${it.id}" title="Remove this file" aria-label="Remove ${escapeHtml(it.file.name)}">✕</button>`);
    return `<div class="studio-item ${statusCls}" data-item="${it.id}">
      <img class="studio-thumb" src="${it.thumbUrl}" alt="" loading="lazy" />
      <div class="studio-item-main">
        <div class="studio-item-name" title="${escapeHtml(it.file.name)}">${escapeHtml(it.file.name)}</div>
        <div class="studio-item-meta">${escapeHtml(statusText)}</div>
      </div>
      <div class="studio-item-actions">${actions.join('')}</div>
    </div>`;
  }).join('');
}

function removeQueueItem(id) {
  const idx = state.queue.findIndex((x) => x.id === id);
  if (idx < 0) return;
  const [it] = state.queue.splice(idx, 1);
  try { URL.revokeObjectURL(it.thumbUrl); } catch { /* ignore */ }
  if (it.resultUrl) { try { URL.revokeObjectURL(it.resultUrl); } catch { /* ignore */ } }
  renderQueue();
  updateActionButtons();
}

function clearAll() {
  if (state.busy) return;
  for (const it of state.queue) {
    try { URL.revokeObjectURL(it.thumbUrl); } catch { /* ignore */ }
    if (it.resultUrl) { try { URL.revokeObjectURL(it.resultUrl); } catch { /* ignore */ } }
  }
  state.queue = [];
  renderQueue();
  updateActionButtons();
}

function updateActionButtons() {
  if (!shellReady) return;
  const run = $('studio-run');
  const zip = $('studio-zip');
  if (state.mode === 'passport') { if (zip) zip.disabled = true; return; }
  const done = state.queue.filter((x) => x.status === 'done' && x.resultBlob).length;
  if (run) run.disabled = state.busy || state.queue.length === 0;
  if (zip) zip.disabled = state.busy || done === 0;
}

function setProgress(show, text = '', pct = 0) {
  const box = $('studio-progress');
  if (!box) return;
  box.classList.toggle('hidden', !show);
  if (text) $('studio-progress-text').textContent = text;
  $('studio-progress-bar').style.width = `${Math.max(0, Math.min(100, pct))}%`;
}

function readNumber(id, fallback, lo = 1, hi = 12000) {
  const n = Number($(id)?.value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, Math.round(n)));
}

/* ---------------- processing ---------------- */

async function runBatch() {
  if (state.busy || !state.queue.length) return;
  const mode = state.mode;
  let config;
  try {
    config = readBatchConfig(mode);
  } catch (err) {
    toast(err.message || String(err));
    return;
  }
  state.busy = true;
  prepareTaskNotify();
  const startedAt = taskStartedAt();
  updateActionButtons();
  let okCount = 0;
  try {
    for (let i = 0; i < state.queue.length; i++) {
      const it = state.queue[i];
      if (it.resultUrl) { try { URL.revokeObjectURL(it.resultUrl); } catch { /* ignore */ } }
      it.resultUrl = null; it.resultBlob = null; it.resultName = ''; it.detail = ''; it.overTarget = false;
      it.status = 'working';
      it.message = '';
      renderQueue();
      setProgress(true, `Processing ${i + 1} of ${state.queue.length}: ${it.file.name}`, (i / state.queue.length) * 100);
      await new Promise((r) => setTimeout(r, 20));
      try {
        const decoded = await loadImageForCanvas(it.file, { maxDimension: STUDIO_MAX_DIM });
        const out = mode === 'target'
          ? await processTarget(decoded.canvas, it.file.name, i + 1, config)
          : mode === 'resize'
            ? await processResize(decoded.canvas, config, it.file.name, i + 1)
            : mode === 'sheet'
              ? await processSheet(decoded.canvas, config, it.file.name, i + 1)
              : await processMinKb(decoded.canvas, config, it.file.name, i + 1);
        it.resultBlob = out.blob;
        it.outputName = out.name;
        it.resultUrl = URL.createObjectURL(out.blob);
        it.detail = out.detail || '';
        it.overTarget = !!out.overTarget;
        it.status = 'done';
        okCount++;
      } catch (err) {
        it.status = 'error';
        it.message = err && err.message ? err.message : 'Processing failed.';
      }
      renderQueue();
      updateActionButtons();
      await new Promise((r) => setTimeout(r, 0));
    }
  } finally {
    state.busy = false;
    setProgress(true, `Finished: ${okCount} of ${state.queue.length} processed.`, 100);
    notifyTaskDone('Image batch finished', `${okCount} of ${state.queue.length} image${state.queue.length === 1 ? '' : 's'} processed.`, { startedAt });
    setTimeout(() => { if (!state.busy) setProgress(false); }, 3500);
    renderQueue();
    updateActionButtons();
  }
}

function readBatchConfig(mode) {
  if (mode === 'target') {
    const kb = clampTargetKb($('st-target-kb').value, 100);
    $('st-target-kb').value = String(kb);
    const ext = $('st-target-fmt').value === 'webp' ? 'webp' : 'jpg';
    return {
      targetBytes: kb * 1000, kb, ext, mime: mimeForExt(ext),
      allowDownscale: $('st-target-downscale').checked,
      pattern: $('st-target-pattern').value || '{NAME}-{KB}kb',
    };
  }
  if (mode === 'resize') {
    const width = readNumber('st-resize-w', 1280, 1, 12000);
    const height = readNumber('st-resize-h', 1280, 1, 12000);
    if (width * height > 40000000) throw new Error('Those dimensions are too large (over 40 megapixels). Choose smaller dimensions.');
    $('st-resize-w').value = String(width);
    $('st-resize-h').value = String(height);
    const ext = ['jpg', 'png', 'webp'].includes($('st-resize-fmt').value) ? $('st-resize-fmt').value : 'jpg';
    const bgSel = $('st-resize-bg').value;
    return {
      width, height, fit: $('st-resize-fit').value, bg: bgSel === 'transparent' ? null : bgSel,
      ext, mime: mimeForExt(ext), quality: Math.min(1, Math.max(0.3, Number($('st-resize-q').value) / 100 || 0.9)),
      pattern: $('st-resize-pattern').value || '{NAME}-{W}x{H}',
    };
  }
  if (mode === 'sheet') {
    return {
      copies: [2, 4, 6].includes(Number($('st-sheet-copies').value)) ? Number($('st-sheet-copies').value) : 6,
      focusY: Number($('st-sheet-focus').value) || 0.5,
      pattern: $('st-sheet-pattern').value || '{NAME}-4x6',
    };
  }
  const kb = clampTargetKb($('st-min-kb').value, 100);
  $('st-min-kb').value = String(kb);
  return { kb, targetBytes: kb * 1000, pattern: $('st-min-pattern').value || '{NAME}-min{KB}kb' };
}

async function processTarget(source, originalName, index, cfg) {
  const r = await compressToTarget(source, { targetBytes: cfg.targetBytes, mime: cfg.mime, allowDownscale: cfg.allowDownscale });
  if (!r.blob) throw new Error('Could not encode the image.');
  let blob = r.blob;
  if (cfg.ext === 'jpg') blob = await withJpegDpi(blob);
  const name = makeOutputName(originalName, { pattern: cfg.pattern, ext: cfg.ext, index, kb: cfg.kb, width: r.width, height: r.height });
  return {
    blob, name,
    detail: `${r.width}×${r.height} · q${Math.round(r.quality * 100)}${r.withinTarget ? '' : ' · over target'}`,
    overTarget: !r.withinTarget,
  };
}

async function processResize(source, cfg, originalName, index) {
  const canvas = renderPresetCanvas(source, {
    width: cfg.width, height: cfg.height, fit: cfg.fit, bg: cfg.bg || '#ffffff',
    opaque: cfg.ext === 'jpg' || cfg.bg !== null,
  });
  let blob = await canvasToBlob(canvas, cfg.mime, cfg.quality);
  if (cfg.ext === 'jpg') blob = await withJpegDpi(blob);
  const name = makeOutputName(originalName, { pattern: cfg.pattern, ext: cfg.ext, index, width: cfg.width, height: cfg.height });
  return { blob, name, detail: `${cfg.width}×${cfg.height} ${cfg.fit}` };
}

async function processSheet(source, cfg, originalName, index) {
  const tile = renderPresetCanvas(source, {
    width: PASSPORT_PX, height: PASSPORT_PX, fit: 'cover', bg: '#ffffff', focusY: cfg.focusY, opaque: true,
  });
  const sheet = sheetCanvasFromTile(tile, cfg.copies);
  let blob = await canvasToBlob(sheet, 'image/jpeg', 0.95);
  blob = await withJpegDpi(blob);
  const name = makeOutputName(originalName, { pattern: cfg.pattern, ext: 'jpg', index, width: SHEET_W, height: SHEET_H });
  return { blob, name, detail: `${cfg.copies} copies · 1800×1200 · 300 DPI` };
}

async function processMinKb(source, cfg, originalName, index) {
  const canvas = document.createElement('canvas');
  canvas.width = source.width;
  canvas.height = source.height;
  const ctx = canvas.getContext('2d');
  fillBackground(ctx, canvas.width, canvas.height, '#ffffff');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0);
  let blob = await canvasToBlob(canvas, 'image/jpeg', 0.94);
  const before = blob.size;
  blob = await withJpegDpi(blob, { minBytes: cfg.targetBytes });
  const name = makeOutputName(originalName, { pattern: cfg.pattern, ext: 'jpg', index, kb: cfg.kb, width: canvas.width, height: canvas.height });
  const padded = before < cfg.targetBytes;
  return {
    blob, name,
    detail: padded ? `${canvas.width}×${canvas.height} · padded to ≥${cfg.kb} KB` : `${canvas.width}×${canvas.height} · already above ${cfg.kb} KB`,
  };
}

async function downloadZip() {
  if (state.busy) return;
  const done = state.queue.filter((x) => x.status === 'done' && x.resultBlob);
  if (!done.length) { toast('Process at least one image first.'); return; }
  const btn = $('studio-zip');
  btn.disabled = true;
  btn.textContent = 'Building ZIP…';
  try {
    const zip = new JSZip();
    const used = new Map();
    for (const it of done) {
      let name = it.outputName;
      const count = (used.get(name) || 0) + 1;
      used.set(name, count);
      if (count > 1) {
        const dot = name.lastIndexOf('.');
        name = dot > 0 ? `${name.slice(0, dot)}-${count}${name.slice(dot)}` : `${name}-${count}`;
      }
      zip.file(name, it.resultBlob);
    }
    const blob = await zip.generateAsync({ type: 'blob' });
    const stamp = new Date().toISOString().slice(0, 10);
    triggerDownload(blob, `fileforgex-studio-${state.mode}-${stamp}.zip`);
    toast(`${done.length} result${done.length === 1 ? '' : 's'} saved to ZIP`);
  } catch (err) {
    toast('Could not build ZIP: ' + (err && err.message ? err.message : err));
  } finally {
    btn.textContent = 'Download ZIP';
    updateActionButtons();
  }
}

/* ---------------- passport photo mode ---------------- */

async function loadPassportFile(file) {
  if (!file) return;
  if (!isSupportedImageFile(file)) { toast('Choose an image file (JPG, PNG, WebP, AVIF, HEIC or JFIF).'); return; }
  try {
    $('studio-passport').innerHTML = '<p class="editor-hint">Decoding photo…</p>';
    $('studio-passport').classList.remove('hidden');
    const decoded = await loadImageForCanvas(file, { maxDimension: STUDIO_MAX_DIM });
    state.passport = { file, canvas: decoded.canvas, width: decoded.width, height: decoded.height, name: file.name };
    state.passportZoom = 1;
    state.passportPanX = 0;
    state.passportPanY = 0;
    renderPassport();
  } catch (err) {
    state.passport = null;
    $('studio-passport').innerHTML = `<p class="dy-ed-error">${escapeHtml(err && err.message ? err.message : 'Could not load that photo.')}</p>`;
  }
}

function drawPassportPreview() {
  const canvas = $('st-pp-canvas');
  if (!canvas || !state.passport) return;
  drawPassportTile(canvas.getContext('2d'), state.passport.canvas, 0, 0);
  const zd = $('st-pp-zoom-v');
  if (zd) zd.textContent = `${state.passportZoom.toFixed(2)}×`;
}

function renderPassport() {
  const box = $('studio-passport');
  if (!box) return;
  if (!state.passport) {
    box.innerHTML = '<p class="editor-hint studio-empty">No portrait loaded yet. Choose or drop one photo above.</p>';
    box.classList.remove('hidden');
    return;
  }
  if (!$('st-pp-canvas')) {
    box.innerHTML = `
      <div class="studio-passport-grid">
        <div class="studio-passport-preview">
          <div class="studio-passport-frame">
            <canvas id="st-pp-canvas" width="${PASSPORT_PX}" height="${PASSPORT_PX}" aria-label="Passport photo crop preview"></canvas>
            <div id="st-pp-guide" class="studio-passport-guide" aria-hidden="true"></div>
          </div>
          <p class="editor-hint" id="st-pp-name"></p>
        </div>
        <div class="studio-passport-controls">
          <label class="studio-field"><span>Zoom: <b id="st-pp-zoom-v">1.00×</b></span><input type="range" id="st-pp-zoom" min="100" max="300" step="1" value="${Math.round(state.passportZoom * 100)}" /></label>
          <label class="studio-field"><span>Left ↔ right position</span><input type="range" id="st-pp-x" min="-100" max="100" step="1" value="${Math.round(state.passportPanX * 100)}" /></label>
          <label class="studio-field"><span>Top ↕ bottom position</span><input type="range" id="st-pp-y" min="-100" max="100" step="1" value="${Math.round(state.passportPanY * 100)}" /></label>
          <label class="control-inline"><input type="checkbox" id="st-pp-guides" ${state.passportGuides ? 'checked' : ''} /> Show head-and-shoulder guide</label>
          <div class="editor-actions">
            <button type="button" class="btn-primary" id="st-pp-single">Download 2×2 JPG</button>
            <button type="button" class="btn-secondary" id="st-pp-sheet">Download 4×6 sheet</button>
          </div>
          <p class="editor-hint">Adjust the sliders until the head sits inside the oval with a little space above. The preview is a 600×600 crop; the sheet contains six copies with cut guides.</p>
        </div>
      </div>`;
    $('st-pp-zoom').addEventListener('input', (e) => { state.passportZoom = Math.min(3, Math.max(1, Number(e.target.value) / 100 || 1)); drawPassportPreview(); });
    $('st-pp-x').addEventListener('input', (e) => { state.passportPanX = Math.min(1, Math.max(-1, Number(e.target.value) / 100 || 0)); drawPassportPreview(); });
    $('st-pp-y').addEventListener('input', (e) => { state.passportPanY = Math.min(1, Math.max(-1, Number(e.target.value) / 100 || 0)); drawPassportPreview(); });
    $('st-pp-guides').addEventListener('change', (e) => { state.passportGuides = e.target.checked; $('st-pp-guide').classList.toggle('hidden', !state.passportGuides); });
    $('st-pp-single').addEventListener('click', downloadPassportSingle);
    $('st-pp-sheet').addEventListener('click', downloadPassportSheet);
  }
  $('st-pp-name').textContent = `${state.passport.name} · ${state.passport.width}×${state.passport.height}`;
  if ($('st-pp-zoom')) $('st-pp-zoom').value = String(Math.round(state.passportZoom * 100));
  if ($('st-pp-x')) $('st-pp-x').value = String(Math.round(state.passportPanX * 100));
  if ($('st-pp-y')) $('st-pp-y').value = String(Math.round(state.passportPanY * 100));
  if ($('st-pp-guides')) $('st-pp-guides').checked = state.passportGuides;
  $('st-pp-guide').classList.toggle('hidden', !state.passportGuides);
  drawPassportPreview();
}

async function downloadPassportSingle() {
  if (!state.passport) return;
  try {
    const canvas = passportCanvasFromSource(state.passport.canvas);
    let blob = await canvasToBlob(canvas, 'image/jpeg', 0.95);
    blob = await withJpegDpi(blob);
    const base = makeOutputName(state.passport.name, { ext: 'jpg' }).replace(/\.jpg$/i, '');
    triggerDownload(blob, `${base}-2x2-600x600.jpg`);
    toast('2×2 passport JPG downloaded (600×600, 300 DPI)');
  } catch (err) {
    toast('Could not create the photo: ' + (err && err.message ? err.message : err));
  }
}

async function downloadPassportSheet() {
  if (!state.passport) return;
  try {
    const tile = passportCanvasFromSource(state.passport.canvas);
    const sheet = sheetCanvasFromTile(tile, 6);
    let blob = await canvasToBlob(sheet, 'image/jpeg', 0.95);
    blob = await withJpegDpi(blob);
    const base = makeOutputName(state.passport.name, { ext: 'jpg' }).replace(/\.jpg$/i, '');
    triggerDownload(blob, `${base}-4x6-sheet-1800x1200.jpg`);
    toast('4×6 print sheet downloaded (six photos, 300 DPI)');
  } catch (err) {
    toast('Could not create the sheet: ' + (err && err.message ? err.message : err));
  }
}

// Queue remove buttons are delegated once at module load.
document.addEventListener('click', (e) => {
  const rm = e.target.closest && e.target.closest('[data-remove]');
  if (!rm || state.busy) return;
  removeQueueItem(rm.dataset.remove);
});

// Expose for headless E2E and guide demos.
if (typeof window !== 'undefined') {
  window.__studioState = state;
}
