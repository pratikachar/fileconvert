/**
 * Talking Photo - face geometry, Wav2Lip tensor packing, and MediaPipe glue.
 *
 * The Wav2Lip checkpoint wants a 96x96 crop in BGR order: the first three
 * channels are the face with its lower half masked to zero, the last three are
 * the untouched reference face. It returns the reconstructed 96x96 face (also
 * BGR) which is scaled back into the photo.
 *
 * Pure geometry/pixel functions live at the top so scripts/test-lipsync.mjs can
 * exercise them in Node; the MediaPipe + canvas helpers at the bottom only run
 * in a browser.
 */

import { ensureModel } from './models.js';

export const FACE_SIZE = 96;
export const MASK_ROW = FACE_SIZE / 2;

/**
 * Square-ish face crop from MediaPipe landmarks (478 points, normalised).
 * The mesh covers forehead-to-chin, so a small expansion gives Wav2Lip the
 * same "chin included" framing the original InsightFace crop produced.
 */
export function faceBoxFromLandmarks(landmarks, width, height, opts = {}) {
  if (!landmarks || !landmarks.length || !width || !height) return null;
  const sidePad = opts.sidePad ?? 1.18;
  const heightPad = opts.heightPad ?? 1.12;
  const chinShift = opts.chinShift ?? 0.04;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of landmarks) {
    const x = p.x * width;
    const y = p.y * height;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const bw = Math.max(1, maxX - minX);
  const bh = Math.max(1, maxY - minY);
  let side = Math.max(bw * sidePad, bh * heightPad);
  const maxSide = Math.min(width, height);
  side = Math.min(side, maxSide);

  let cx = (minX + maxX) / 2;
  let cy = (minY + maxY) / 2 + bh * chinShift;
  cx = Math.min(width - side / 2, Math.max(side / 2, cx));
  cy = Math.min(height - side / 2, Math.max(side / 2, cy));

  return {
    x: Math.round(cx - side / 2),
    y: Math.round(cy - side / 2),
    w: Math.round(side),
    h: Math.round(side),
  };
}

/** Pick the biggest detected face (largest crop area). */
export function pickLargestFace(faces) {
  if (!faces || !faces.length) return null;
  let best = faces[0];
  let bestArea = 0;
  for (const f of faces) {
    const b = f.box;
    const area = b ? b.w * b.h : 0;
    if (area > bestArea) {
      bestArea = area;
      best = f;
    }
  }
  return best;
}

/**
 * RGBA (96x96) -> the 6-channel Wav2Lip input tensor in NCHW order.
 * Channels: [masked B, masked G, masked R, ref B, ref G, ref R].
 */
export function faceTensorFromImageData(imageData, size = FACE_SIZE) {
  const n = size * size;
  if (!imageData || imageData.data.length !== n * 4) {
    throw new Error('Face image must be 96x96 RGBA');
  }
  const out = new Float32Array(6 * n);
  const mask = Math.floor(size / 2);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const b = imageData.data[p + 2] / 255;
    const g = imageData.data[p + 1] / 255;
    const r = imageData.data[p] / 255;
    const visible = Math.floor(i / size) < mask ? 1 : 0;
    out[i] = b * visible;
    out[n + i] = g * visible;
    out[2 * n + i] = r * visible;
    out[3 * n + i] = b;
    out[4 * n + i] = g;
    out[5 * n + i] = r;
  }
  return out;
}

/**
 * Wav2Lip output (3x96x96 float, BGR 0..1) -> ImageData RGBA.
 * `bgr` mirrors the checkpoint's OpenCV-trained channel order.
 */
export function predictionToImageData(pred, { bgr = true, size = FACE_SIZE, target } = {}) {
  const data = target && target.data ? target.data : new Uint8ClampedArray(size * size * 4);
  const n = size * size;
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const c0 = pred[i];
    const c1 = pred[n + i];
    const c2 = pred[2 * n + i];
    const r = bgr ? c2 : c0;
    const g = c1;
    const b = bgr ? c0 : c2;
    data[p] = Math.max(0, Math.min(255, Math.round(r * 255)));
    data[p + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
    data[p + 2] = Math.max(0, Math.min(255, Math.round(b * 255)));
    data[p + 3] = 255;
  }
  if (target && target.data) return target;
  return new ImageData(data, size, size);
}

/**
 * Feather + vertical blend weights for pasting the prediction back.
 * Wav2Lip's 96px output is crisp enough for the mouth/jaw but would blur the
 * whole face if pasted everywhere, so the upper face (eyes, brows, forehead,
 * hair) stays 100% original and the blend only ramps in over the lower face.
 */
export function pasteWeights(width, height, { feather = 0.08, topFadeStart = 0.42, topFadeEnd = 0.62 } = {}) {
  const out = new Float32Array(width * height);
  const fx = Math.max(1, width * feather);
  const fy = Math.max(1, height * feather);
  const smooth = (t) => {
    const v = t < 0 ? 0 : t > 1 ? 1 : t;
    return v * v * (3 - 2 * v);
  };
  const span = Math.max(1e-6, topFadeEnd - topFadeStart);
  for (let y = 0; y < height; y++) {
    const ey = smooth(Math.min(y + 1, height - y) / fy);
    const frac = height > 1 ? y / (height - 1) : 1;
    const lower = smooth((frac - topFadeStart) / span);
    const wy = ey * lower;
    for (let x = 0; x < width; x++) {
      const ex = smooth(Math.min(x + 1, width - x) / fx);
      out[y * width + x] = ex * wy;
    }
  }
  return out;
}

/**
 * Smooth elliptical mouth mask for pasting the Wav2Lip prediction.
 *
 * Diagnostics on the shipped checkpoint show the model's reliable, speech-driven
 * detail is concentrated around the mouth/lips; pasting its whole lower half
 * blurs the jaw and cheeks (the "blank space" look). This mask keeps the blend
 * to a tight ellipse over the mouth with a soft rim, so the real lip motion
 * shows while the surrounding face stays 100% original.
 *
 * @param {number} width
 * @param {number} height
 * @param {object} [opts]
 * @param {number} [opts.cx] centre x as a fraction of width (default 0.5)
 * @param {number} [opts.cy] centre y as a fraction of height (default 0.65)
 * @param {number} [opts.rx] radius x as a fraction of width (default 0.24)
 * @param {number} [opts.ry] radius y as a fraction of height (default 0.20)
 * @param {number} [opts.feather] rim ramp fraction (default 0.35)
 */
export function mouthMaskEllipse(width, height, { cx = 0.5, cy = 0.65, rx = 0.24, ry = 0.2, feather = 0.35 } = {}) {
  const out = new Float32Array(width * height);
  const smooth = (t) => {
    const v = t < 0 ? 0 : t > 1 ? 1 : t;
    return v * v * (3 - 2 * v);
  };
  const ccx = cx * width;
  const ccy = cy * height;
  const rrx = Math.max(1, rx * width);
  const rry = Math.max(1, ry * height);
  for (let y = 0; y < height; y++) {
    const dy = (y - ccy) / rry;
    for (let x = 0; x < width; x++) {
      const dx = (x - ccx) / rrx;
      const d = Math.sqrt(dx * dx + dy * dy);
      out[y * width + x] = 1 - smooth((d - (1 - feather)) / feather);
    }
  }
  return out;
}
export function unsharpRgba(data, width, height, amount = 0.45) {
  if (!(amount > 0) || width < 3 || height < 3) return data;
  const src = new Uint8ClampedArray(data);
  const at = (x, y, c) => src[(y * width + x) * 4 + c];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const p = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) {
        const center = at(x, y, c);
        const blur =
          (at(x - 1, y - 1, c) +
            at(x, y - 1, c) +
            at(x + 1, y - 1, c) +
            at(x - 1, y, c) +
            center +
            at(x + 1, y, c) +
            at(x - 1, y + 1, c) +
            at(x, y + 1, c) +
            at(x + 1, y + 1, c)) /
          9;
        data[p + c] = Math.max(0, Math.min(255, Math.round(center + amount * (center - blur))));
      }
    }
  }
  return data;
}

/** In-place feathered blend of `src` into `dst` (both RGBA). */
export function blendImageData(dst, src, weights) {
  const len = weights.length;
  for (let i = 0; i < len; i++) {
    const w = weights[i];
    if (!w) continue;
    const p = i * 4;
    const iw = 1 - w;
    dst[p] = dst[p] * iw + src[p] * w;
    dst[p + 1] = dst[p + 1] * iw + src[p + 1] * w;
    dst[p + 2] = dst[p + 2] * iw + src[p + 2] * w;
  }
  return dst;
}

// ---------------------------------------------------------------------------
// Browser helpers
// ---------------------------------------------------------------------------

let landmarkerPromise = null;

async function loadFaceLandmarker(onProgress) {
  const { FilesetResolver, FaceLandmarker } = await import('@mediapipe/tasks-vision');
  const vision = await FilesetResolver.forVisionTasks('/mediapipe');
  const { data } = await ensureModel('face', { onProgress });
  return FaceLandmarker.createFromOptions(vision, {
    baseOptions: {
      modelAssetBuffer: new Uint8Array(data),
      delegate: 'CPU',
    },
    runningMode: 'IMAGE',
    numFaces: 3,
    outputFaceBlendshapes: true,
    outputFacialTransformationMatrixes: false,
  });
}

/** One shared landmarker instance; recreated if creation failed. */
export function getFaceLandmarker(onProgress) {
  if (!landmarkerPromise) {
    landmarkerPromise = loadFaceLandmarker(onProgress).catch((err) => {
      landmarkerPromise = null;
      throw err;
    });
  }
  return landmarkerPromise;
}

/** Detect faces in a canvas/ImageBitmap; returns landmarks + blendshapes. */
export function detectFaces(landmarker, source) {
  const res = landmarker.detect(source);
  const faces = (res.faceLandmarks || []).map((landmarks, i) => ({
    landmarks,
    blendshapes: (res.faceBlendshapes && res.faceBlendshapes[i] && res.faceBlendshapes[i].categories) || [],
  }));
  return faces;
}

export function blendshapeValue(face, name) {
  const list = (face && face.blendshapes) || [];
  const hit = list.find((c) => c.categoryName === name);
  return hit ? hit.score : 0;
}

/** Decode an uploaded image into a working canvas, capped by long side. */
export async function loadPhotoCanvas(file, { maxSide = 1280 } = {}) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  // libx264 + yuv420p needs even dimensions; an odd width/height fails to open
  // the encoder, so snap the working canvas to even pixels here.
  const width = Math.max(2, Math.round((bitmap.width * scale) / 2) * 2);
  const height = Math.max(2, Math.round((bitmap.height * scale) / 2) * 2);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, width, height);
  if (bitmap.close) bitmap.close();
  return canvas;
}

/** 96x96 RGBA crop of the photo for the Wav2Lip input. */
export function cropFaceImageData(source, box, size = FACE_SIZE) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, box.x, box.y, box.w, box.h, 0, 0, size, size);
  return ctx.getImageData(0, 0, size, size);
}

const weightCache = new Map();
function weightsFor(width, height) {
  const key = `${width}x${height}`;
  let w = weightCache.get(key);
  if (!w) {
    w = pasteWeights(width, height);
    weightCache.set(key, w);
    if (weightCache.size > 6) weightCache.delete(weightCache.keys().next().value);
  }
  return w;
}

let predCanvas = null;
let predImageData = null;
const scaledCache = new Map();

function scratchPrediction(size) {
  if (!predCanvas || predCanvas.width !== size) {
    predCanvas = document.createElement('canvas');
    predCanvas.width = predCanvas.height = size;
    predImageData = new ImageData(size, size);
  }
  return { canvas: predCanvas, ctx: predCanvas.getContext('2d'), imageData: predImageData };
}

function scratchScaled(w, h) {
  const key = `${w}x${h}`;
  let entry = scaledCache.get(key);
  if (!entry) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    entry = { canvas, ctx: canvas.getContext('2d', { willReadFrequently: true }) };
    scaledCache.set(key, entry);
    if (scaledCache.size > 4) scaledCache.delete(scaledCache.keys().next().value);
  }
  return entry;
}

/**
 * Scale the 96px prediction into the crop rectangle and blend it back with
 * feathered edges. Scratch canvases are reused across frames.
 */
export function pastePrediction(frameCtx, pred, box, { bgr = true, size = FACE_SIZE, sharpen = 0.45, tightMouth = false } = {}) {
  const w = Math.max(1, Math.round(box.w));
  const h = Math.max(1, Math.round(box.h));
  const x = Math.max(0, Math.min(frameCtx.canvas.width - w, Math.round(box.x)));
  const y = Math.max(0, Math.min(frameCtx.canvas.height - h, Math.round(box.y)));

  const scratch = scratchPrediction(size);
  predictionToImageData(pred, { bgr, size, target: scratch.imageData });
  scratch.ctx.putImageData(scratch.imageData, 0, 0);

  const scaled = scratchScaled(w, h);
  scaled.ctx.imageSmoothingEnabled = true;
  scaled.ctx.imageSmoothingQuality = 'high';
  scaled.ctx.drawImage(scratch.canvas, 0, 0, w, h);
  const src = scaled.ctx.getImageData(0, 0, w, h);
  unsharpRgba(src.data, w, h, sharpen);

  const dst = frameCtx.getImageData(x, y, w, h);
  if (tightMouth) {
    const mask = mouthMaskEllipse(w, h, { cx: 0.5, cy: 0.65, rx: 0.24, ry: 0.2, feather: 0.35 });
    blendImageData(dst.data, src.data, mask);
  } else {
    blendImageData(dst.data, src.data, weightsFor(w, h));
  }
  frameCtx.putImageData(dst, x, y);
}

/** Canvas -> JPEG bytes for the MP4 encoder. */
export async function canvasToJpeg(canvas, quality = 0.9) {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  if (!blob) throw new Error('Could not encode a video frame');
  return new Uint8Array(await blob.arrayBuffer());
}
