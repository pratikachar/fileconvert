/**
 * Shared browser image input helpers.
 *
 * Native <img> decoding handles PNG/JPEG/WebP/GIF/BMP/SVG plus AVIF on modern
 * browsers (and HEIC on Safari). HEIC/HEIF files are first tried natively and
 * otherwise decoded by heic2any's WASM libheif build, lazy-loaded on demand so
 * the main bundle stays light. Everything is local; no file is uploaded.
 */

const HEIC_EXT = /\.(heic|heif)$/i;
const AVIF_EXT = /\.avif$/i;
const JFIF_EXT = /\.jfif$/i;
const SUPPORTED_EXT = /\.(jpe?g|jfif|png|webp|avif|gif|bmp|svg|ico|tiff?|heic|heif)$/i;

export function isHeicFile(file) {
  if (!file) return false;
  const type = String(file.type || '').toLowerCase();
  return HEIC_EXT.test(file.name || '') || type === 'image/heic' || type === 'image/heif'
    || type === 'image/heic-sequence' || type === 'image/heif-sequence';
}

export function isAvifFile(file) {
  if (!file) return false;
  return AVIF_EXT.test(file.name || '') || String(file.type || '').toLowerCase() === 'image/avif';
}

export function isJfifFile(file) {
  return !!file && (JFIF_EXT.test(file.name || '') || String(file.type || '').toLowerCase() === 'image/jfif');
}

/** True for anything the converter/editor/studio can try to decode. */
export function isSupportedImageFile(file) {
  if (!file) return false;
  const type = String(file.type || '').toLowerCase();
  return type.startsWith('image/') || SUPPORTED_EXT.test(file.name || '');
}

/** Decode a Blob into an <img> element (object URL is revoked by the caller). */
function loadHtmlImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('decode failed'));
    img.src = url;
  });
}

async function convertHeic(blob) {
  const mod = await import('heic2any');
  const heic2any = mod.default || mod;
  const out = await heic2any({ blob, toType: 'image/png', quality: 0.92 });
  return Array.isArray(out) ? out[0] : out;
}

/**
 * Decode any supported image file into a canvas.
 * @param {File|Blob} file
 * @param {{maxDimension?: number}} [opts] longest output side (0 = keep original)
 * @returns {Promise<{canvas: HTMLCanvasElement, width: number, height: number,
 *   sourceWidth: number, sourceHeight: number, usedHeicDecoder: boolean}>}
 */
export async function loadImageForCanvas(file, opts = {}) {
  const maxDimension = Math.max(0, Number(opts.maxDimension) || 0);
  if (!file) throw new Error('No image file selected.');
  let url = URL.createObjectURL(file);
  let img = null;
  let usedHeicDecoder = false;

  try {
    img = await loadHtmlImage(url);
  } catch (_) {
    URL.revokeObjectURL(url);
    url = null;
    if (!isHeicFile(file)) {
      throw new Error(isAvifFile(file)
        ? 'This browser could not decode that AVIF image. Try a current Chrome, Edge, Firefox or Safari.'
        : 'Could not decode this image. The file may be damaged or use a format this browser does not support.');
    }
    let converted;
    try {
      converted = await convertHeic(file);
    } catch (_err) {
      throw new Error('Could not decode this HEIC/HEIF file. It may be damaged, use an unsupported variant, or the decoder download may have failed.');
    }
    if (!converted) throw new Error('Could not decode this HEIC/HEIF file.');
    usedHeicDecoder = true;
    url = URL.createObjectURL(converted);
    try {
      img = await loadHtmlImage(url);
    } catch (_err) {
      URL.revokeObjectURL(url);
      throw new Error('The HEIC decoder produced an image this browser could not draw.');
    }
  }

  try {
    const sourceWidth = img.naturalWidth || img.width;
    const sourceHeight = img.naturalHeight || img.height;
    if (!sourceWidth || !sourceHeight) throw new Error('The image has no usable dimensions.');
    let width = sourceWidth;
    let height = sourceHeight;
    if (maxDimension > 0 && Math.max(width, height) > maxDimension) {
      const scale = maxDimension / Math.max(width, height);
      width = Math.max(1, Math.round(width * scale));
      height = Math.max(1, Math.round(height * scale));
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas is not available in this browser.');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, width, height);
    return { canvas, width, height, sourceWidth, sourceHeight, usedHeicDecoder };
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}
