/**
 * Node checks for pure Image Studio helpers (src/studio/imageStudio.js).
 * Run: node scripts/test-studio.mjs
 */
import {
  computeDrawRect, sheetLayout, computePassportDraw, jpegWithDpiAndPad,
  makeOutputName, formatBytes, clampTargetKb, mimeForExt,
} from '../src/studio/imageStudio.js';

let pass = 0;
const fails = [];
function check(name, cond, extra = '') {
  if (cond) pass++;
  else fails.push(`${name}${extra ? ' :: ' + extra : ''}`);
}
const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

// contain: 400x200 into 600x600 -> 600x300 at y=150
{
  const r = computeDrawRect(400, 200, 600, 600, 'contain');
  check('rect: contain scales to width', r.sw === 400 && r.sh === 200 && r.dw === 600 && r.dh === 300, JSON.stringify(r));
  check('rect: contain centres vertically', r.dx === 0 && r.dy === 150, JSON.stringify(r));
}

// cover: 400x200 into 600x600 -> crop middle 200x200 of source, draw 600x600
{
  const r = computeDrawRect(400, 200, 600, 600, 'cover', 0.5);
  check('rect: cover crops centre', near(r.sx, 100) && near(r.sy, 0) && near(r.sw, 200) && near(r.sh, 200), JSON.stringify(r));
  check('rect: cover fills target', r.dx === 0 && r.dy === 0 && r.dw === 600 && r.dh === 600);
  const top = computeDrawRect(400, 800, 600, 600, 'cover', 0);
  const bottom = computeDrawRect(400, 800, 600, 600, 'cover', 1);
  check('rect: cover focus top', near(top.sy, 0) && near(top.sh, 400), JSON.stringify(top));
  check('rect: cover focus bottom', near(bottom.sy, 400) && near(bottom.sh, 400), JSON.stringify(bottom));
}
{
  const r = computeDrawRect(400, 200, 600, 300, 'stretch');
  check('rect: stretch fills everything', r.sx === 0 && r.sy === 0 && r.sw === 400 && r.sh === 200 && r.dw === 600 && r.dh === 300);
  check('rect: bad dimensions safe', computeDrawRect(0, 100, 10, 10).dw === 10);
}

// sheet layouts
{
  const six = sheetLayout(6);
  check('sheet: 6 copies 3x2', six.cols === 3 && six.rows === 2 && six.cells.length === 6 && six.startX === 0 && six.startY === 0, JSON.stringify(six));
  check('sheet: 6 copies cells', six.cells[0].x === 0 && six.cells[2].x === 1200 && six.cells[5].x === 1200 && six.cells[5].y === 600);
  const four = sheetLayout(4);
  check('sheet: 4 copies centred 2x2', four.cells.length === 4 && four.startX === 300 && four.startY === 0, JSON.stringify(four));
  check('sheet: 4 copies corners', four.cells[0].x === 300 && four.cells[1].x === 900 && four.cells[3].y === 600);
  const two = sheetLayout(2);
  check('sheet: 2 copies centred 2x1', two.cells.length === 2 && two.startX === 300 && two.startY === 300, JSON.stringify(two));
  check('sheet: invalid count falls back to 6', sheetLayout(5).copies === 6 && sheetLayout('x').copies === 6);
}

// passport cover crop, zoom and pan
{
  const base = computePassportDraw(1200, 800, 600, 1, 0, 0);
  check('passport: portrait-landscape cover', near(base.scale, 0.75) && near(base.drawW, 900) && near(base.drawH, 600), JSON.stringify(base));
  check('passport: centred horizontally', near(base.dx, -150) && near(base.dy, 0));
  const left = computePassportDraw(1200, 800, 600, 1, -1, 0);
  const right = computePassportDraw(1200, 800, 600, 1, 1, 0);
  check('passport: pan left shows left edge', near(left.dx, 0), JSON.stringify(left));
  check('passport: pan right shows right edge', near(right.dx, -300), JSON.stringify(right));
  const tall = computePassportDraw(600, 1200, 600, 1, 0, 0);
  check('passport: tall image centred vertically', near(tall.dy, -300) && tall.dx === 0, JSON.stringify(tall));
  const zoom = computePassportDraw(1000, 1000, 600, 2, 0, 0);
  check('passport: zoom doubles drawing', near(zoom.drawW, 1200) && near(zoom.dx, -300) && near(zoom.dy, -300), JSON.stringify(zoom));
  const clamped = computePassportDraw(1000, 1000, 600, 99, 9, -9);
  check('passport: zoom/pan clamped', near(clamped.drawW, 1800) && near(clamped.dx, -1200) && near(clamped.dy, 0), JSON.stringify(clamped));
}

// JPEG APP0 300 DPI + COM padding
{
  const jfif = [
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10,
    0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00,
    0xff, 0xdb, 0x00, 0x03, 0x00, 0xff, 0xd9,
  ];
  const out = jpegWithDpiAndPad(new Uint8Array(jfif), { dpi: 300, minBytes: 0 });
  const idx = out.indexOf(0x4a);
  check('jpeg: same length without padding', out.length === jfif.length);
  check('jpeg: density units set to dpi', out[13] === 1, `units=${out[13]}`);
  check('jpeg: x/y density = 300', out[14] === 0x01 && out[15] === 0x2c && out[16] === 0x01 && out[17] === 0x2c, Array.from(out.slice(13, 18)).join(','));

  const padded = jpegWithDpiAndPad(new Uint8Array(jfif), { minBytes: 500 });
  check('jpeg: reaches minimum size', padded.length >= 500, `len=${padded.length}`);
  check('jpeg: overshoot limited to 4 bytes', padded.length <= 504, `len=${padded.length}`);
  check('jpeg: SOI preserved', padded[0] === 0xff && padded[1] === 0xd8);
  check('jpeg: EOI still last', padded[padded.length - 2] === 0xff && padded[padded.length - 1] === 0xd9);
  check('jpeg: COM marker inserted before EOI', padded[padded.length - 4] === 0xfe || padded[padded.length - 3] === 0xfe || padded.includes(0xfe));
  // Parse every COM segment to make sure its length field is valid and inside the file.
  let pos = 2, comCount = 0, valid = true, sawEoi = false;
  while (pos + 1 < padded.length) {
    if (padded[pos] !== 0xff) { valid = false; break; }
    const m = padded[pos + 1];
    if (m === 0xd9) { sawEoi = true; break; }
    const len = (padded[pos + 2] << 8) | padded[pos + 3];
    if (len < 2 || pos + 2 + len > padded.length) { valid = false; break; }
    if (m === 0xfe) comCount++;
    pos += 2 + len;
  }
  check('jpeg: padded markers parse cleanly', valid && sawEoi, `pos=${pos}/${padded.length} valid=${valid} eoi=${sawEoi}`);
  check('jpeg: padding uses COM segments', comCount >= 1);

  const big = jpegWithDpiAndPad(new Uint8Array(jfif), { minBytes: 90000 });
  check('jpeg: multi-segment padding', big.length >= 90000 && big.length <= 90004, `len=${big.length}`);

  const noJfif = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x03, 0x00, 0xff, 0xd9]);
  const inserted = jpegWithDpiAndPad(noJfif, { minBytes: 0 });
  check('jpeg: inserts JFIF APP0 when missing', inserted.length === noJfif.length + 18 && inserted[2] === 0xff && inserted[3] === 0xe0 && inserted[6] === 0x4a && inserted[13] === 0x01 && inserted[14] === 0x01 && inserted[15] === 0x2c, Array.from(inserted.slice(0, 24)).join(','));

  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const unchanged = jpegWithDpiAndPad(png, { minBytes: 100 });
  check('jpeg: non-JPEG untouched', unchanged.length === png.length && unchanged[0] === 0x89);
  const noEoi = jpegWithDpiAndPad(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]), { minBytes: 100 });
  check('jpeg: no EOI means no padding', noEoi.length < 100);
}

// filenames / formatting
{
  check('name: default ext and basename', makeOutputName('holiday.png', { ext: 'jpg' }) === 'holiday.jpg');
  check('name: index and dims tokens', makeOutputName('my photo.webp', { ext: 'jpg', pattern: '{NAME}-{INDEX}-{W}x{H}', index: 7, width: 600, height: 600 }) === 'my photo-007-600x600.jpg');
  check('name: invalid filename characters replaced', makeOutputName('a/b:c.png', { ext: 'jpg' }) === 'a-b-c.jpg');
  check('name: empty base fallback', makeOutputName('.png', { ext: 'webp' }) === 'image.webp');
  check('format: bytes', formatBytes(512) === '512 B' && formatBytes(1536) === '1.5 KB' && formatBytes(2 * 1024 * 1024) === '2.00 MB');
  check('kb: clamped target', clampTargetKb('50') === 50 && clampTargetKb('-2') === 1 && clampTargetKb('nope', 100) === 100);
  check('mime: mapping', mimeForExt('png') === 'image/png' && mimeForExt('webp') === 'image/webp' && mimeForExt('jpg') === 'image/jpeg');
}

console.log(`Image Studio tests: ${pass} passed, ${fails.length} failed`);
if (fails.length) {
  console.error('FAILURES:\n- ' + fails.join('\n- '));
  process.exit(1);
}
