/**
 * Talking Photo - Wav2Lip audio front-end (pure DSP, no DOM).
 *
 * Wav2Lip conditions on the exact mel spectrogram Wav2Lip's `audio.py` builds
 * for its training data: 16 kHz mono, pre-emphasis 0.97, 800-sample Hann frames
 * every 200 samples, 80 Slaney-normalised mel bands from 55-7600 Hz, then
 * dB -> (-100..0) -> clipped to (-4..4). The checkpoint is sensitive to this
 * conditioning, so the numbers here are not "roughly right": they are ported
 * from librosa + the Wav2Lip hyper-parameters.
 *
 * librosa uses an 800-point FFT (not a power of two). A 1024-point FFT would
 * change the mel integration, so this module uses Bluestein's chirp-z
 * transform on top of a radix-2 FFT to compute the exact 800-point DFT while
 * keeping the cost at O(N log N).
 */

export const WAV2LIP_AUDIO = Object.freeze({
  sampleRate: 16000,
  nFft: 800,
  hop: 200,
  win: 800,
  nMels: 80,
  fmin: 55,
  fmax: 7600,
  preemphasis: 0.97,
  refLevelDb: 20,
  minLevelDb: -100,
  maxAbs: 4,
  melStep: 16,
  fps: 25,
});

const MIN_LEVEL = Math.pow(10, WAV2LIP_AUDIO.minLevelDb / 20); // 1e-5, same as audio.py

/** Periodic Hann window (`scipy.signal.get_window('hann', n, fftbins=True)`). */
export function hannWindow(n) {
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return out;
}

/** Wav2Lip audio.py preEmphasis(): y[n] = x[n] - k * x[n-1]. */
export function preEmphasis(pcm, k = WAV2LIP_AUDIO.preemphasis) {
  const out = new Float32Array(pcm.length);
  if (!pcm.length) return out;
  out[0] = pcm[0];
  for (let i = 1; i < pcm.length; i++) out[i] = pcm[i] - k * pcm[i - 1];
  return out;
}

/** numpy.pad(..., mode='reflect') for a 1-D signal (pad must stay < length). */
export function reflectPad(pcm, pad) {
  const n = pcm.length;
  if (pad <= 0) return pcm;
  if (n < 2) return pcm;
  const p = Math.min(pad, n - 1);
  const out = new Float32Array(n + p * 2);
  for (let i = 0; i < p; i++) out[i] = pcm[p - i];
  out.set(pcm, p);
  for (let i = 0; i < p; i++) out[p + n + i] = pcm[n - 2 - i];
  return out;
}

/** Hz -> Slaney mel (librosa hz_to_mel(htk=False)). */
export function hzToMel(f) {
  const fSp = 200 / 3;
  const minLogHz = 1000;
  const minLogMel = 15;
  const logStep = Math.log(6.4) / 27;
  if (f < minLogHz) return f / fSp;
  return minLogMel + Math.log(f / minLogHz) / logStep;
}

/** Slaney mel -> Hz (librosa mel_to_hz(htk=False)). */
export function melToHz(m) {
  const fSp = 200 / 3;
  const minLogHz = 1000;
  const minLogMel = 15;
  const logStep = Math.log(6.4) / 27;
  if (m < minLogMel) return m * fSp;
  return minLogHz * Math.exp(logStep * (m - minLogMel));
}

/**
 * librosa.filters.mel(sr, n_fft, n_mels=80, fmin=55, fmax=7600)
 * with htk=False and norm='slaney'. Returns a row-major 80 x 401 matrix.
 */
export function melFilterbank(cfg = WAV2LIP_AUDIO) {
  const bins = cfg.nFft / 2 + 1;
  const mMin = hzToMel(cfg.fmin);
  const mMax = hzToMel(cfg.fmax);
  const points = new Float64Array(cfg.nMels + 2);
  for (let i = 0; i < points.length; i++) {
    points[i] = melToHz(mMin + ((mMax - mMin) * i) / (cfg.nMels + 1));
  }
  const freqs = new Float64Array(bins);
  for (let k = 0; k < bins; k++) freqs[k] = (k * cfg.sampleRate) / cfg.nFft;

  const out = new Float32Array(cfg.nMels * bins);
  for (let m = 0; m < cfg.nMels; m++) {
    const lo = points[m];
    const center = points[m + 1];
    const hi = points[m + 2];
    const scale = 2 / (hi - lo); // librosa norm='slaney'
    for (let k = 0; k < bins; k++) {
      const f = freqs[k];
      let w = 0;
      if (f >= lo && f <= center && center > lo) w = (f - lo) / (center - lo);
      else if (f > center && f <= hi && hi > center) w = (hi - f) / (hi - center);
      if (w > 0) out[m * bins + k] = w * scale;
    }
  }
  return { data: out, bins, nMels: cfg.nMels };
}

let _basis = null;
function basis() {
  if (!_basis) _basis = melFilterbank();
  return _basis;
}

function nextPow2(n) {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

/** In-place iterative radix-2 FFT. `re`/`im` length must be a power of two. */
export function fftComplex(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let j = 0; j < half; j++) {
        const ur = re[i + j];
        const ui = im[i + j];
        const vr = re[i + j + half] * cr - im[i + j + half] * ci;
        const vi = re[i + j + half] * ci + im[i + j + half] * cr;
        re[i + j] = ur + vr;
        im[i + j] = ui + vi;
        re[i + j + half] = ur - vr;
        im[i + j + half] = ui - vi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

export function ifftComplex(re, im) {
  for (let i = 0; i < im.length; i++) im[i] = -im[i];
  fftComplex(re, im);
  const n = re.length;
  for (let i = 0; i < n; i++) {
    re[i] /= n;
    im[i] = -im[i] / n;
  }
}

const bluesteinCache = new Map();

/** Precompute the chirp and the FFT of the convolution kernel for size N. */
function bluesteinPlan(n) {
  if (bluesteinCache.has(n)) return bluesteinCache.get(n);
  const m = nextPow2(2 * n - 1);
  const chirpRe = new Float64Array(n);
  const chirpIm = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const phase = (Math.PI * ((i * i) % (2 * n))) / n;
    chirpRe[i] = Math.cos(phase);
    chirpIm[i] = -Math.sin(phase);
  }
  const bRe = new Float64Array(m);
  const bIm = new Float64Array(m);
  bRe[0] = 1;
  for (let i = 1; i < n; i++) {
    const phase = (Math.PI * ((i * i) % (2 * n))) / n;
    const r = Math.cos(phase);
    const s = Math.sin(phase);
    bRe[i] = r;
    bIm[i] = s;
    bRe[m - i] = r;
    bIm[m - i] = s;
  }
  fftComplex(bRe, bIm);
  const plan = { n, m, chirpRe, chirpIm, bRe, bIm };
  bluesteinCache.set(n, plan);
  return plan;
}

/**
 * Exact complex DFT magnitudes of one real frame at `n` points, using
 * Bluestein's algorithm. Returns bins 0..n/2 (inclusive), like np.fft.rfft.
 */
export function dftMagnitudes(frame, n = frame.length) {
  const plan = bluesteinPlan(n);
  const { m, chirpRe, chirpIm, bRe, bIm } = plan;
  const aRe = new Float64Array(m);
  const aIm = new Float64Array(m);
  for (let i = 0; i < n; i++) {
    const v = frame[i];
    aRe[i] = v * chirpRe[i];
    aIm[i] = v * chirpIm[i];
  }
  fftComplex(aRe, aIm);
  for (let i = 0; i < m; i++) {
    const r = aRe[i] * bRe[i] - aIm[i] * bIm[i];
    const im = aRe[i] * bIm[i] + aIm[i] * bRe[i];
    aRe[i] = r;
    aIm[i] = im;
  }
  ifftComplex(aRe, aIm);

  const bins = n / 2 + 1;
  const out = new Float64Array(bins);
  for (let k = 0; k < bins; k++) {
    const r = aRe[k] * chirpRe[k] - aIm[k] * chirpIm[k];
    const im = aRe[k] * chirpIm[k] + aIm[k] * chirpRe[k];
    out[k] = Math.hypot(r, im);
  }
  return out;
}

/** Number of STFT frames Wav2Lip's (centred) librosa.stft produces. */
export function melFrameCount(samples, cfg = WAV2LIP_AUDIO) {
  if (samples <= 0) return 0;
  return 1 + Math.floor(samples / cfg.hop);
}

/**
 * Wav2Lip mel spectrogram. Returns row-major [nMels][frames] in [-4, 4].
 *
 * @param {Float32Array|Float64Array} pcm - 16 kHz mono samples
 * @returns {{data: Float32Array, frames: number, nMels: number}}
 */
export function melSpectrogram(pcm, cfg = WAV2LIP_AUDIO) {
  const frames = melFrameCount(pcm.length, cfg);
  const nMels = cfg.nMels;
  const data = new Float32Array(nMels * frames);
  if (!frames) return { data, frames: 0, nMels };

  const emphasized = preEmphasis(pcm, cfg.preemphasis);
  const padded = reflectPad(emphasized, cfg.nFft / 2);
  const window = hannWindow(cfg.win);
  const { data: fb, bins } = basis();

  const frame = new Float64Array(cfg.nFft);
  for (let t = 0; t < frames; t++) {
    const offset = t * cfg.hop;
    frame.fill(0);
    for (let i = 0; i < cfg.win; i++) frame[i] = padded[offset + i] * window[i];
    const mags = dftMagnitudes(frame, cfg.nFft);
    for (let m = 0; m < nMels; m++) {
      let energy = 0;
      const row = m * bins;
      for (let k = 0; k < bins; k++) {
        const w = fb[row + k];
        if (w) energy += w * mags[k];
      }
      const db = 20 * Math.log10(Math.max(MIN_LEVEL, energy));
      const s = db - cfg.refLevelDb;
      const norm = 0.08 * s + cfg.maxAbs; // 8 * ((s+100)/100) - 4
      data[m * frames + t] = norm < -cfg.maxAbs ? -cfg.maxAbs : norm > cfg.maxAbs ? cfg.maxAbs : norm;
    }
  }
  return { data, frames, nMels };
}

/**
 * Start frame for every mel chunk, mirroring the Wav2Lip inference loop:
 * one chunk per output frame, stepping 80/fps mel frames, last chunk clamped to
 * the end and then the loop stops. The extra final chunk is intentional.
 */
export function melChunkStarts(frames, fps = WAV2LIP_AUDIO.fps, step = WAV2LIP_AUDIO.melStep) {
  if (frames <= 0) return [];
  const stride = WAV2LIP_AUDIO.nMels / fps;
  const starts = [];
  for (let i = 0; ; i++) {
    const start = Math.floor(i * stride);
    if (start + step > frames) {
      starts.push(Math.max(0, frames - step));
      break;
    }
    starts.push(start);
    if (starts.length > 200000) break; // pathological guard
  }
  return starts;
}

/** One 80 x step chunk, edge-padded when the audio is shorter than one chunk. */
export function melChunk(data, nMels, frames, start, step = WAV2LIP_AUDIO.melStep) {
  const out = new Float32Array(nMels * step);
  if (!frames) return out;
  for (let m = 0; m < nMels; m++) {
    const row = m * frames;
    for (let t = 0; t < step; t++) {
      const src = Math.min(frames - 1, Math.max(0, start + t));
      out[m * step + t] = data[row + src];
    }
  }
  return out;
}

/** Linear resampler used when OfflineAudioContext is unavailable. */
export function resampleLinear(pcm, from, to) {
  if (!pcm.length || from === to) return pcm;
  const ratio = to / from;
  const len = Math.max(1, Math.round(pcm.length * ratio));
  const out = new Float32Array(len);
  const last = pcm.length - 1;
  for (let i = 0; i < len; i++) {
    const pos = i / ratio;
    const i0 = Math.min(last, Math.floor(pos));
    const frac = pos - i0;
    const a = pcm[i0];
    const b = pcm[Math.min(last, i0 + 1)];
    out[i] = a + (b - a) * frac;
  }
  return out;
}

/** Duration of the video Wav2Lip will produce for a PCM buffer. */
export function videoSeconds(pcmSamples, fps = WAV2LIP_AUDIO.fps, cfg = WAV2LIP_AUDIO) {
  const frames = melFrameCount(pcmSamples, cfg);
  return melChunkStarts(frames, fps).length / fps;
}
