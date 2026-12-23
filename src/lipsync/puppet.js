/**
 * Talking Photo - fast puppet mode.
 *
 * Wav2Lip gives the best lip-sync but needs a 138 MB checkpoint and a slow
 * neural pass. Puppet mode is the "instant" tier: the same face landmarks,
 * a per-frame audio envelope, a jaw-drop warp and a blink, rendered on a 2D
 * canvas. It cannot read phonemes, but it looks alive and costs milliseconds
 * per frame - so longer clips (up to 30 s) are practical.
 *
 * Pure temporal helpers live at the top so scripts/test-lipsync.mjs can verify
 * them in Node; the canvas renderer at the bottom only runs in a browser.
 */

export const PUPPET = Object.freeze({
  fps: 25,
  maxSeconds: 30,
  minOpen: 0.02,
  maxOpenRatio: 0.075,
  blinkEverySeconds: 3.7,
  blinkSeconds: 0.17,
});

/**
 * One 0..1 mouth-open value per video frame, from short-time RMS energy.
 * Fast attack / slow release is what makes speech look like speech instead of
 * a jittery VU meter.
 *
 * @param {Float32Array} pcm - 16 kHz mono
 * @param {number} sampleRate
 * @param {number} fps
 */
export function audioEnvelope(pcm, sampleRate = 16000, fps = PUPPET.fps) {
  const windowSamples = Math.max(1, Math.round(sampleRate / fps));
  const frames = pcm.length ? Math.ceil(pcm.length / windowSamples) : 0;
  const out = new Float32Array(frames);
  let level = 0;
  for (let f = 0; f < frames; f++) {
    const start = f * windowSamples;
    const end = Math.min(pcm.length, start + windowSamples);
    let sum = 0;
    for (let i = start; i < end; i++) sum += pcm[i] * pcm[i];
    const rms = Math.sqrt(sum / Math.max(1, end - start));
    const db = 20 * Math.log10(Math.max(1e-6, rms));
    // -48 dB (room tone) .. -16 dB (loud speech) -> 0..1, with a slight curve
    // so quiet consonants still move the jaw a little.
    let target = (db + 48) / 32;
    target = Math.max(0, Math.min(1, target));
    target = Math.pow(target, 0.7);
    const k = target > level ? 0.55 : 0.16;
    level += (target - level) * k;
    out[f] = level;
  }
  return out;
}

/** 0..1 eyelid closure for one frame (periodic, deterministic). */
export function blinkAmount(frame, fps = PUPPET.fps) {
  const period = Math.max(1, Math.round(PUPPET.blinkEverySeconds * fps));
  const dur = Math.max(2, Math.round(PUPPET.blinkSeconds * fps));
  const t = ((frame % period) + period) % period;
  if (t >= dur) return 0;
  const x = t / (dur - 1);
  return Math.sin(Math.PI * x);
}

/**
 * Per-frame motion plan. Pure so the timing stays testable and puppet output
 * is reproducible for the same audio.
 */
export function puppetMotion(frame, fps, open, box = { w: 400, h: 400 }) {
  const t = frame / fps;
  const o = Math.max(0, Math.min(1, open));
  const sway = Math.sin(t * 0.9) * 0.0022 + Math.sin(t * 2.3) * 0.0008;
  return {
    open: o,
    rot: sway + (o - 0.35) * 0.0028,
    dx: Math.sin(t * 0.62) * box.w * 0.0028,
    dy: -o * box.h * 0.0035 + Math.sin(t * 1.7) * 0.4,
    blink: blinkAmount(frame, fps),
  };
}

/** Distance helper that works on normalised MediaPipe landmarks. */
function dist(a, b, w, h) {
  const dx = (a.x - b.x) * w;
  const dy = (a.y - b.y) * h;
  return Math.hypot(dx, dy);
}

function midpoint(a, b, w, h) {
  return { x: ((a.x + b.x) / 2) * w, y: ((a.y + b.y) / 2) * h };
}

/**
 * Face geometry used by the puppet renderer. Landmarks are the 478-point
 * MediaPipe mesh in normalised coordinates.
 */
export function puppetGeometry(landmarks, width, height, box) {
  if (!landmarks || landmarks.length < 300 || !box) return null;
  const p = (i) => landmarks[i] || { x: 0, y: 0 };
  const mouthLeft = { x: p(61).x * width, y: p(61).y * height };
  const mouthRight = { x: p(291).x * width, y: p(291).y * height };
  const innerTop = { x: p(13).x * width, y: p(13).y * height };
  const innerBottom = { x: p(14).x * width, y: p(14).y * height };
  const mouth = midpoint(p(13), p(14), width, height);
  const chin = { x: p(152).x * width, y: p(152).y * height };
  const mouthW = Math.max(8, dist(mouthLeft, mouthRight, width, height) * 1.04);
  const mouthH = Math.max(3, Math.abs(innerBottom.y - innerTop.y));
  const eyeL = midpoint(p(33), p(133), width, height);
  const eyeR = midpoint(p(362), p(263), width, height);
  const eyeW = Math.max(6, dist(p(33), p(133), width, height) * 1.15);
  const eyeH = Math.max(3, dist(p(159), p(145), width, height) * 1.2);
  const cheek = { x: p(234).x * width, y: p(234).y * height };

  return {
    box,
    mouth: { x: mouth.x, y: mouth.y, w: mouthW, h: mouthH },
    lipY: (innerTop.y + innerBottom.y) / 2,
    chinY: Math.max(chin.y, box.y + box.h * 0.55),
    eyes: [
      { x: eyeL.x, y: eyeL.y, w: eyeW, h: eyeH },
      { x: eyeR.x, y: eyeR.y, w: eyeW, h: eyeH },
    ],
    cheek,
  };
}

// ---------------------------------------------------------------------------
// Pure strip alpha (edge feathering for the puppet jaw strip)
// ---------------------------------------------------------------------------

/**
 * Smoothstep t -> 0..1 for t in 0..1 (clamped).
 */
function smoothstep(t) {
  const v = t < 0 ? 0 : t > 1 ? 1 : t;
  return v * v * (3 - 2 * v);
}

/**
 * Per-pixel alpha for the puppet jaw strip of size w x h.
 * Top edge fades over ~0.10 of h, bottom over ~0.18, left/right over ~0.10
 * of w. Alpha is the product of the four edge ramps so every edge is feathered
 * (the old code only feathered the top, which showed as straight lines).
 *
 * @param {number} w
 * @param {number} h
 * @param {object} [opts]
 * @param {number} [opts.top] top fade fraction (default 0.10)
 * @param {number} [opts.bottom] bottom fade fraction (default 0.18)
 * @param {number} [opts.side] side fade fraction (default 0.10)
 */
export function stripAlpha(w, h, opts = {}) {
  const topF = opts.top ?? 0.10;
  const bottomF = opts.bottom ?? 0.18;
  const sideF = opts.side ?? 0.10;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const topT = smoothstep(Math.min(1, y / Math.max(1, h * topF)));
    const botT = smoothstep(Math.min(1, (h - 1 - y) / Math.max(1, h * bottomF)));
    for (let x = 0; x < w; x++) {
      const sideT = smoothstep(Math.min(1, x / Math.max(1, w * sideF))) * smoothstep(Math.min(1, (w - 1 - x) / Math.max(1, w * sideF)));
      out[y * w + x] = topT * botT * sideT;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Browser renderer
// ---------------------------------------------------------------------------

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function makeStrip(source, geometry, box) {
  const x = clamp(Math.round(geometry.mouth.x - geometry.mouth.w * 0.9), 0, source.width - 2);
  const y = clamp(Math.round(geometry.lipY + geometry.mouth.h * 0.2), 0, source.height - 4);
  const w = Math.max(8, Math.min(source.width - x, Math.round(geometry.mouth.w * 1.8)));
  const h = Math.max(8, Math.min(source.height - y, Math.round(geometry.chinY - y + box.h * 0.06)));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(source, x, y, w, h, 0, 0, w, h);

  // Feather ALL FOUR EDGES of the strip so the jaw slide never shows a hard
  // seam (previously only the top edge was feathered, which left visible
  // straight lines down the sides and along the chin).
  const img = ctx.getImageData(0, 0, w, h);
  const alpha = stripAlpha(w, h);
  for (let i = 0; i < w * h; i++) {
    img.data[i * 4 + 3] = Math.round(alpha[i] * 255);
  }
  ctx.putImageData(img, 0, 0);
  return { canvas, x, y, w, h };
}

function sampleSkin(source, point) {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const x = clamp(Math.round(point.x), 0, source.width - 1);
    const y = clamp(Math.round(point.y), 0, source.height - 1);
    ctx.drawImage(source, x, y, 1, 1, 0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return { r: d[0], g: d[1], b: d[2] };
  } catch {
    return { r: 205, g: 160, b: 130 };
  }
}

function mix(c, t, target) {
  return Math.round(c + (target - c) * t);
}

/**
 * Render every puppet frame and hand the JPEG bytes to `onFrame`.
 *
 * @param {object} o
 * @param {HTMLCanvasElement} o.photo
 * @param {object} o.geometry
 * @param {Float32Array} o.pcm
 * @param {number} [o.fps]
 * @param {number} [o.maxSeconds]
 * @param {function} o.onFrame - (jpeg, index, total) => Promise|void
 * @param {function} [o.onProgress] - (done, total)
 * @param {AbortSignal} [o.signal]
 */
export async function renderPuppetFrames({
  photo,
  geometry,
  pcm,
  fps = PUPPET.fps,
  maxSeconds = PUPPET.maxSeconds,
  onFrame,
  onProgress = () => {},
  signal,
  jpegQuality = 0.94,
}) {
  if (!photo || !geometry) throw new Error('Puppet mode needs a face and a photo');
  const frames = Math.min(Math.floor(maxSeconds * fps), Math.ceil(pcm.length / (16000 / fps)));
  if (frames < 1) throw new Error('The soundtrack is too short');

  const envelope = audioEnvelope(pcm, 16000, fps);
  const width = photo.width;
  const height = photo.height;
  const frameCanvas = document.createElement('canvas');
  frameCanvas.width = width;
  frameCanvas.height = height;
  const ctx = frameCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D is unavailable');

  const box = geometry.box;
  const strip = makeStrip(photo, geometry, box);
  const skin = sampleSkin(photo, {
    x: box.x + box.w * 0.18,
    y: box.y + box.h * 0.62,
  });
  const dark = `rgb(${mix(skin.r, 0.72, 34)}, ${mix(skin.g, 0.82, 18)}, ${mix(skin.b, 0.75, 22)})`;
  const teeth = `rgb(${clamp(skin.r + 44, 0, 255)}, ${clamp(skin.g + 40, 0, 255)}, ${clamp(skin.b + 34, 0, 255)})`;
  const eyelid = `rgb(${skin.r}, ${skin.g}, ${skin.b})`;
  const lash = `rgba(${mix(skin.r, 0.65, 40)}, ${mix(skin.g, 0.65, 32)}, ${mix(skin.b, 0.65, 30)}, 0.85)`;
  const maxOpen = Math.max(3, box.h * PUPPET.maxOpenRatio);
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;

  for (let i = 0; i < frames; i++) {
    if (signal && signal.aborted) throw new Error('Cancelled');
    const open = envelope[Math.min(envelope.length - 1, i)] || 0;
    const motion = puppetMotion(i, fps, open, box);
    const openPx = 1.5 + motion.open * maxOpen;

    ctx.save();
    ctx.translate(cx + motion.dx, cy + motion.dy);
    ctx.rotate(motion.rot);
    const scale = 1.025;
    ctx.scale(scale, scale);
    ctx.translate(-cx, -cy);
    ctx.drawImage(photo, 0, 0);

    // Mouth cavity + a thin upper-teeth strip. The lower lip comes from the
    // strip below, so the gap between them is the visible opening.
    const m = geometry.mouth;
    const rx = Math.max(4, m.w * 0.36);
    const ry = Math.max(1.6, openPx * 0.52);
    const my = geometry.lipY + openPx * 0.28;
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(m.x, my, rx, ry, 0, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = dark;
    ctx.fillRect(m.x - rx, my - ry, rx * 2, ry * 2);
    if (motion.open > 0.08) {
      ctx.fillStyle = teeth;
      const th = Math.max(1, ry * 0.34);
      ctx.beginPath();
      ctx.ellipse(m.x, my - ry * 0.72 + th * 0.4, rx * 0.82, th, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Slide the lower face/chin down. The feathered top edge hides the seam.
    const shift = openPx * 0.82;
    ctx.drawImage(
      strip.canvas,
      strip.x,
      strip.y + shift,
      strip.w,
      strip.h + openPx * 0.22
    );

    // Blink: a skin-coloured lid sweeps down over each eye.
    if (motion.blink > 0.01) {
      for (const eye of geometry.eyes) {
        const h = Math.max(1, (eye.h * 1.55) * motion.blink);
        ctx.beginPath();
        ctx.ellipse(eye.x, eye.y - eye.h * 0.38 + h * 0.5, eye.w * 0.58, h * 0.62, 0, 0, Math.PI * 2);
        ctx.fillStyle = eyelid;
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(eye.x - eye.w * 0.5, eye.y - eye.h * 0.38 + h * 0.5);
        ctx.quadraticCurveTo(eye.x, eye.y - eye.h * 0.08 + h * 0.5, eye.x + eye.w * 0.5, eye.y - eye.h * 0.38 + h * 0.5);
        ctx.strokeStyle = lash;
        ctx.lineWidth = Math.max(1, eye.h * 0.18);
        ctx.stroke();
      }
    }
    ctx.restore();

    const blob = await new Promise((resolve) => frameCanvas.toBlob(resolve, 'image/jpeg', jpegQuality));
    if (!blob) throw new Error('Could not encode a puppet frame');
    await onFrame(new Uint8Array(await blob.arrayBuffer()), i, frames);
    onProgress(i + 1, frames);
  }
  return frames;
}
