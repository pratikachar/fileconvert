/**
 * Pure geometry/byte helpers for the Image Studio (no DOM at import, Node-tested).
 * Canvas encoding and download wiring live in studio.js.
 */

export const DPI = 300;
export const PASSPORT_PX = 600;
export const SHEET_W = 1800;
export const SHEET_H = 1200;

export function formatBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${Math.round(v)} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / 1024 / 1024).toFixed(2)} MB`;
}

export function clampNumber(v, lo, hi, fallback = lo) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, n));
}

/**
 * Where to read from the source and where to draw inside the target canvas.
 * fit: 'contain' (letterbox), 'cover' (crop to fill), 'stretch'.
 */
export function computeDrawRect(sw, sh, dw, dh, fit = 'contain', focusY = 0.5) {
  if (!(sw > 0 && sh > 0 && dw > 0 && dh > 0)) {
    return { sx: 0, sy: 0, sw: Math.max(0, sw || 0), sh: Math.max(0, sh || 0), dx: 0, dy: 0, dw: Math.max(0, dw || 0), dh: Math.max(0, dh || 0) };
  }
  if (fit === 'stretch') {
    return { sx: 0, sy: 0, sw, sh, dx: 0, dy: 0, dw, dh };
  }
  if (fit === 'cover') {
    const scale = Math.max(dw / sw, dh / sh);
    const cropW = dw / scale;
    const cropH = dh / scale;
    const sx = (sw - cropW) / 2;
    const fy = clampNumber(focusY, 0, 1, 0.5);
    const sy = (sh - cropH) * fy;
    return { sx, sy, sw: cropW, sh: cropH, dx: 0, dy: 0, dw, dh };
  }
  const scale = Math.min(dw / sw, dh / sh);
  const outW = sw * scale;
  const outH = sh * scale;
  return { sx: 0, sy: 0, sw, sh, dx: (dw - outW) / 2, dy: (dh - outH) / 2, dw: outW, dh: outH };
}

/** 2×2 inch (600 px at 300 DPI) tiles centered on a 4×6 inch (1800×1200) sheet. */
export function sheetLayout(copies = 6, sheetW = SHEET_W, sheetH = SHEET_H, cell = PASSPORT_PX) {
  const n = [2, 4, 6].includes(Number(copies)) ? Number(copies) : 6;
  const cols = n === 6 ? 3 : n === 4 ? 2 : 2;
  const rows = n === 6 ? 2 : n === 4 ? 2 : 1;
  const gridW = cols * cell;
  const gridH = rows * cell;
  const startX = (sheetW - gridW) / 2;
  const startY = (sheetH - gridH) / 2;
  const cells = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (cells.length >= n) break;
      cells.push({ x: startX + c * cell, y: startY + r * cell, size: cell });
    }
  }
  return { copies: n, cols, rows, cell, gridW, gridH, startX, startY, cells };
}

/**
 * Square cover-crop with zoom (1–3×) and crop pan (-1 left/top edge … +1 right/bottom edge).
 * Returns drawImage(canvas, dx, dy, drawW, drawH) coordinates.
 */
export function computePassportDraw(imgW, imgH, outSize = PASSPORT_PX, zoom = 1, panX = 0, panY = 0) {
  if (!(imgW > 0 && imgH > 0 && outSize > 0)) return { dx: 0, dy: 0, drawW: 0, drawH: 0, scale: 0 };
  const z = clampNumber(zoom, 1, 3, 1);
  const scale = Math.max(outSize / imgW, outSize / imgH) * z;
  const drawW = imgW * scale;
  const drawH = imgH * scale;
  const extraX = Math.max(0, drawW - outSize);
  const extraY = Math.max(0, drawH - outSize);
  const px = clampNumber(panX, -1, 1, 0);
  const py = clampNumber(panY, -1, 1, 0);
  return {
    dx: -((px + 1) / 2) * extraX,
    dy: -((py + 1) / 2) * extraY,
    drawW,
    drawH,
    scale,
  };
}

/**
 * Set 300 DPI in the JPEG JFIF header (inserting one if the encoder omitted it)
 * and, when minBytes is given, append valid JPEG COM segments before EOI until
 * at least minBytes long. Padding is standards-valid but adds no image quality.
 * Returns a new Uint8Array; non-JPEGs come back unchanged.
 */
export function jpegWithDpiAndPad(bytes, opts = {}) {
  const src = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (src.length < 4 || src[0] !== 0xff || src[1] !== 0xd8) return new Uint8Array(src);
  const dpi = Math.round(clampNumber(opts.dpi, 1, 65535, DPI));
  const minBytes = Math.max(0, Math.floor(Number(opts.minBytes) || 0));

  let withDpi = src;
  let found = -1;
  const scanEnd = Math.min(src.length - 12, 128);
  for (let i = 2; i <= scanEnd; i++) {
    if (src[i] === 0x4a && src[i + 1] === 0x46 && src[i + 2] === 0x49
      && src[i + 3] === 0x46 && src[i + 4] === 0x00) { found = i; break; }
  }
  if (found >= 0) {
    withDpi = new Uint8Array(src);
    withDpi[found + 7] = 1; // density units = dots per inch
    withDpi[found + 8] = (dpi >> 8) & 0xff;
    withDpi[found + 9] = dpi & 0xff;
    withDpi[found + 10] = (dpi >> 8) & 0xff;
    withDpi[found + 11] = dpi & 0xff;
  } else {
    // Insert a minimal JFIF APP0 right after SOI (FF E0 00 10 'JFIF\0' v1.1 units=1 ...).
    const jfif = new Uint8Array([
      0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00,
      0x01, 0x01, 0x01, (dpi >> 8) & 0xff, dpi & 0xff,
      (dpi >> 8) & 0xff, dpi & 0xff, 0x00, 0x00,
    ]);
    withDpi = new Uint8Array(src.length + jfif.length);
    withDpi.set(src.subarray(0, 2), 0);
    withDpi.set(jfif, 2);
    withDpi.set(src.subarray(2), 2 + jfif.length);
  }

  if (withDpi.length >= minBytes) return withDpi;
  const last = withDpi.length;
  if (!(withDpi[last - 2] === 0xff && withDpi[last - 1] === 0xd9)) return withDpi;

  const segments = [];
  let remaining = minBytes - withDpi.length;
  while (remaining > 0) {
    // Each COM segment costs 2 marker bytes + 2 length bytes + payload (1..65533).
    const payloadLen = Math.min(65533, Math.max(1, remaining - 4));
    const seg = new Uint8Array(4 + payloadLen);
    seg[0] = 0xff;
    seg[1] = 0xfe;
    const lenField = payloadLen + 2;
    seg[2] = (lenField >> 8) & 0xff;
    seg[3] = lenField & 0xff;
    seg.fill(0x20, 4);
    segments.push(seg);
    remaining -= seg.length;
  }
  const extra = segments.reduce((n, s) => n + s.length, 0);
  const out = new Uint8Array(withDpi.length + extra);
  out.set(withDpi.subarray(0, last - 2), 0);
  let pos = last - 2;
  for (const seg of segments) {
    out.set(seg, pos);
    pos += seg.length;
  }
  out.set(withDpi.subarray(last - 2), pos);
  return out;
}

/** Build a safe output filename from a pattern with {NAME}, {INDEX}, {W}, {H}. */
export function makeOutputName(originalName, opts = {}) {
  const ext = String(opts.ext || 'jpg').toLowerCase().replace(/^\./, '');
  const base = String(originalName || 'image').replace(/\.[^/.]+$/, '').trim() || 'image';
  const idx = Number.isFinite(Number(opts.index)) ? Math.max(1, Math.floor(Number(opts.index))) : 1;
  const pattern = String(opts.pattern || '{NAME}').trim() || '{NAME}';
  const name = pattern
    .replace(/\{NAME\}/gi, base)
    .replace(/\{INDEX\}/gi, String(idx).padStart(3, '0'))
    .replace(/\{W\}/gi, String(opts.width || ''))
    .replace(/\{H\}/gi, String(opts.height || ''))
    .replace(/\{KB\}/gi, String(opts.kb || ''))
    .replace(/[\\/:*?"<>|]+/g, '-')
    .trim() || base;
  return `${name}.${ext}`;
}

export function mimeForExt(ext) {
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  return 'image/jpeg';
}

export function clampTargetKb(v, fallback = 100) {
  return Math.round(clampNumber(v, 1, 102400, fallback));
}
