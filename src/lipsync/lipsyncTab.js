/**
 * Speech tab - Talking Photo mode.
 *
 * Photo -> face mesh (MediaPipe) -> Wav2Lip crop -> worker inference -> JPEG
 * frames -> MP4. Everything runs on the device; the only network traffic is the
 * one-time checkpoint download from Hugging Face.
 *
 * The UI is deliberately separate from the voice UI: the same tab, two modes.
 * The voice clip list is passed in as `getClips()` so a generated sentence can
 * become the soundtrack with one click.
 */

import { formatBytes } from '../audio/waveform.js';
import { escapeHtml } from '../tts/text.js';
import JSZip from 'jszip';
import { WAV2LIP_AUDIO, resampleLinear } from './mel.js';
import { createResultStore, resultMetaText, uniqueZipNames } from './results.js';
import {
  faceBoxFromLandmarks,
  pickLargestFace,
  cropFaceImageData,
  faceTensorFromImageData,
  pastePrediction,
  canvasToJpeg,
  loadPhotoCanvas,
  getFaceLandmarker,
  detectFaces,
} from './face.js';
import {
  MODEL_SPECS,
  ensureModel,
  isModelStored,
  deleteModel,
  modelsBytes,
  storageEstimate,
} from './models.js';
import { muxTalkingVideo } from './encode.js';
import { renderPuppetFrames, puppetGeometry, PUPPET } from './puppet.js';
import { prepareTaskNotify, notifyTaskDone } from '../utils/notify.js';

const $ = (id) => document.getElementById(id);

const LICENSE_KEY = 'fileforge-lipsync-license-v1';
const MAX_NEURAL_SECONDS = 10;
const MAX_PUPPET_SECONDS = 30;
const MAX_PHOTO_SIDE = 1280;
const CONFIRM_TIMEOUT = 5000;

const state = {
  mode: 'voice',
  tier: 'neural',
  fps: 25,
  licenseOk: false,
  photo: null, // { canvas, box, face }
  clipId: null,
  audioFile: null,
  busy: false,
  cancelled: false,
  runId: 0,
  worker: null,
  workerLoaded: false,
  pending: null,
  frameChain: Promise.resolve(),
  frames: [],
  pcm: null,
  frameSize: { w: 0, h: 0 },
  abort: null,
  startedAt: 0,
  eta: '',
  rendered: 0,
  resultConfirm: { kind: null, id: null },
  resultTimer: null,
};

/** Generated videos for this session (preview list, download all, clear all). */
const resultStore = createResultStore();

let getClips = () => [];
let toastTimer = null;

function toast(msg) {
  let el = $('app-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'app-toast';
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function fmtDuration(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)}s`;
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.round(s - m * 60)).padStart(2, '0')}`;
}

function setStatus(text, tone = '') {
  const el = $('lipsync-status');
  if (!el) return;
  el.textContent = text || '';
  el.classList.toggle('error', tone === 'error');
  el.classList.toggle('success', tone === 'success');
}

function showProgress(label, fraction) {
  const wrap = $('lipsync-progress-wrap');
  if (!wrap) return;
  wrap.classList.remove('hidden');
  const bar = $('lipsync-progress-bar');
  if (bar) bar.style.width = `${Math.max(0, Math.min(1, fraction || 0)) * 100}%`;
  const text = $('lipsync-progress-text');
  if (text) text.textContent = label || '';
}

function hideProgress() {
  const wrap = $('lipsync-progress-wrap');
  if (wrap) wrap.classList.add('hidden');
}

function fail(err) {
  const msg = String((err && err.message) || err || 'Something went wrong');
  setStatus(msg, 'error');
  toast(msg);
  console.warn('[lipsync]', err);
}

// ---------------------------------------------------------------------------
// Mode switch
// ---------------------------------------------------------------------------

export function setSpeechMode(mode) {
  const next = mode === 'photo' ? 'photo' : 'voice';
  state.mode = next;
  const voiceBtn = $('speech-mode-voice');
  const photoBtn = $('speech-mode-photo');
  voiceBtn && voiceBtn.classList.toggle('active', next === 'voice');
  photoBtn && photoBtn.classList.toggle('active', next === 'photo');
  voiceBtn && voiceBtn.setAttribute('aria-selected', String(next === 'voice'));
  photoBtn && photoBtn.setAttribute('aria-selected', String(next === 'photo'));
  $('speech-voice-panel') && $('speech-voice-panel').classList.toggle('hidden', next !== 'voice');
  $('speech-photo-panel') && $('speech-photo-panel').classList.toggle('hidden', next !== 'photo');
  if (next === 'photo') {
    refreshClips();
    updateModelStatus();
    updateCapNote();
  }
}

// ---------------------------------------------------------------------------
// Soundtrack
// ---------------------------------------------------------------------------

function refreshClips() {
  const sel = $('lipsync-clip');
  if (!sel) return;
  const clips = getClips() || [];
  const prev = state.clipId;
  const opts = clips.map(
    (c) => `<option value="${c.id}">${escapeHtml(c.name)} · ${fmtDuration(c.seconds)}</option>`
  );
  if (state.audioFile) {
    opts.unshift(`<option value="__file__">📁 ${escapeHtml(state.audioFile.name)}</option>`);
  }
  if (!opts.length) opts.push('<option value="">No clips yet — upload audio or use Voice mode</option>');
  sel.innerHTML = opts.join('');

  if (state.audioFile) {
    sel.value = '__file__';
  } else if (clips.some((c) => String(c.id) === String(prev))) {
    sel.value = String(prev);
  } else if (clips.length) {
    state.clipId = clips[0].id;
    sel.value = String(clips[0].id);
    setAudioNote('');
  } else {
    state.clipId = null;
  }
  updateGenerateState();
}

function setAudioNote(text) {
  const el = $('lipsync-audio-note');
  if (el) el.textContent = text || '';
}

function currentAudio() {
  if (state.audioFile) return { blob: state.audioFile, name: state.audioFile.name, seconds: 0 };
  const clip = (getClips() || []).find((c) => String(c.id) === String(state.clipId));
  return clip ? { blob: clip.blob, name: clip.name, seconds: clip.seconds } : null;
}

function audioSeconds() {
  const audio = currentAudio();
  if (!audio) return 0;
  if (audio.seconds) return audio.seconds;
  return 0;
}

/** Use a clip from the voice list as the soundtrack and open photo mode. */
export function useSpeechClip(clip) {
  if (!clip) return;
  state.audioFile = null;
  state.clipId = clip.id;
  setSpeechMode('photo');
  refreshClips();
  const sel = $('lipsync-clip');
  if (sel) sel.value = String(clip.id);
  setAudioNote(`Soundtrack: ${clip.name} (${fmtDuration(clip.seconds)})`);
  $('speech-photo-panel') && $('speech-photo-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  setStatus('Add a face photo to animate.', '');
}

// ---------------------------------------------------------------------------
// Photo
// ---------------------------------------------------------------------------

function drawPhotoPreview() {
  const canvas = $('lipsync-preview');
  if (!canvas || !state.photo) return;
  const src = state.photo.canvas;
  const scale = Math.min(1, 720 / Math.max(src.width, src.height));
  const w = Math.max(1, Math.round(src.width * scale));
  const h = Math.max(1, Math.round(src.height * scale));
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(src, 0, 0, w, h);

  const box = state.photo.box;
  if (box) {
    const s = w / src.width;
    ctx.strokeStyle = 'rgba(124, 242, 181, 0.95)';
    ctx.lineWidth = Math.max(2, w / 260);
    ctx.strokeRect(box.x * s, box.y * s, box.w * s, box.h * s);
    ctx.fillStyle = 'rgba(10, 20, 16, 0.72)';
    ctx.fillRect(box.x * s, Math.max(0, box.y * s - 22), 76, 22);
    ctx.fillStyle = '#9cf2c4';
    ctx.font = '600 13px system-ui, sans-serif';
    ctx.fillText('face', box.x * s + 7, Math.max(15, box.y * s - 7));
  }
  canvas.classList.remove('hidden');
  $('lipsync-replace') && $('lipsync-replace').classList.remove('hidden');
  $('lipsync-clear-photo') && $('lipsync-clear-photo').classList.remove('hidden');
  $('lipsync-photo-empty') && $('lipsync-photo-empty').classList.add('hidden');
}

function clearPhoto() {
  state.photo = null;
  const canvas = $('lipsync-preview');
  if (canvas) {
    canvas.classList.add('hidden');
    canvas.width = canvas.height = 1;
  }
  const note = $('lipsync-face-note');
  if (note) {
    note.textContent = 'No photo';
    note.classList.remove('success');
  }
  $('lipsync-replace') && $('lipsync-replace').classList.add('hidden');
  $('lipsync-clear-photo') && $('lipsync-clear-photo').classList.add('hidden');
  $('lipsync-photo-empty') && $('lipsync-photo-empty').classList.remove('hidden');
  updateGenerateState();
}

async function setPhotoFile(file) {
  if (!file) return;
  setStatus('Looking for a face…');
  try {
    const canvas = await loadPhotoCanvas(file, { maxSide: MAX_PHOTO_SIDE });
    state.photo = { canvas, box: null, face: null };
    drawPhotoPreview();
    const note = $('lipsync-face-note');
    const lm = await getFaceLandmarker((loaded, total) => {
      const pct = total ? Math.round((loaded / total) * 100) : 0;
      showProgress(`Loading face model… ${pct}%`, total ? loaded / total : 0);
    });
    hideProgress();
    const faces = detectFaces(lm, canvas)
      .map((f) => ({ ...f, box: faceBoxFromLandmarks(f.landmarks, canvas.width, canvas.height) }))
      .filter((f) => f.box);
    const best = pickLargestFace(faces);
    if (!best) {
      note && (note.textContent = 'No face found');
      note && note.classList.remove('success');
      drawPhotoPreview();
      setStatus('No face found. Use a clear, front-facing photo with the whole head visible.', 'error');
      updateGenerateState();
      return;
    }
    state.photo.face = best;
    state.photo.box = best.box;
    state.photo.geometry = puppetGeometry(best.landmarks, canvas.width, canvas.height, best.box);
    drawPhotoPreview();
    if (note) {
      note.textContent = `Face found · ${canvas.width}×${canvas.height}`;
      note.classList.add('success');
    }
    setStatus('Face ready. Pick a soundtrack and generate.', 'success');
    updateGenerateState();
  } catch (err) {
    fail(err);
  }
}

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

function capSeconds() {
  return state.tier === 'puppet' ? MAX_PUPPET_SECONDS : MAX_NEURAL_SECONDS;
}

function updateCapNote() {
  const note = $('lipsync-cap-note');
  if (!note) return;
  note.textContent =
    state.tier === 'puppet'
      ? `Puppet clips can run up to ${MAX_PUPPET_SECONDS} s.`
      : `Neural clips are capped at ${MAX_NEURAL_SECONDS} s for speed. Longer audio is trimmed.`;
}

function updateGenerateState() {
  const btn = $('lipsync-generate');
  if (!btn) return;
  const audio = currentAudio();
  const ready = !!(state.photo && state.photo.box && audio) && !state.busy;
  btn.disabled = !ready;
  btn.title = !state.photo
    ? 'Add a face photo first'
    : !audio
      ? 'Pick a soundtrack first'
      : state.busy
        ? 'One video at a time'
        : '';
}

function syncLicense() {
  const box = $('lipsync-license');
  state.licenseOk = localStorage.getItem(LICENSE_KEY) === '1';
  if (box) box.checked = state.licenseOk;
  const wrap = $('lipsync-license-box');
  if (wrap) wrap.classList.toggle('hidden', state.tier !== 'neural');
}

// ---------------------------------------------------------------------------
// Audio decoding
// ---------------------------------------------------------------------------

async function decodeTo16k(blob) {
  const raw = await blob.arrayBuffer();
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) throw new Error('This browser cannot decode audio');
  const ctx = new AC();
  let decoded;
  try {
    decoded = await ctx.decodeAudioData(raw.slice(0));
  } finally {
    if (ctx.close) await ctx.close();
  }
  const channels = decoded.numberOfChannels || 1;
  const len = decoded.length;
  const mono = new Float32Array(len);
  for (let c = 0; c < channels; c++) {
    const data = decoded.getChannelData(c);
    for (let i = 0; i < len; i++) mono[i] += data[i] / channels;
  }
  const target = WAV2LIP_AUDIO.sampleRate;
  if (decoded.sampleRate === target) return mono;
  if (typeof OfflineAudioContext === 'function') {
    const outLen = Math.max(1, Math.round((len * target) / decoded.sampleRate));
    const oc = new OfflineAudioContext(1, outLen, target);
    const buffer = oc.createBuffer(1, len, decoded.sampleRate);
    buffer.copyToChannel(mono, 0);
    const src = oc.createBufferSource();
    src.buffer = buffer;
    src.connect(oc.destination);
    src.start();
    const rendered = await oc.startRendering();
    return rendered.getChannelData(0).slice();
  }
  return resampleLinear(mono, decoded.sampleRate, target);
}

// ---------------------------------------------------------------------------
// Worker bridge
// ---------------------------------------------------------------------------

function attachWorker(worker) {
  worker.onmessage = (event) => {
    const msg = event.data || {};
    const pending = state.pending;
    if (!pending || (msg.runId && msg.runId !== pending.runId)) {
      if (msg.type === 'error' && !pending) fail(msg.message);
      return;
    }
    if (msg.type === 'meta') {
      pending.total = msg.total;
      state.startedAt = performance.now();
      setStatus(`Generating ${msg.total} frames…`);
      showProgress(`Frame 0 / ${msg.total}`, 0.08);
      return;
    }
    if (msg.type === 'frame') {
      const pred = new Float32Array(msg.pred);
      const index = msg.index;
      state.frameChain = state.frameChain
        .then(() => processFrame(pred, index))
        .catch((err) => {
          pending.reject(err);
        });
      return;
    }
    if (msg.type === 'progress') {
      // Legacy worker progress (kept harmless): the main thread now reports
      // render progress as it encodes each frame.
      return;
    }
    if (msg.type === 'done') {
      state.frameChain.then(() => pending.resolve({ frames: pending.done })).catch((err) => pending.reject(err));
      return;
    }
    if (msg.type === 'cancelled') {
      pending.reject(new Error('Cancelled'));
      return;
    }
    if (msg.type === 'error') {
      pending.reject(new Error(msg.message || 'Video generation failed'));
    }
  };
  worker.onerror = (event) => {
    const message = (event && event.message) || 'The video engine crashed';
    if (state.pending) state.pending.reject(new Error(message));
    try {
      worker.terminate();
    } catch {
      /* ignore */
    }
    if (state.worker === worker) {
      state.worker = null;
      state.workerLoaded = false;
    }
    fail(message);
  };
}

function ensureWorker() {
  if (state.worker) return state.worker;
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  attachWorker(worker);
  state.worker = worker;
  state.workerLoaded = false;
  return worker;
}

function loadWorkerModel(buffer) {
  const worker = ensureWorker();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Loading Wav2Lip timed out')), 120000);
    const onMessage = (event) => {
      const msg = event.data || {};
      if (msg.type === 'loaded') {
        clearTimeout(timer);
        worker.removeEventListener('message', onMessage);
        state.workerLoaded = true;
        resolve();
      } else if (msg.type === 'error') {
        clearTimeout(timer);
        worker.removeEventListener('message', onMessage);
        reject(new Error(msg.message || 'Could not load Wav2Lip'));
      }
    };
    worker.addEventListener('message', onMessage);
    worker.postMessage({ type: 'load', model: buffer }, [buffer]);
  });
}

async function processFrame(pred, index) {
  if (state.cancelled) return;
  const photo = state.photo;
  if (!photo) return;

  let frameCanvas = state.frameSize.canvas;
  if (!frameCanvas || frameCanvas.width !== photo.canvas.width || frameCanvas.height !== photo.canvas.height) {
    frameCanvas = document.createElement('canvas');
    frameCanvas.width = photo.canvas.width;
    frameCanvas.height = photo.canvas.height;
    state.frameSize = { canvas: frameCanvas, w: frameCanvas.width, h: frameCanvas.height };
  }
  const ctx = frameCanvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(photo.canvas, 0, 0);
  pastePrediction(ctx, pred, photo.box, { tightMouth: true });
  const jpeg = await canvasToJpeg(frameCanvas, 0.95);
  state.frames[index] = jpeg;
  state.rendered += 1;
  const total = state.pending ? state.pending.total : 0;
  if (total) {
    const elapsed = (performance.now() - state.startedAt) / 1000;
    const left = state.rendered ? Math.max(0, (elapsed / state.rendered) * (total - state.rendered)) : 0;
    showProgress(
      `Rendering frame ${state.rendered} / ${total}${left ? ` · ~${Math.ceil(left)}s left` : ''}`,
      0.08 + (state.rendered / total) * 0.78
    );
  }
}

// ---------------------------------------------------------------------------
// Generation
// ---------------------------------------------------------------------------

function cancelResultConfirm() {
  if (state.resultTimer) clearTimeout(state.resultTimer);
  state.resultTimer = null;
  state.resultConfirm = { kind: null, id: null };
}

/** Two-step delete shared by one video and "Clear all" (same pattern as Audio). */
function armResultDelete(kind, id = null) {
  const armed = state.resultConfirm.kind === kind && state.resultConfirm.id === id;
  cancelResultConfirm();
  if (armed) {
    if (kind === 'results-all') resultStore.clear();
    else resultStore.remove(id);
    renderResults();
    return;
  }
  state.resultConfirm = { kind, id };
  renderResults();
  state.resultTimer = setTimeout(() => {
    state.resultConfirm = { kind: null, id: null };
    state.resultTimer = null;
    renderResults();
  }, CONFIRM_TIMEOUT);
}

function triggerDownload(url, name) {
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Render the current result list + load the active result into the preview. */
function renderResults() {
  const card = $('lipsync-result-card');
  const count = $('lipsync-result-count');
  const list = $('lipsync-result-list');
  const video = $('lipsync-video');
  const nameEl = $('lipsync-result-name');
  const meta = $('lipsync-result-meta');
  const dlAll = $('lipsync-download-all');
  const clearBtn = $('lipsync-clear-results');
  if (!card) return;
  const items = resultStore.items;
  const active = resultStore.active();
  if (count) count.textContent = String(items.length);
  if (dlAll) {
    dlAll.disabled = !items.length;
    dlAll.textContent = items.length > 1 ? `⬇ Download all (${items.length})` : '⬇ Download all';
  }
  if (clearBtn) {
    const armed = state.resultConfirm.kind === 'results-all';
    clearBtn.classList.toggle('armed', armed);
    clearBtn.textContent = armed ? '✓ Confirm clear all' : 'Clear all';
    clearBtn.disabled = !items.length;
    clearBtn.title = armed ? 'Click again to remove every generated video' : 'Remove every generated video';
  }
  if (!items.length) {
    card.classList.add('hidden');
    if (video) {
      video.pause();
      video.removeAttribute('src');
      delete video.dataset.id;
      try {
        video.load();
      } catch {
        /* ignore */
      }
    }
    if (list) list.innerHTML = '';
    if (nameEl) nameEl.textContent = '';
    if (meta) meta.textContent = '';
    return;
  }

  card.classList.remove('hidden');
  if (active && video) {
    if (video.dataset.id !== String(active.id)) {
      video.pause();
      video.src = active.url;
      video.dataset.id = String(active.id);
      try {
        video.load();
      } catch {
        /* ignore */
      }
    }
    if (nameEl) nameEl.textContent = active.name;
    if (meta) meta.textContent = resultMetaText(active, fmtDuration, formatBytes);
  }
  if (!list) return;
  list.innerHTML = items
    .map((r) => {
      const isActive = active && r.id === active.id;
      const armed = state.resultConfirm.kind === 'result' && state.resultConfirm.id === r.id;
      const itemMeta = resultMetaText(r, fmtDuration, formatBytes);
      return `<div class="audio-result${isActive ? ' active' : ''}${armed ? ' armed' : ''}" data-result-id="${r.id}" role="button" tabindex="0" aria-label="Preview ${escapeHtml(r.name)}">
        <span class="af-icon">🎬</span>
        <span class="ar-name" title="${escapeHtml(r.name)}">${escapeHtml(r.name)}</span>
        <span class="ar-meta">${itemMeta}</span>
        <span class="ar-actions">
          <button type="button" class="btn-primary btn-mini" data-lr-act="download" data-id="${r.id}" title="Download this video">⬇</button>
          <button type="button" class="btn-secondary btn-mini${armed ? ' armed' : ''}" data-lr-act="remove" data-id="${r.id}" title="${armed ? 'Click again to delete this video' : 'Delete this video'}">${armed ? '✓ Delete' : '✕'}</button>
        </span>
      </div>`;
    })
    .join('');

  list.querySelectorAll('.audio-result').forEach((row) => {
    const id = parseInt(row.dataset.resultId, 10);
    row.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      cancelResultConfirm();
      resultStore.setActive(id);
      renderResults();
    });
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        cancelResultConfirm();
        resultStore.setActive(id);
        renderResults();
      }
    });
    row.querySelectorAll('button[data-lr-act]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const act = btn.dataset.lrAct;
        const result = resultStore.items.find((r) => r.id === id);
        if (!result) return;
        if (act === 'download') triggerDownload(result.url, result.name);
        else if (act === 'remove') armResultDelete('result', id);
      });
    });
  });
}

async function generateNeural(pcm, photo) {
  const worker = ensureWorker();
  const faceData = faceTensorFromImageData(cropFaceImageData(photo.canvas, photo.box));
  const runId = ++state.runId;
  state.cancelled = false;
  state.frames = [];
  state.rendered = 0;

  const result = await new Promise((resolve, reject) => {
    state.pending = { runId, resolve, reject, total: 0 };
    const pcmCopy = pcm.slice();
    worker.postMessage(
      {
        type: 'run',
        runId,
        face: faceData,
        pcm: pcmCopy,
        fps: state.fps,
        maxFrames: Math.ceil(capSeconds() * state.fps) + 2,
      },
      [faceData.buffer, pcmCopy.buffer]
    );
  });
  state.pending = null;
  await state.frameChain;
  return result;
}

async function generatePuppet(pcm, photo) {
  if (!photo.geometry) throw new Error('Face mesh missing - reload the photo');
  const fps = state.fps;
  state.frames = [];
  await renderPuppetFrames({
    photo: photo.canvas,
    geometry: photo.geometry,
    pcm,
    fps,
    maxSeconds: MAX_PUPPET_SECONDS,
    signal: state.abort.signal,
    onFrame: (jpeg, index) => {
      state.frames[index] = jpeg;
    },
    onProgress: (done, total) => {
      setStatus(`Animating frame ${done} / ${total}…`);
      showProgress(`Animating frame ${done} / ${total}`, 0.1 + (done / Math.max(1, total)) * 0.72);
    },
  });
}

async function generate() {
  if (state.busy) return;
  const photo = state.photo;
  const audio = currentAudio();
  if (!photo || !photo.box) {
    setStatus('Add a face photo first.', 'error');
    return;
  }
  if (!audio) {
    setStatus('Pick a clip or upload an audio file first.', 'error');
    return;
  }
  if (state.tier === 'neural' && !state.licenseOk) {
    setStatus('Tick the Wav2Lip usage notice before generating.', 'error');
    $('lipsync-license') && $('lipsync-license').focus();
    return;
  }

  state.busy = true;
  state.cancelled = false;
  state.frames = [];
  state.rendered = 0;
  state.frameChain = Promise.resolve();
  state.abort = new AbortController();
  updateGenerateState();
  $('lipsync-cancel') && $('lipsync-cancel').classList.remove('hidden');
  const started = performance.now();
  prepareTaskNotify();

  try {
    setStatus('Decoding the soundtrack…');
    showProgress('Decoding audio…', 0.03);
    const full = await decodeTo16k(audio.blob);
    const cap = capSeconds();
    const maxSamples = Math.floor(cap * WAV2LIP_AUDIO.sampleRate);
    const trimmed = full.length > maxSamples;
    const pcm = trimmed ? full.slice(0, maxSamples) : full;
    showProgress('Preparing face…', 0.06);

    if (state.tier === 'neural' && !state.workerLoaded) {
      const spec = MODEL_SPECS.wav2lip;
      setStatus(`Downloading ${spec.label} (${spec.sizeMB} MB)…`);
      showProgress(`Downloading ${spec.label}…`, 0.07);
      const { data, cached } = await ensureModel('wav2lip', {
        signal: state.abort.signal,
        onProgress: (loaded, total) => {
          const ratio = total ? loaded / total : 0;
          showProgress(
            `Downloading Wav2Lip… ${formatBytes(loaded)}${total ? ` / ${formatBytes(total)}` : ''}`,
            0.07 + ratio * 0.25
          );
        },
      });
      if (!cached) toast('Wav2Lip saved on this device - future videos work offline.');
      setStatus('Loading Wav2Lip…');
      showProgress('Loading Wav2Lip…', 0.34);
      await loadWorkerModel(data);
    }

    if (state.tier === 'puppet') {
      setStatus('Animating the photo…');
      showProgress('Animating frames…', 0.1);
      await generatePuppet(pcm, photo);
    } else {
      showProgress('Running Wav2Lip…', 0.4);
      await generateNeural(pcm, photo);
    }

    if (state.cancelled) throw new Error('Cancelled');
    const frames = state.frames.filter(Boolean);
    if (!frames.length) throw new Error('No frames were produced');

    setStatus('Encoding MP4…');
    showProgress('Loading FFmpeg…', 0.9);
    const mp4 = await muxTalkingVideo({
      frames,
      pcm,
      fps: state.fps,
      onProgress: (frac, message) => showProgress(message || 'Encoding MP4…', 0.9 + (frac || 0) * 0.09),
    });
    state.frames = [];
    const blob = new Blob([mp4], { type: 'video/mp4' });
    resultStore.add(blob, {
      fps: state.fps,
      durationSec: frames.length / state.fps,
      width: photo.canvas.width,
      height: photo.canvas.height,
      trimmed,
      cap,
    });
    renderResults();
    const secs = ((performance.now() - started) / 1000).toFixed(1);
    setStatus(`Video ready in ${secs}s. Download it below.`, 'success');
    notifyTaskDone('Talking Photo ready', `Your video finished in ${secs}s. Download it in FileForgeX.`, { startedAt: started });
    showProgress('Done', 1);
    setTimeout(hideProgress, 1200);
    $('lipsync-result-card') && $('lipsync-result-card').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (err) {
    if (state.cancelled || /cancel/i.test(String(err && err.message))) {
      setStatus('Stopped. Nothing was downloaded.', '');
      hideProgress();
    } else {
      fail(err);
      hideProgress();
      notifyTaskDone('Talking Photo failed', String((err && err.message) || err || 'Generation failed'), { startedAt: started });
    }
  } finally {
    state.pending = null;
    state.busy = false;
    state.abort = null;
    state.frames = [];
    updateGenerateState();
    $('lipsync-cancel') && $('lipsync-cancel').classList.add('hidden');
  }
}

function cancelGeneration() {
  if (!state.busy) return;
  state.cancelled = true;
  if (state.abort) state.abort.abort();
  if (state.pending && state.worker) {
    state.worker.postMessage({ type: 'cancel', runId: state.pending.runId });
  }
  setStatus('Stopping…');
}

// ---------------------------------------------------------------------------
// Models & storage
// ---------------------------------------------------------------------------

async function updateModelStatus() {
  const wrap = $('lipsync-model-status');
  if (!wrap) return;
  const rows = [];
  for (const spec of Object.values(MODEL_SPECS)) {
    const stored = await isModelStored(spec.id);
    rows.push(
      `<div class="lipsync-model-row">
        <span class="lipsync-model-name">${escapeHtml(spec.label)}</span>
        <span class="lipsync-model-size">${stored ? '✅ ' : ''}${spec.sizeMB} MB</span>
        <span class="lipsync-model-lic">${escapeHtml(spec.license)}</span>
        ${
          stored
            ? `<button type="button" class="btn-secondary btn-mini" data-lipsync-del="${spec.id}" title="Delete ${escapeHtml(
                spec.label
              )}">🗑</button>`
            : ''
        }
      </div>`
    );
  }
  wrap.innerHTML = rows.join('');
  wrap.querySelectorAll('[data-lipsync-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.lipsyncDel;
      await deleteModel(id);
      if (id === 'wav2lip' && state.worker) {
        try {
          state.worker.terminate();
        } catch {
          /* ignore */
        }
        state.worker = null;
        state.workerLoaded = false;
      }
      toast('Model deleted.');
      updateModelStatus();
    });
  });

  const bytes = await modelsBytes();
  const est = await storageEstimate();
  const info = $('lipsync-storage-info');
  if (info) {
    const usage = est.usage ? formatBytes(est.usage) : 'unknown';
    const quota = est.quota ? formatBytes(est.quota) : 'unknown';
    info.textContent = `${bytes ? formatBytes(bytes) : 'No models'} saved · browser storage ${usage} of ${quota}`;
  }
  const del = $('lipsync-model-delete');
  if (del) del.disabled = !(await isModelStored('wav2lip'));
}

async function prefetchModels() {
  try {
    setStatus('Downloading models…');
    showProgress('Downloading face model…', 0.02);
    await ensureModel('face', { onProgress: (l, t) => showProgress('Downloading face model…', t ? l / t : 0) });
    showProgress('Downloading Wav2Lip…', 0.08);
    await ensureModel('wav2lip', {
      onProgress: (l, t) => showProgress(`Downloading Wav2Lip… ${formatBytes(l)}`, 0.08 + (t ? (l / t) * 0.9 : 0)),
    });
    hideProgress();
    setStatus('Models saved on this device. Talking photos work offline now.', 'success');
    toast('Models are ready for offline use.');
    updateModelStatus();
  } catch (err) {
    hideProgress();
    fail(err);
  }
}

// ---------------------------------------------------------------------------
// Events / setup
// ---------------------------------------------------------------------------

function downloadVideo() {
  const active = resultStore.active();
  if (!active) return;
  triggerDownload(active.url, active.name);
}

async function downloadAllResults() {
  const items = resultStore.items;
  if (!items.length) return;
  if (items.length === 1) {
    triggerDownload(items[0].url, items[0].name);
    return;
  }
  const btn = $('lipsync-download-all');
  const label = btn ? btn.textContent : '';
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Zipping…';
  }
  try {
    const zip = new JSZip();
    uniqueZipNames(items).forEach((f) => zip.file(f.name, f.blob));
    const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
    const url = URL.createObjectURL(blob);
    triggerDownload(url, `talking-photos-${items.length}.zip`);
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast(`Zipped ${items.length} videos.`);
  } catch (err) {
    toast('Could not build the ZIP: ' + ((err && err.message) || err));
  } finally {
    if (btn) btn.textContent = label;
    renderResults();
  }
}

function bindPhotoDrop() {
  const zone = $('lipsync-drop');
  const input = $('lipsync-photo-input');
  if (!zone || !input) return;
  zone.addEventListener('click', (e) => {
    // The overlay input handles its own tap; avoid opening the chooser twice.
    if (e.target.closest('input')) return;
    input.click();
  });
  zone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      input.click();
    }
  });
  input.addEventListener('change', () => {
    const file = input.files && input.files[0];
    if (file) setPhotoFile(file);
    input.value = '';
  });
  for (const type of ['dragenter', 'dragover']) {
    zone.addEventListener(type, (e) => {
      e.preventDefault();
      zone.classList.add('drag');
    });
  }
  for (const type of ['dragleave', 'drop']) {
    zone.addEventListener(type, (e) => {
      e.preventDefault();
      zone.classList.remove('drag');
    });
  }
  zone.addEventListener('drop', (e) => {
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file && /^image\//.test(file.type)) setPhotoFile(file);
    else setStatus('Drop an image file (JPG, PNG or WebP).', 'error');
  });
}

export function setupLipsync(options = {}) {
  if (!$('speech-photo-panel')) return null;
  getClips = options.getClips || (() => []);
  syncLicense();
  refreshClips();
  updateModelStatus();
  updateCapNote();
  bindPhotoDrop();

  $('speech-mode-voice') && $('speech-mode-voice').addEventListener('click', () => setSpeechMode('voice'));
  $('speech-mode-photo') && $('speech-mode-photo').addEventListener('click', () => setSpeechMode('photo'));
  $('lipsync-replace') && $('lipsync-replace').addEventListener('click', () => $('lipsync-photo-input').click());
  $('lipsync-clear-photo') && $('lipsync-clear-photo').addEventListener('click', clearPhoto);

  $('lipsync-clip') &&
    $('lipsync-clip').addEventListener('change', (e) => {
      const value = e.target.value;
      state.audioFile = null;
      state.clipId = value === '__file__' || value === '' ? null : Number(value);
      setAudioNote('');
      refreshClips();
    });

  $('lipsync-upload-audio') &&
    $('lipsync-upload-audio').addEventListener('click', () => $('lipsync-audio-input').click());
  $('lipsync-audio-input') &&
    $('lipsync-audio-input').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      state.audioFile = file;
      state.clipId = null;
      setAudioNote(`Uploaded: ${file.name}`);
      refreshClips();
    });

  document.querySelectorAll('input[name="lipsync-tier"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      state.tier = radio.value;
      syncLicense();
      updateCapNote();
      updateGenerateState();
    });
  });
  const fps = $('lipsync-fps');
  if (fps) {
    state.fps = Number(fps.value) || 25;
    fps.addEventListener('change', () => {
      state.fps = Number(fps.value) || 25;
    });
  }
  $('lipsync-license') &&
    $('lipsync-license').addEventListener('change', (e) => {
      state.licenseOk = !!e.target.checked;
      localStorage.setItem(LICENSE_KEY, state.licenseOk ? '1' : '0');
      updateGenerateState();
    });

  $('lipsync-generate') && $('lipsync-generate').addEventListener('click', generate);
  $('lipsync-cancel') && $('lipsync-cancel').addEventListener('click', cancelGeneration);
  $('lipsync-download') && $('lipsync-download').addEventListener('click', downloadVideo);
  $('lipsync-download-all') && $('lipsync-download-all').addEventListener('click', downloadAllResults);
  $('lipsync-clear-results') && $('lipsync-clear-results').addEventListener('click', () => armResultDelete('results-all'));
  // Clicking outside the result list cancels an armed delete / clear-all.
  document.addEventListener('pointerdown', (e) => {
    if (!state.resultConfirm.kind) return;
    if (e.target.closest('[data-lr-act="remove"], #lipsync-clear-results, #lipsync-result-list')) return;
    cancelResultConfirm();
    renderResults();
  });
  $('lipsync-model-prefetch') && $('lipsync-model-prefetch').addEventListener('click', prefetchModels);
  $('lipsync-model-delete') &&
    $('lipsync-model-delete').addEventListener('click', async () => {
      await deleteModel('wav2lip');
      if (state.worker) {
        try {
          state.worker.terminate();
        } catch {
          /* ignore */
        }
        state.worker = null;
        state.workerLoaded = false;
      }
      await updateModelStatus();
      toast('Wav2Lip deleted. It will download again when needed.');
    });

  updateGenerateState();
  renderResults();

  // Small test hooks (same pattern as the Audio tab) so checks can exercise the
  // result list without downloading the 138 MB model.
  window.__lipsyncResults = () =>
    resultStore.items.map((r) => ({
      id: r.id,
      name: r.name,
      size: r.size,
      mime: r.mime,
      url: r.url,
      active: r.id === resultStore.activeId,
    }));
  window.__lipsyncAddResult = (name, bytes, mime = 'video/mp4', meta = {}) => {
    const blob = new Blob([bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)], { type: mime });
    const item = resultStore.add(blob, { name, ...meta });
    renderResults();
    return item.id;
  };
  window.__lipsyncZip = async () => {
    const zip = new JSZip();
    uniqueZipNames(resultStore.items).forEach((f) => zip.file(f.name, f.blob));
    return zip.generateAsync({ type: 'blob', compression: 'STORE' });
  };

  return { refreshClips, useSpeechClip, setMode: setSpeechMode };
}
