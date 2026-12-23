/**
 * Talking Photo - pure-logic and DSP tests (Node, no browser).
 *
 * Run: node scripts/test-lipsync.mjs
 */

import {
  WAV2LIP_AUDIO,
  hannWindow,
  preEmphasis,
  reflectPad,
  hzToMel,
  melToHz,
  melFilterbank,
  dftMagnitudes,
  melFrameCount,
  melSpectrogram,
  melChunkStarts,
  melChunk,
  resampleLinear,
  videoSeconds,
} from '../src/lipsync/mel.js';

import { pasteWeights, unsharpRgba, blendImageData, mouthMaskEllipse } from '../src/lipsync/face.js';
import { stripAlpha } from '../src/lipsync/puppet.js';
import { createResultStore, resultMetaText, uniqueZipNames } from '../src/lipsync/results.js';

let passed = 0;
let failed = 0;
const failures = [];

function check(name, ok, detail = '') {
  if (ok) {
    passed++;
  } else {
    failed++;
    failures.push(`${name}${detail ? ` - ${detail}` : ''}`);
  }
}

const near = (a, b, eps = 1e-4) => Math.abs(a - b) <= eps;

// --- Window / padding -------------------------------------------------------
{
  const w = hannWindow(800);
  check('hann length', w.length === 800);
  check('hann starts at 0', near(w[0], 0));
  check('hann periodic midpoint ~1', near(w[400], 1, 1e-9));
  check('hann sum ~ N/2', Math.abs(w.reduce((a, b) => a + b, 0) - 400) < 1e-6);
}

{
  const x = Float32Array.from([1, 2, 3, 4]);
  const p = reflectPad(x, 2);
  check('reflect pad length', p.length === 8);
  check(
    'reflect pad values match numpy',
    JSON.stringify([...p]) === JSON.stringify([3, 2, 1, 2, 3, 4, 3, 2]),
    JSON.stringify([...p])
  );
  check('reflect pad no-op', reflectPad(x, 0) === x);
}

{
  const x = Float32Array.from([1, 2, 3]);
  const y = preEmphasis(x, 0.97);
  check('preemphasis first sample kept', near(y[0], 1));
  check('preemphasis recursive', near(y[1], 2 - 0.97) && near(y[2], 3 - 0.97 * 2));
}

// --- Mel scale --------------------------------------------------------------
{
  check('mel 0 Hz is 0', near(hzToMel(0), 0));
  check('mel 1000 Hz is 15', near(hzToMel(1000), 15));
  check('mel roundtrip 440', near(melToHz(hzToMel(440)), 440, 1e-6));
  check('mel roundtrip 7600', near(melToHz(hzToMel(7600)), 7600, 1e-6));
}

{
  const fb = melFilterbank();
  check('filterbank rows', fb.nMels === 80);
  check('filterbank bins', fb.bins === 401);
  let anyNegative = false;
  let rowEnergy = 0;
  for (let i = 0; i < fb.data.length; i++) {
    if (fb.data[i] < 0) anyNegative = true;
    rowEnergy += fb.data[i];
  }
  check('filterbank non-negative', !anyNegative);
  check('filterbank has energy', rowEnergy > 0);
  // Band 0 must cover low frequencies, band 79 the top.
  let lowStart = -1;
  for (let k = 0; k < fb.bins; k++) if (fb.data[k] > 0) { lowStart = k; break; }
  check('low band starts below 100 Hz', lowStart >= 0 && lowStart * (16000 / 800) < 100, `start bin ${lowStart}`);
  const topRow = 79 * fb.bins;
  let topStart = -1;
  for (let k = 0; k < fb.bins; k++) if (fb.data[topRow + k] > 0) { topStart = k; break; }
  check('top band starts high', topStart * (16000 / 800) > 5000, `start bin ${topStart}`);
}

// --- FFT / Bluestein vs naive DFT -------------------------------------------
{
  const n = 800;
  const frame = new Float64Array(n);
  let seed = 1234567;
  for (let i = 0; i < n; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    frame[i] = (seed / 0xffffffff - 0.5) * 2 * (0.2 + 0.8 * Math.sin((i / n) * Math.PI));
  }
  const mags = dftMagnitudes(frame, n);
  check('dft magnitude bins', mags.length === 401);
  let worst = 0;
  for (const k of [0, 1, 7, 40, 100, 200, 399, 400]) {
    let re = 0;
    let im = 0;
    for (let t = 0; t < n; t++) {
      const a = (-2 * Math.PI * k * t) / n;
      re += frame[t] * Math.cos(a);
      im += frame[t] * Math.sin(a);
    }
    const ref = Math.hypot(re, im);
    worst = Math.max(worst, Math.abs(ref - mags[k]));
  }
  check('bluestein matches naive DFT', worst < 1e-6, `worst ${worst}`);
}

// --- Mel spectrogram vs a direct reference implementation --------------------
function naiveMel(pcm) {
  const cfg = WAV2LIP_AUDIO;
  const frames = melFrameCount(pcm.length);
  const data = new Float32Array(cfg.nMels * frames);
  const pre = preEmphasis(pcm);
  const padded = reflectPad(pre, cfg.nFft / 2);
  const win = hannWindow(cfg.win);
  const fb = melFilterbank();
  for (let t = 0; t < frames; t++) {
    const mags = new Float64Array(fb.bins);
    for (let k = 0; k < fb.bins; k++) {
      let re = 0;
      let im = 0;
      for (let i = 0; i < cfg.nFft; i++) {
        const v = padded[t * cfg.hop + i] * win[i];
        const a = (-2 * Math.PI * k * i) / cfg.nFft;
        re += v * Math.cos(a);
        im += v * Math.sin(a);
      }
      mags[k] = Math.hypot(re, im);
    }
    for (let m = 0; m < cfg.nMels; m++) {
      let energy = 0;
      for (let k = 0; k < fb.bins; k++) energy += fb.data[m * fb.bins + k] * mags[k];
      const db = 20 * Math.log10(Math.max(1e-5, energy));
      const s = db - cfg.refLevelDb;
      data[m * frames + t] = Math.min(4, Math.max(-4, 0.08 * s + 4));
    }
  }
  return { data, frames };
}

{
  const samples = 1600; // 0.1 s -> 9 frames
  const pcm = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    pcm[i] = 0.55 * Math.sin((2 * Math.PI * 440 * i) / 16000) + 0.2 * Math.sin((2 * Math.PI * 1200 * i) / 16000);
  }
  const fast = melSpectrogram(pcm);
  const ref = naiveMel(pcm);
  check('mel frame count', fast.frames === 9, `got ${fast.frames}`);
  check('mel size', fast.data.length === 80 * fast.frames);
  let worst = 0;
  for (let i = 0; i < fast.data.length; i++) worst = Math.max(worst, Math.abs(fast.data[i] - ref.data[i]));
  check('mel matches direct reference', worst < 1e-5, `worst ${worst}`);
  check('mel stays in [-4,4]', fast.data.every((v) => v >= -4 && v <= 4));
}

{
  const silence = new Float32Array(4000);
  const mel = melSpectrogram(silence);
  check('silence is floored', mel.data.every((v) => near(v, -4, 1e-6)));
}

// --- Chunking (must mirror the Wav2Lip inference loop) -----------------------
{
  check('frame count 5 s', melFrameCount(80000) === 401);
  check('frame count 10 s', melFrameCount(160000) === 801);
  const starts = melChunkStarts(801, 25);
  check('10 s chunk count', starts.length === 247, `got ${starts.length}`);
  check('10 s last chunk clamps', starts[starts.length - 1] === 801 - 16);
  check('chunks monotonically increase', starts.every((s, i) => i === 0 || s > starts[i - 1]));
  check('no chunk exceeds frame count', starts.every((s) => s + 16 <= 801));
  check('video seconds ~ audio seconds', Math.abs(videoSeconds(160000) - 9.88) < 1e-9);
  check('short audio still gets one chunk', melChunkStarts(10).length >= 1);
  check('zero frames -> no chunks', melChunkStarts(0).length === 0);
}

{
  const cfg = WAV2LIP_AUDIO;
  const data = new Float32Array(80 * 30);
  for (let m = 0; m < 80; m++) for (let t = 0; t < 30; t++) data[m * 30 + t] = m * 100 + t;
  const chunk = melChunk(data, 80, 30, 20, 16);
  check('chunk size', chunk.length === 80 * 16);
  check('chunk first value', chunk[0] === 20);
  check('chunk last row first value', chunk[79 * 16] === 7900 + 20);
  const padded = melChunk(data, 80, 5, 0, 16);
  check('short chunk clamps to last frame', padded[15] === 4);
}

// --- Resampling -------------------------------------------------------------
{
  const pcm = new Float32Array(44100);
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.sin((2 * Math.PI * 440 * i) / 44100);
  const out = resampleLinear(pcm, 44100, 16000);
  check('resample length', out.length === 16000);
  check('resample identity', resampleLinear(pcm, 44100, 44100) === pcm);
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  check('resample keeps amplitude', peak > 0.9 && peak <= 1.0001);
}

// --- Talking Photo compositing quality --------------------------------------
{
  const w = 100;
  const h = 100;
  const weights = pasteWeights(w, h);
  check('paste weights size', weights.length === w * h);
  // Upper face (eyes/brows/forehead) must stay 100% original.
  check('upper face weight is zero', weights[Math.floor(h * 0.3) * w + w / 2] === 0);
  check('top row weight is zero', weights[0 + w / 2] === 0);
  // Lower face centre is fully predicted, edges feather out.
  check('lower face centre weight ~1', near(weights[Math.floor(h * 0.8) * w + w / 2], 1, 1e-6));
  check('left edge feathers', weights[Math.floor(h * 0.8) * w] < 0.05);
  check('right edge feathers', weights[Math.floor(h * 0.8) * w + w - 1] < 0.05);
}

{
  const w = 5;
  const h = 5;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = 100;
    data[i * 4 + 1] = 100;
    data[i * 4 + 2] = 100;
    data[i * 4 + 3] = 255;
  }
  data[(2 * w + 2) * 4] = data[(2 * w + 2) * 4 + 1] = data[(2 * w + 2) * 4 + 2] = 200;
  unsharpRgba(data, w, h, 0.5);
  const center = data[(2 * w + 2) * 4];
  const neighbor = data[(2 * w + 1) * 4];
  check('unsharp boosts bright centre', center > 200, `center ${center}`);
  check('unsharp darkens neighbouring pixel', neighbor < 100, `neighbor ${neighbor}`);
  check('unsharp keeps alpha', data[(2 * w + 2) * 4 + 3] === 255);

  const flat = new Uint8ClampedArray(4 * 4 * 4).fill(120);
  for (let i = 0; i < 16; i++) flat[i * 4 + 3] = 255;
  unsharpRgba(flat, 4, 4, 0.5);
  check('unsharp leaves flat colour unchanged', flat[0] === 120 && flat[1] === 120 && flat[2] === 120);
}

{
  const dst = new Uint8ClampedArray([0, 0, 0, 255, 100, 100, 100, 255]);
  const src = new Uint8ClampedArray([200, 100, 50, 255, 0, 0, 0, 255]);
  blendImageData(dst, src, new Float32Array([0.5, 0]));
  check('blend uses weight', dst[0] === 100 && dst[1] === 50 && dst[2] === 25);
  check('blend zero weight keeps dst', dst[4] === 100 && dst[5] === 100 && dst[6] === 100);
}

// --- Puppet strip edge feathering --------------------------------------------
{
  const w = 100;
  const h = 80;
  const alpha = stripAlpha(w, h);
  check('strip alpha size', alpha.length === w * h);
  // Top row and bottom row must be fully transparent (feathered edges).
  check('strip top row is transparent', near(alpha[0 * w + 50], 0, 1e-6));
  check('strip bottom row is transparent', near(alpha[(h - 1) * w + 50], 0, 1e-6));
  check('strip left col is transparent', near(alpha[40 * w + 0], 0, 1e-6));
  check('strip right col is transparent', near(alpha[40 * w + w - 1], 0, 1e-6));
  // Centre is fully opaque.
  check('strip centre is opaque', near(alpha[40 * w + 50], 1, 1e-6));
  // Alpha ramps monotonically from top edge to centre (no straight line seam).
  let increasing = true;
  for (let y = 1; y < 10; y++) {
    if (alpha[y * w + 50] < alpha[(y - 1) * w + 50]) increasing = false;
  }
  check('strip alpha increases from top edge', increasing);
}

// --- Neural tight mouth mask ------------------------------------------------
{
  const w = 100;
  const h = 100;
  const mask = mouthMaskEllipse(w, h);
  check('mouth mask size', mask.length === w * h);
  // Centre of ellipse is at cy=0.65 (y=65), cx=0.5 (x=50).
  check('mouth mask centre is opaque', near(mask[65 * w + 50], 1, 1e-6));
  check('mouth mask corners are zero', near(mask[0], 0, 1e-6));
  check('mouth mask edges are zero', near(mask[0 * w + 0], 0, 1e-6) && near(mask[(h - 1) * w + (w - 1)], 0, 1e-6));
  // No part of the mask exceeds 1.
  let max = 0;
  for (let i = 0; i < mask.length; i++) max = Math.max(max, mask[i]);
  check('mouth mask max is 1', near(max, 1, 1e-6));
}

// --- Talking Photo result store ---------------------------------------------
{
  let urls = 0;
  const revoked = [];
  const fixed = new Date('2026-12-22T10:11:12.000Z');
  const store = createResultStore({
    createUrl: () => `blob:test/${++urls}`,
    revokeUrl: (u) => revoked.push(u),
    now: () => fixed,
  });
  const a = store.add({ size: 1000, type: 'video/mp4' }, { fps: 25, durationSec: 2, width: 640, height: 480 });
  const b = store.add({ size: 2000, type: 'video/mp4' }, { fps: 25, durationSec: 3, width: 640, height: 480, trimmed: true, cap: 10 });
  check('store adds results', store.size === 2);
  check('store names unique in same second', a.name !== b.name && a.name.endsWith('.mp4') && b.name.includes('-2.mp4'), `${a.name} / ${b.name}`);
  check('newest result becomes active', store.active().id === b.id);
  check('store setActive switches preview', store.setActive(a.id).id === a.id && store.activeId === a.id);
  check('store setActive rejects unknown', store.setActive(999) === null && store.activeId === a.id);
  const meta = resultMetaText(b, (s) => `${s}s`, (n) => `${n}B`);
  check('result meta text', meta === '3s · 2000B · 640×480 · 25 fps · trimmed to 10s', meta);
  store.remove(a.id);
  check('removing active selects remaining and revokes url', store.active().id === b.id && revoked.includes(a.url) && store.size === 1);
  store.clear();
  check('clear revokes remaining urls and empties store', store.size === 0 && store.active() === null && revoked.includes(b.url));
}

{
  const named = uniqueZipNames([
    { name: 'a.mp4', blob: 1 },
    { name: 'a.mp4', blob: 2 },
    { name: 'b.mp4', blob: 3 },
  ]);
  check('zip names deduplicated', named[0].name === 'a.mp4' && named[1].name === 'a (2).mp4' && named[2].name === 'b.mp4');
}

// --- Result -----------------------------------------------------------------
console.log('');
if (failed) {
  console.log(`Lipsync tests: ${passed} passed, ${failed} failed`);
  for (const f of failures) console.log(`  ✗ ${f}`);
  process.exit(1);
} else {
  console.log(`Lipsync tests: ${passed} passed, 0 failed`);
}
