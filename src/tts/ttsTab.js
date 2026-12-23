/**
 * Speech tab - local text-to-speech UI.
 *
 * Text -> Piper phonemizer (espeak-ng wasm) -> ONNX voice model -> WAV.
 * Voices download once from HuggingFace and are cached in OPFS; synthesis is
 * unlimited and never leaves the device. MP3 and pitch/EQ shaping reuse the
 * shared FFmpeg engine, loaded only when needed.
 */

import {
  LANGUAGES,
  MAX_CHARS,
  PAUSE_OPTIONS,
  defaultVoice,
  formatMB,
  getLanguage,
  getVoice,
  languageOf,
  voiceUrls,
  voicesFor,
} from './catalog.js';
import {
  chunkText,
  detectLanguage,
  encodeWav,
  escapeHtml,
  estimateSeconds,
  filenameFor,
  languageLabel,
  normalizePcm,
  wavSeconds,
} from './text.js';
import {
  deleteVoice,
  ensureVoice,
  isStored,
  listStored,
  requestPersist,
  storageEstimate,
  storedBytes,
} from './store.js';
import {
  STYLE_PRESETS,
  analyzePcm,
  describeStyle,
  matchStyle,
  styleChain,
} from './style.js';
import { runFFmpeg } from '../converters/media.js';
import { formatBytes } from '../audio/waveform.js';
import { setupLipsync } from '../lipsync/lipsyncTab.js';
import { prepareTaskNotify, notifyTaskDone, taskStartedAt } from '../utils/notify.js';

const $ = (id) => document.getElementById(id);
const SETTINGS_KEY = 'fileforge-tts-v1';
const MAX_CLIPS = 12;
const CHUNK_CHARS = 280;
const MAX_RECORD_MS = 12000;

const state = {
  lang: 'en',
  voiceId: defaultVoice('en'),
  speaker: 0,
  rate: 1,
  pitch: 0,
  bass: 0,
  treble: 0,
  styleId: 'natural',
  pauseMs: 120,
  normalize: true,
  autoLang: true,
  voiceCached: false,

  busy: false,
  runId: 0,
  abort: null,
  pending: null,
  onSynthProgress: null,
  worker: null,
  workerVoiceId: null,

  clips: [],
  clipSeq: 0,
  activeClipId: null,
  audio: null,
  playingId: null,
  lastStats: null,
  encoding: false,

  record: {
    recorder: null,
    chunks: [],
    stream: null,
    timer: null,
    started: 0,
    stopping: false,
  },
};

let toastTimer = null;
let saveTimer = null;
let detectTimer = null;
let lipsyncApi = null;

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
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3600);
}

// ============================================
// Settings
// ============================================
function loadSettings() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') || {};
  } catch {
    saved = {};
  }

  if (saved.lang && getLanguage(saved.lang) && voicesFor(saved.lang).length) state.lang = saved.lang;
  state.voiceId =
    saved.voiceId && getVoice(saved.voiceId) && languageOf(saved.voiceId) === state.lang
      ? saved.voiceId
      : defaultVoice(state.lang);
  state.rate = Math.max(0.5, Math.min(2, Number(saved.rate) || 1));
  state.pitch = Math.max(-6, Math.min(6, Number(saved.pitch) || 0));
  state.styleId = typeof saved.styleId === 'string' ? saved.styleId : 'natural';
  const preset = STYLE_PRESETS.find((p) => p.id === state.styleId);
  state.bass = preset ? preset.bass : 0;
  state.treble = preset ? preset.treble : 0;
  state.pauseMs = PAUSE_OPTIONS.includes(Number(saved.pauseMs)) ? Number(saved.pauseMs) : 120;
  state.normalize = saved.normalize !== false;
  state.autoLang = saved.autoLang !== false;

  const voice = getVoice(state.voiceId);
  const max = voice ? voice.speakers : 1;
  state.speaker = Math.max(0, Math.min(max - 1, Number(saved.speaker) || 0));

  const box = $('tts-text');
  if (box && typeof saved.text === 'string') box.value = saved.text.slice(0, MAX_CHARS);
}

function saveSettings() {
  try {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        lang: state.lang,
        voiceId: state.voiceId,
        speaker: state.speaker,
        rate: state.rate,
        pitch: state.pitch,
        styleId: state.styleId,
        bass: state.bass,
        treble: state.treble,
        pauseMs: state.pauseMs,
        normalize: state.normalize,
        autoLang: state.autoLang,
        text: ($('tts-text') && $('tts-text').value || '').slice(0, MAX_CHARS),
      })
    );
  } catch {
    /* private mode */
  }
}

function saveSettingsSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveSettings, 500);
}

// ============================================
// Voice / language UI
// ============================================
function buildLanguageOptions() {
  const sel = $('tts-lang');
  if (!sel) return;
  sel.innerHTML = LANGUAGES.filter((l) => voicesFor(l.code).length)
    .map((l) => `<option value="${l.code}">${escapeHtml(languageLabel(l))}</option>`)
    .join('');
  sel.value = state.lang;
}

function voiceLabel(v) {
  const spk = v.speakers > 1 ? `${v.speakers} voices` : '1 voice';
  return `${v.label} · ${spk} · ${formatMB(v.sizeMB)}`;
}

function buildVoiceOptions() {
  const sel = $('tts-voice');
  if (!sel) return;
  const list = voicesFor(state.lang);
  sel.innerHTML = list.map((v) => `<option value="${v.id}">${escapeHtml(voiceLabel(v))}</option>`).join('');
  if (!list.some((v) => v.id === state.voiceId)) state.voiceId = list[0] ? list[0].id : defaultVoice(state.lang);
  sel.value = state.voiceId;
}

function syncSpeakerUI() {
  const voice = getVoice(state.voiceId);
  const max = voice ? voice.speakers : 1;
  const group = $('tts-speaker-group');
  if (group) group.classList.toggle('hidden', max <= 1);
  const input = $('tts-speaker');
  if (input) {
    input.max = String(max);
    input.value = String(Math.min(max, state.speaker + 1));
  }
  const count = $('tts-speaker-count');
  if (count) count.textContent = max > 1 ? `(${max} available)` : '';
}

function setLanguage(code, { silent = false } = {}) {
  if (!getLanguage(code) || !voicesFor(code).length) return;
  state.lang = code;
  state.voiceId = defaultVoice(code);
  state.speaker = 0;
  const sel = $('tts-lang');
  if (sel) sel.value = code;
  buildVoiceOptions();
  syncSpeakerUI();
  updateModelStatus();
  refreshButtons();
  saveSettings();
  if (!silent) {
    const note = $('tts-detect-note');
    if (note) note.textContent = '';
  }
}

// ============================================
// Worker bridge
// ============================================
function attachWorker(worker) {
  worker.onmessage = (event) => {
    const msg = event.data || {};
    if (msg.type === 'progress') {
      if (state.onSynthProgress) state.onSynthProgress(msg);
      return;
    }
    const pending = state.pending;
    if (msg.type === 'loaded' || msg.type === 'done' || msg.type === 'cancelled' || msg.type === 'error') {
      state.pending = null;
      state.onSynthProgress = null;
    }
    if (msg.type === 'loaded' || msg.type === 'done') {
      if (pending) pending.resolve(msg);
      return;
    }
    if (msg.type === 'cancelled') {
      if (pending) pending.reject(new Error('Cancelled'));
      return;
    }
    if (msg.type === 'error') {
      if (pending) pending.reject(new Error(msg.message || 'Speech engine failed'));
    }
  };
  worker.onerror = (event) => {
    const err = new Error(event.message || 'Speech engine crashed');
    const pending = state.pending;
    state.pending = null;
    state.onSynthProgress = null;
    try {
      worker.terminate();
    } catch {
      /* ignore */
    }
    if (state.worker === worker) {
      state.worker = null;
      state.workerVoiceId = null;
    }
    if (pending) pending.reject(err);
  };
}

function workerCall(worker, message, transfer, onProgress) {
  return new Promise((resolve, reject) => {
    state.pending = { resolve, reject };
    state.onSynthProgress = onProgress || null;
    worker.postMessage(message, transfer || []);
  });
}

async function ensureWorker(voice, { signal, onProgress } = {}) {
  if (state.worker && state.workerVoiceId === voice.id) return;
  const data = await ensureVoice(voice.id, voiceUrls(voice.id), { signal, onProgress });
  if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
  if (!data.cached) requestPersist();

  if (state.worker) {
    state.worker.terminate();
    state.worker = null;
    state.workerVoiceId = null;
  }
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  state.worker = worker;
  state.workerVoiceId = voice.id;
  attachWorker(worker);
  showProgress(`Loading ${voice.label}…`, 0.55);
  await workerCall(worker, { type: 'load', voiceId: voice.id, model: data.model, config: data.config }, [data.model]);
}

async function synthesizeText(voice, text, { rate, pauseMs, onProgress } = {}) {
  if (!state.worker || state.workerVoiceId !== voice.id) throw new Error('Voice is not loaded');
  const chunks = chunkText(text, CHUNK_CHARS);
  if (!chunks.length) throw new Error('Nothing to speak');
  const runId = state.runId;
  return workerCall(
    state.worker,
    {
      type: 'speak',
      runId,
      chunks,
      speaker: state.speaker,
      rate: Number(rate) || 1,
      pauseMs: Number(pauseMs) || 0,
    },
    [],
    onProgress
  );
}

// ============================================
// Audio processing
// ============================================
async function applyStyle(blob, chain, sampleRate, onProgress) {
  const input = new Uint8Array(await blob.arrayBuffer());
  const [out] = await runFFmpeg({
    args: [
      '-y',
      '-i',
      'tts-in.wav',
      '-af',
      chain,
      '-ar',
      String(sampleRate),
      '-c:a',
      'pcm_s16le',
      'tts-out.wav',
    ],
    inputs: [{ name: 'tts-in.wav', data: input }],
    outputs: [{ name: 'tts-out.wav', type: 'audio/wav' }],
    onProgress: (fraction, message) => onProgress && onProgress(fraction, message),
  });
  return new Blob([out.bytes], { type: 'audio/wav' });
}

async function toMp3(blob, onProgress) {
  const input = new Uint8Array(await blob.arrayBuffer());
  const [out] = await runFFmpeg({
    args: ['-y', '-i', 'tts.wav', '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', 'tts.mp3'],
    inputs: [{ name: 'tts.wav', data: input }],
    outputs: [{ name: 'tts.mp3', type: 'audio/mpeg' }],
    onProgress: (fraction, message) => onProgress && onProgress(fraction, message),
  });
  return new Blob([out.bytes], { type: 'audio/mpeg' });
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 15000);
}

function activeClip() {
  return state.clips.find((c) => c.id === state.activeClipId) || state.clips[0] || null;
}

function uniqueClipName(name) {
  const used = new Set(state.clips.map((c) => c.name));
  if (!used.has(name)) return name;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let n = 2;
  while (used.has(`${stem} (${n})${ext}`)) n++;
  return `${stem} (${n})${ext}`;
}

function addClip(blob, text, seconds) {
  const id = ++state.clipSeq;
  const voice = getVoice(state.voiceId);
  const clip = {
    id,
    name: uniqueClipName(filenameFor(text, 'wav')),
    blob,
    url: URL.createObjectURL(blob),
    size: blob.size,
    seconds,
    text: String(text).slice(0, 160),
    voice: voice ? voice.label : state.voiceId,
    rate: state.rate,
    pitch: state.pitch,
  };
  state.clips.unshift(clip);
  while (state.clips.length > MAX_CLIPS) {
    const dead = state.clips.pop();
    URL.revokeObjectURL(dead.url);
  }
  state.activeClipId = id;
  renderClips();
  refreshButtons();
  lipsyncApi?.refreshClips();
  return clip;
}

function renderClips() {
  const wrap = $('tts-results');
  if (!wrap) return;
  if (!state.clips.length) {
    wrap.innerHTML = '<p class="audio-empty-note">No clips yet - press Speak to make one.</p>';
    return;
  }
  wrap.innerHTML = state.clips
    .map(
      (c) => `<div class="tts-clip${c.id === state.activeClipId ? ' active' : ''}">
        <button type="button" class="tts-clip-play" data-act="play" data-id="${c.id}"
          title="Play / pause">${state.playingId === c.id ? '⏸' : '▶'}</button>
        <span class="tts-clip-body" data-act="select" data-id="${c.id}">
          <span class="tts-clip-name" title="${escapeHtml(c.text)}">${escapeHtml(c.name)}</span>
          <span class="tts-clip-meta">${fmtDuration(c.seconds)} · ${formatBytes(c.size)} · ${escapeHtml(c.voice)}</span>
        </span>
        <span class="tts-clip-actions">
          <button type="button" class="btn-secondary btn-mini" data-act="photo" data-id="${c.id}" title="Use as talking photo soundtrack">🎬</button>
          <button type="button" class="btn-secondary btn-mini" data-act="download" data-id="${c.id}" title="Download WAV">⬇</button>
          <button type="button" class="btn-secondary btn-mini" data-act="share" data-id="${c.id}" title="Share">📤</button>
          <button type="button" class="btn-secondary btn-mini" data-act="remove" data-id="${c.id}" title="Delete">✕</button>
        </span>
      </div>`
    )
    .join('');

  wrap.querySelectorAll('[data-act]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = parseInt(el.dataset.id, 10);
      const clip = state.clips.find((c) => c.id === id);
      if (!clip) return;
      const act = el.dataset.act;
      if (act === 'select') {
        state.activeClipId = id;
        renderClips();
        refreshButtons();
      } else if (act === 'play') {
        state.activeClipId = id;
        toggleClipPlayback(clip);
      } else if (act === 'download') {
        state.activeClipId = id;
        downloadBlob(clip.blob, clip.name);
      } else if (act === 'share') {
        shareClip(clip);
      } else if (act === 'photo') {
        lipsyncApi?.useSpeechClip(clip);
      } else if (act === 'remove') {
        removeClip(clip);
      }
    });
  });
}

function removeClip(clip) {
  if (state.playingId === clip.id && state.audio) {
    state.audio.pause();
    state.playingId = null;
  }
  URL.revokeObjectURL(clip.url);
  state.clips = state.clips.filter((c) => c.id !== clip.id);
  if (state.activeClipId === clip.id) state.activeClipId = state.clips[0] ? state.clips[0].id : null;
  renderClips();
  refreshButtons();
  lipsyncApi?.refreshClips();
}

function toggleClipPlayback(clip) {
  if (!state.audio) {
    state.audio = new Audio();
    state.audio.addEventListener('ended', () => {
      state.playingId = null;
      renderClips();
    });
    state.audio.addEventListener('error', () => {
      state.playingId = null;
      renderClips();
      toast('This clip could not be played here.');
    });
  }
  const audio = state.audio;
  if (state.playingId === clip.id && !audio.paused) {
    audio.pause();
    state.playingId = null;
    renderClips();
    return;
  }
  audio.pause();
  audio.src = clip.url;
  audio.currentTime = 0;
  audio
    .play()
    .then(() => {
      state.playingId = clip.id;
      renderClips();
    })
    .catch((err) => toast('Playback failed: ' + (err.message || err)));
}

async function shareClip(clip) {
  const file = new File([clip.blob], clip.name, { type: clip.blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: clip.name });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  downloadBlob(clip.blob, clip.name);
  toast('Sharing not supported - downloaded instead.');
}

// ============================================
// Progress / errors
// ============================================
function showProgress(text, fraction) {
  const box = $('tts-progress');
  const bar = $('tts-progress-bar');
  const label = $('tts-progress-text');
  if (!box) return;
  box.classList.remove('hidden');
  if (bar) bar.style.width = `${Math.max(0, Math.min(100, Math.round((fraction || 0) * 100)))}%`;
  if (label) label.textContent = text || 'Working…';
}

function hideProgress() {
  const box = $('tts-progress');
  if (box) box.classList.add('hidden');
}

function finishProgress(text) {
  showProgress(text || 'Done', 1);
  setTimeout(() => {
    if (!state.busy) hideProgress();
  }, 900);
}

function showError(message) {
  const box = $('tts-error');
  const text = $('tts-error-text');
  if (!box || !text) return;
  text.textContent = String(message || 'Unknown error');
  box.classList.remove('hidden');
}

function clearError() {
  const box = $('tts-error');
  if (box) box.classList.add('hidden');
}

function friendlyError(err) {
  const m = String((err && err.message) || err || '');
  if (/AbortError|aborted/i.test(m)) return 'Cancelled.';
  if (/HTTP 404/.test(m)) return 'That voice file was not found. Try another voice from the list.';
  if (/HTTP 5\d\d/.test(m)) return 'The voice server is having trouble. Please retry in a moment.';
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) {
    return 'Could not reach the voice server. Check your connection, then retry. The voice is downloaded once and cached.';
  }
  if (/timed out/i.test(m)) return 'Speech generation took too long. Try a shorter text or a different voice.';
  if (/memory|out of memory|OOM/i.test(m)) return 'The browser ran out of memory. Try a shorter text, or a smaller voice.';
  if (/phonemizer/i.test(m)) return 'The speech engine could not start. Reload the page and try again.';
  return m || 'Something went wrong.';
}

// ============================================
// Buttons / counters
// ============================================
function refreshButtons() {
  const clip = activeClip();
  const busy = state.busy;
  const speak = $('tts-speak');
  const voice = getVoice(state.voiceId);
  if (speak) {
    speak.disabled = busy;
    if (!busy) {
      speak.textContent = state.voiceCached
        ? '🔊 Speak'
        : `⬇ Download ${voice ? formatMB(voice.sizeMB) : 'voice'} & speak`;
    }
  }
  const set = (id, disabled) => {
    const el = $(id);
    if (el) el.disabled = disabled;
  };
  set('tts-stop', !busy);
  set('tts-model-download', busy || state.voiceCached);
  set('tts-model-delete', busy || !state.voiceCached);
  set('tts-download-wav', busy || !clip);
  set('tts-download-mp3', busy || !clip || state.encoding);
  set('tts-replay', busy || !clip);
  set('tts-record', busy || !!state.record.recorder);
  set('tts-clear', false);
}

function updateCounter() {
  const box = $('tts-text');
  const char = $('tts-char');
  const est = $('tts-est');
  if (!box) return;
  const text = box.value;
  if (char) char.textContent = `${text.length.toLocaleString()} / ${MAX_CHARS.toLocaleString()}`;
  if (est) {
    est.textContent = text.trim()
      ? `≈ ${fmtDuration(estimateSeconds(text.length, state.rate))} · ${text.trim().split(/\s+/).filter(Boolean).length} words`
      : '';
  }
}

function fmtDuration(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const m = Math.floor(s / 60);
  const rest = Math.round(s % 60);
  return `${m}:${String(rest).padStart(2, '0')}`;
}

function setBusy(busy, label) {
  state.busy = busy;
  const speak = $('tts-speak');
  if (speak && busy) {
    speak.disabled = true;
    speak.textContent = label || 'Working…';
  }
  if (!busy && speak) speak.textContent = '';
  refreshButtons();
}

// ============================================
// Main speak flow
// ============================================
async function speak() {
  if (state.busy) return;
  const box = $('tts-text');
  const text = box ? box.value.trim() : '';
  if (!text) {
    toast('Type or paste some text first.');
    return;
  }
  if (text.length > MAX_CHARS) {
    toast(`Please keep the text under ${MAX_CHARS.toLocaleString()} characters.`);
    return;
  }

  if (state.autoLang) {
    const code = detectLanguage(text);
    if (code !== state.lang && voicesFor(code).length) {
      setLanguage(code);
      const note = $('tts-detect-note');
      if (note) note.textContent = `Detected ${getLanguage(code).label}`;
      toast(`Language detected: ${getLanguage(code).label}`);
    }
  }

  const voice = getVoice(state.voiceId);
  if (!voice) {
    toast('Pick a voice first.');
    return;
  }

  clearError();
  state.runId += 1;
  const myRun = state.runId;
  state.abort = new AbortController();
  prepareTaskNotify();
  const startedAt = taskStartedAt();
  setBusy(true, 'Preparing voice…');
  showProgress('Preparing voice…', 0.02);
  refreshButtons();

  try {
    await ensureWorker(voice, {
      signal: state.abort.signal,
      onProgress: (loaded, total, phase) => {
        if (myRun !== state.runId) return;
        const pct = total ? loaded / total : 0;
        const label =
          phase === 'config'
            ? 'Fetching voice settings…'
            : `Downloading ${voice.label} — ${formatBytes(loaded)} / ${formatBytes(total)}`;
        showProgress(label, 0.02 + pct * 0.48);
      },
    });
    if (myRun !== state.runId) return;

    state.voiceCached = true;
    updateModelStatus();
    showProgress('Generating speech…', 0.55);

    const result = await synthesizeText(voice, text, {
      rate: state.rate,
      pauseMs: state.pauseMs,
      onProgress: (p) => {
        if (myRun !== state.runId) return;
        const frac = 0.55 + (p.done / Math.max(1, p.total)) * 0.35;
        showProgress(`Generating speech — ${p.done} / ${p.total}`, frac);
      },
    });
    if (myRun !== state.runId) return;

    const pcm = new Float32Array(result.pcm);
    const sampleRate = result.sampleRate || 22050;
    const cleaned = state.normalize ? normalizePcm(pcm) : pcm;

    // Remember the raw voice pitch/pace for "Match my style".
    const analysis = analyzePcm(cleaned.subarray(0, Math.min(cleaned.length, sampleRate * 4)), sampleRate);
    state.lastStats = { ...analysis, rate: state.rate };

    let blob = new Blob([encodeWav(cleaned, sampleRate)], { type: 'audio/wav' });
    const chain = styleChain({ pitch: state.pitch, bass: state.bass, treble: state.treble }, sampleRate);
    if (chain) {
      showProgress('Shaping the voice…', 0.9);
      blob = await applyStyle(blob, chain, sampleRate, (fraction) => {
        if (myRun === state.runId) showProgress('Shaping the voice…', 0.9 + fraction * 0.08);
      });
    }
    if (myRun !== state.runId) return;

    const clip = addClip(blob, text, wavSeconds(await blob.arrayBuffer()));
    finishProgress('Done');
    saveSettings();
    refreshStorageUI();
    toggleClipPlayback(clip);
    notifyTaskDone('Speech ready', `${voice.label} finished generating your clip.`, { startedAt });
  } catch (err) {
    if (myRun !== state.runId) return;
    if (/AbortError|Cancelled|cancelled/i.test(String((err && err.message) || err))) {
      finishProgress('Stopped');
    } else {
      hideProgress();
      showError(friendlyError(err));
      toast(friendlyError(err));
      notifyTaskDone('Speech generation failed', friendlyError(err), { startedAt });
    }
  } finally {
    if (myRun === state.runId) {
      state.busy = false;
      state.abort = null;
      refreshButtons();
      updateModelStatus();
    }
  }
}

function stopEverything() {
  if (!state.busy && !state.encoding) {
    if (state.audio) {
      state.audio.pause();
      state.playingId = null;
      renderClips();
    }
    return;
  }
  if (state.abort) {
    try {
      state.abort.abort();
    } catch {
      /* ignore */
    }
  }
  if (state.worker && state.busy) {
    try {
      state.worker.terminate();
    } catch {
      /* ignore */
    }
    state.worker = null;
    state.workerVoiceId = null;
  }
  const pending = state.pending;
  state.pending = null;
  state.onSynthProgress = null;
  if (pending) pending.reject(new Error('Cancelled'));
  state.busy = false;
  state.abort = null;
  if (state.audio) {
    state.audio.pause();
    state.audio.currentTime = 0;
  }
  state.playingId = null;
  hideProgress();
  finishProgress('Stopped');
  renderClips();
  refreshButtons();
}

// ============================================
// Model manager
// ============================================
async function updateModelStatus() {
  const voice = getVoice(state.voiceId);
  if (!voice) return;
  let cached = false;
  try {
    cached = await isStored(voice.id);
  } catch {
    cached = false;
  }
  if (state.voiceId !== voice.id) return;
  state.voiceCached = cached;
  const status = $('tts-model-status');
  if (status) {
    const licence = `${escapeHtml(voice.license)}${voice.noncommercial ? ' · non-commercial' : ''}`;
    status.innerHTML = `<div class="tts-model-title">${escapeHtml(voice.label)}</div>
      <div class="tts-model-sub">${formatMB(voice.sizeMB)} · ${voice.speakers > 1 ? voice.speakers + ' voices' : '1 voice'} · ${licence}</div>
      <div class="${cached ? 'tts-ok' : 'tts-warn'}">${cached ? '✅ Saved on this device - works offline' : '⬇ Not downloaded yet - first speak downloads it once'}</div>
      ${voice.note ? `<div class="field-hint">${escapeHtml(voice.note)}</div>` : ''}`;
  }
  const hint = $('tts-voice-hint');
  if (hint) {
    hint.innerHTML = cached
      ? 'Everything runs on your device. No text or audio is uploaded.'
      : `The first use downloads <b>${formatMB(voice.sizeMB)}</b> once, then the voice stays cached for offline use.`;
  }
  refreshButtons();
}

async function refreshStorageUI() {
  const info = $('tts-storage-info');
  const wrap = $('tts-stored');
  let ids = [];
  let bytes = 0;
  let est = { usage: 0, quota: 0, persisted: false };
  try {
    [ids, bytes, est] = await Promise.all([listStored(), storedBytes(), storageEstimate()]);
  } catch {
    /* ignore */
  }
  if (info) {
    info.textContent = ids.length
      ? `${ids.length} voice${ids.length === 1 ? '' : 's'} saved (${formatBytes(bytes)}) · browser storage ${formatBytes(est.usage)} of ${formatBytes(est.quota)}${est.persisted ? ' · protected' : ''}`
      : 'No voices downloaded yet. They are stored locally and can be deleted any time.';
  }
  if (wrap) {
    wrap.innerHTML = ids.length
      ? ids
          .map((id) => {
            const v = getVoice(id);
            return `<div class="tts-stored-row">
              <span class="tts-stored-name">${escapeHtml(v ? v.label : id)}</span>
              <span class="field-hint">${v ? formatMB(v.sizeMB) : ''}</span>
              <button type="button" class="btn-secondary btn-mini" data-del="${escapeHtml(id)}" title="Delete this cached voice">🗑</button>
            </div>`;
          })
          .join('')
      : '<p class="audio-empty-note">No voices downloaded yet.</p>';
    wrap.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', () => removeStored(btn.dataset.del));
    });
  }
}

async function removeStored(id) {
  try {
    await deleteVoice(id);
    if (state.workerVoiceId === id && state.worker) {
      state.worker.terminate();
      state.worker = null;
      state.workerVoiceId = null;
    }
    toast('Cached voice deleted.');
  } catch (err) {
    toast('Could not delete the voice: ' + (err.message || err));
  }
  await Promise.all([updateModelStatus(), refreshStorageUI()]);
}

async function downloadVoiceOnly() {
  const voice = getVoice(state.voiceId);
  if (!voice || state.busy) return;
  clearError();
  state.busy = true;
  state.abort = new AbortController();
  setBusy(true, 'Downloading…');
  try {
    await ensureVoice(voice.id, voiceUrls(voice.id), {
      signal: state.abort.signal,
      onProgress: (loaded, total, phase) => {
        const pct = total ? loaded / total : 0;
        const label =
          phase === 'config'
            ? 'Fetching voice settings…'
            : `Downloading ${voice.label} — ${formatBytes(loaded)} / ${formatBytes(total)}`;
        showProgress(label, pct);
      },
    });
    await requestPersist();
    finishProgress('Saved for offline use');
    toast(`${voice.label} saved on this device.`);
  } catch (err) {
    if (!/AbortError|aborted/i.test(String((err && err.message) || err))) {
      hideProgress();
      showError(friendlyError(err));
      toast(friendlyError(err));
    }
  } finally {
    state.busy = false;
    state.abort = null;
    refreshButtons();
    await Promise.all([updateModelStatus(), refreshStorageUI()]);
  }
}

// ============================================
// Downloads
// ============================================
function downloadActiveWav() {
  const clip = activeClip();
  if (!clip) return;
  downloadBlob(clip.blob, clip.name);
}

async function downloadActiveMp3() {
  const clip = activeClip();
  if (!clip || state.encoding) return;
  clearError();
  state.encoding = true;
  refreshButtons();
  showProgress('Loading the MP3 encoder…', 0.02);
  try {
    const mp3 = await toMp3(clip.blob, (fraction, message) => {
      showProgress(message || 'Encoding MP3…', 0.03 + fraction * 0.94);
    });
    downloadBlob(mp3, clip.name.replace(/\.wav$/i, '') + '.mp3');
    finishProgress('MP3 ready');
  } catch (err) {
    hideProgress();
    showError(friendlyError(err));
    toast('MP3 export failed: ' + friendlyError(err));
  } finally {
    state.encoding = false;
    refreshButtons();
  }
}

// ============================================
// Voice Studio
// ============================================
function buildStyleButtons() {
  const wrap = $('tts-styles');
  if (!wrap) return;
  wrap.innerHTML = STYLE_PRESETS.map(
    (p) => `<button type="button" class="tts-style${p.id === state.styleId ? ' active' : ''}" data-style="${p.id}">
      <span>${p.icon}</span><span>${escapeHtml(p.label)}</span>
    </button>`
  ).join('');
  wrap.querySelectorAll('[data-style]').forEach((btn) => {
    btn.addEventListener('click', () => applyPreset(btn.dataset.style));
  });
}

function applyPreset(id) {
  const preset = STYLE_PRESETS.find((p) => p.id === id) || STYLE_PRESETS[0];
  state.styleId = preset.id;
  state.rate = preset.rate;
  state.pitch = preset.pitch;
  state.bass = preset.bass;
  state.treble = preset.treble;
  syncStyleUI();
  updateCounter();
  saveSettings();
}

function syncStyleUI() {
  document.querySelectorAll('#tts-styles [data-style]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.style === state.styleId);
  });
  const rateSel = $('tts-rate');
  if (rateSel) {
    const match = [...rateSel.options].find((o) => Number(o.value) === state.rate);
    if (!match) {
      [...rateSel.querySelectorAll('option[data-custom]')].forEach((o) => o.remove());
      const opt = document.createElement('option');
      opt.value = String(state.rate);
      opt.textContent = `${Number(state.rate.toFixed(2))}× (matched)`;
      opt.dataset.custom = '1';
      rateSel.appendChild(opt);
    } else {
      [...rateSel.querySelectorAll('option[data-custom]')].forEach((o) => o.remove());
    }
    rateSel.value = String(state.rate);
  }
  const pitch = $('tts-pitch');
  if (pitch) pitch.value = String(state.pitch);
  const pitchVal = $('tts-pitch-val');
  if (pitchVal) pitchVal.textContent = `${state.pitch > 0 ? '+' : ''}${state.pitch} st`;
  const note = $('tts-style-note');
  if (note) note.textContent = describeStyle({ pitch: state.pitch, bass: state.bass, treble: state.treble });
  updateCounter();
}

function markCustomStyle() {
  state.styleId = 'custom';
  document.querySelectorAll('#tts-styles [data-style]').forEach((btn) => btn.classList.remove('active'));
}

function mixToMono(audioBuffer) {
  const channels = audioBuffer.numberOfChannels || 1;
  const length = audioBuffer.length;
  const out = new Float32Array(length);
  for (let c = 0; c < channels; c++) {
    const data = audioBuffer.getChannelData(c);
    for (let i = 0; i < length; i++) out[i] += data[i] / channels;
  }
  return out;
}

function downsample(pcm, from, to = 16000) {
  const src = Number(from) || to;
  if (src <= to) return { pcm, sampleRate: src };
  const ratio = src / to;
  const length = Math.max(1, Math.floor(pcm.length / ratio));
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(pcm.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += pcm[j];
    out[i] = sum / Math.max(1, end - start);
  }
  return { pcm: out, sampleRate: to };
}

async function toggleRecording() {
  const rec = state.record.recorder;
  if (rec && rec.state === 'recording') {
    state.record.stopping = true;
    rec.stop();
    return;
  }
  if (state.busy) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
    toast('Microphone recording is not available in this browser.');
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
    });
  } catch (err) {
    toast(
      err && err.name === 'NotAllowedError'
        ? 'Microphone permission was denied. Allow it in the browser to use style matching.'
        : 'Could not open the microphone.'
    );
    return;
  }

  const recorder = new MediaRecorder(stream);
  state.record = { recorder, chunks: [], stream, timer: null, started: performance.now(), stopping: false };
  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size) state.record.chunks.push(event.data);
  };
  recorder.onstop = async () => {
    clearInterval(state.record.timer);
    stream.getTracks().forEach((track) => track.stop());
    const blob = new Blob(state.record.chunks, { type: recorder.mimeType || 'audio/webm' });
    state.record.recorder = null;
    state.record.stream = null;
    const timerEl = $('tts-record-timer');
    if (timerEl) timerEl.textContent = '';
    const btn = $('tts-record');
    if (btn) btn.textContent = '🎤 Match my voice style';
    refreshButtons();
    if (blob.size < 1000) {
      toast('That recording was too short. Try about 8 seconds of speech.');
      return;
    }
    await handleRecording(blob);
  };

  recorder.start();
  const btn = $('tts-record');
  if (btn) btn.textContent = '⏹ Stop recording';
  const timerEl = $('tts-record-timer');
  const tick = () => {
    const elapsed = performance.now() - state.record.started;
    if (timerEl) timerEl.textContent = `${(elapsed / 1000).toFixed(1)}s`;
    if (elapsed >= MAX_RECORD_MS && recorder.state === 'recording') {
      state.record.stopping = true;
      recorder.stop();
    }
  };
  state.record.timer = setInterval(tick, 150);
  tick();
  refreshButtons();
  toast('Read a sentence or two - up to 12 seconds. Nothing is uploaded.');
}

async function handleRecording(blob) {
  const status = $('tts-record-status');
  if (state.busy) return;
  setBusy(true, 'Matching style…');
  try {
    clearError();
    status && (status.textContent = 'Analysing your voice…');
    showProgress('Analysing your voice…', 0.1);

    const arrayBuffer = await blob.arrayBuffer();
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) throw new Error('Web Audio is not available in this browser.');
    const ctx = new AudioCtx();
    let audioBuffer;
    try {
      audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    } finally {
      try {
        await ctx.close();
      } catch {
        /* ignore */
      }
    }

    const mono = mixToMono(audioBuffer);
    const down = downsample(mono, audioBuffer.sampleRate, 16000);
    const analysed = analyzePcm(down.pcm, down.sampleRate);
    if (!analysed.pitchHz && !analysed.syllableRate) {
      throw new Error('Could not hear clear speech in the recording. Try again, a little closer to the mic.');
    }

    // Reference: use the last generated clip when possible, otherwise make a
    // short reference with the selected voice (at normal speed).
    let ref = state.lastStats;
    if (!ref || !ref.pitchHz || !ref.syllableRate) {
      const voice = getVoice(state.voiceId);
      if (!voice) throw new Error('Pick a voice first.');
      showProgress('Making a reference voice…', 0.3);
      state.runId += 1;
      const myRun = state.runId;
      state.abort = new AbortController();
      await ensureWorker(voice, { signal: state.abort.signal });
      if (myRun !== state.runId) return;
      const lang = getLanguage(state.lang);
      const sampleText = ((lang && lang.sample) || 'Hello, this is my voice.')
        .split(/(?<=[.!?।])\s/)[0]
        .slice(0, 140);
      const result = await synthesizeText(voice, sampleText, {
        rate: 1,
        pauseMs: 0,
        onProgress: (p) => showProgress(`Making a reference voice — ${p.done} / ${p.total}`, 0.35 + (p.done / p.total) * 0.3),
      });
      const refPcm = new Float32Array(result.pcm);
      const refDown = downsample(refPcm, result.sampleRate || 22050, 16000);
      ref = { ...analyzePcm(refDown.pcm, refDown.sampleRate), rate: 1 };
      state.lastStats = ref;
      state.voiceCached = true;
      updateModelStatus();
    }

    showProgress('Matching pitch and pace…', 0.85);
    const match = matchStyle(analysed, ref);
    state.pitch = match.pitch;
    state.rate = match.rate;
    state.bass = 0;
    state.treble = 0;
    markCustomStyle();
    syncStyleUI();
    saveSettings();
    finishProgress('Style matched');
    if (status) {
      status.textContent = `Your pitch ≈ ${Math.round(analysed.pitchHz)} Hz · pace ≈ ${analysed.syllableRate}/s. Applied ${describeStyle({
        pitch: match.pitch,
      })} at ${match.rate.toFixed(2)}×. This matches style, not identity.`;
    }
    toast('Voice style matched. This adjusts pitch and pace - it does not clone a voice.');
  } catch (err) {
    if (/AbortError|Cancelled|cancelled/i.test(String((err && err.message) || err))) {
      finishProgress('Stopped');
    } else {
      hideProgress();
      showError(friendlyError(err));
      toast(friendlyError(err));
    }
    if (status) status.textContent = '';
  } finally {
    state.busy = false;
    refreshButtons();
  }
}

// ============================================
// Wiring
// ============================================
function bindEvents() {
  const box = $('tts-text');
  box.addEventListener('input', () => {
    updateCounter();
    saveSettingsSoon();
    if (!state.autoLang) return;
    clearTimeout(detectTimer);
    detectTimer = setTimeout(() => {
      const code = detectLanguage(box.value);
      if (code !== state.lang && voicesFor(code).length && box.value.trim().length > 12) {
        setLanguage(code);
        const note = $('tts-detect-note');
        if (note) note.textContent = `Detected ${getLanguage(code).label}`;
      }
    }, 450);
  });

  $('tts-lang').addEventListener('change', () => setLanguage($('tts-lang').value));

  $('tts-voice').addEventListener('change', () => {
    const id = $('tts-voice').value;
    if (!getVoice(id)) return;
    state.voiceId = id;
    state.speaker = 0;
    syncSpeakerUI();
    updateModelStatus();
    refreshButtons();
    saveSettings();
  });

  const speaker = $('tts-speaker');
  speaker.addEventListener('input', () => {
    const voice = getVoice(state.voiceId);
    const max = voice ? voice.speakers : 1;
    const n = Math.max(0, Math.min(max - 1, Math.round(Number(speaker.value) || 1) - 1));
    state.speaker = n;
    saveSettings();
  });
  speaker.addEventListener('blur', () => syncSpeakerUI());

  $('tts-speaker-random').addEventListener('click', () => {
    const voice = getVoice(state.voiceId);
    const max = voice ? voice.speakers : 1;
    state.speaker = Math.floor(Math.random() * max);
    syncSpeakerUI();
    saveSettings();
    toast(`Picked voice ${state.speaker + 1} of ${max}.`);
  });

  $('tts-sample').addEventListener('click', () => {
    const lang = getLanguage(state.lang);
    if (!lang) return;
    box.value = lang.sample;
    updateCounter();
    saveSettings();
    box.focus();
  });

  $('tts-paste').addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text) {
        toast('Clipboard is empty.');
        return;
      }
      box.value = (box.value ? box.value + ' ' : '') + text;
      box.value = box.value.slice(0, MAX_CHARS);
      updateCounter();
      saveSettings();
    } catch {
      toast('Clipboard access was blocked - paste with Ctrl+V instead.');
      box.focus();
    }
  });

  $('tts-clear').addEventListener('click', () => {
    box.value = '';
    updateCounter();
    saveSettings();
    box.focus();
  });

  $('tts-auto-lang').addEventListener('change', (event) => {
    state.autoLang = !!event.target.checked;
    saveSettings();
  });

  $('tts-rate').addEventListener('change', () => {
    state.rate = Number($('tts-rate').value) || 1;
    markCustomStyle();
    syncStyleUI();
    saveSettings();
  });

  $('tts-pitch').addEventListener('input', () => {
    state.pitch = Number($('tts-pitch').value) || 0;
    markCustomStyle();
    syncStyleUI();
    saveSettingsSoon();
  });

  $('tts-pause').addEventListener('change', () => {
    state.pauseMs = Number($('tts-pause').value) || 0;
    saveSettings();
  });

  $('tts-normalize').addEventListener('change', (event) => {
    state.normalize = !!event.target.checked;
    saveSettings();
  });

  $('tts-speak').addEventListener('click', speak);
  $('tts-stop').addEventListener('click', stopEverything);
  $('tts-replay').addEventListener('click', () => {
    const clip = activeClip();
    if (clip) toggleClipPlayback(clip);
  });
  $('tts-download-wav').addEventListener('click', downloadActiveWav);
  $('tts-download-mp3').addEventListener('click', downloadActiveMp3);
  $('tts-model-download').addEventListener('click', downloadVoiceOnly);
  $('tts-model-delete').addEventListener('click', () => removeStored(state.voiceId));
  $('tts-record').addEventListener('click', toggleRecording);

  $('tts-error-copy').addEventListener('click', async () => {
    const text = $('tts-error-text');
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text.textContent || '');
      toast('Error details copied.');
    } catch {
      toast('Could not copy.');
    }
  });

  // Ctrl/Cmd+Enter speaks from anywhere in the tab.
  box.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      speak();
    }
  });
}

function buildPauseOptions() {
  const sel = $('tts-pause');
  if (!sel) return;
  sel.innerHTML = PAUSE_OPTIONS.map(
    (ms) => `<option value="${ms}">${ms === 0 ? 'No gap' : `${ms} ms`}</option>`
  ).join('');
  sel.value = String(state.pauseMs);
}

export function setupTtsTab() {
  if (!$('tts-text')) return;

  loadSettings();
  buildLanguageOptions();
  buildVoiceOptions();
  buildPauseOptions();
  buildStyleButtons();
  bindEvents();

  $('tts-lang').value = state.lang;
  $('tts-voice').value = state.voiceId;
  $('tts-rate').value = String(state.rate);
  $('tts-pause').value = String(state.pauseMs);
  $('tts-normalize').checked = state.normalize;
  $('tts-auto-lang').checked = state.autoLang;
  syncSpeakerUI();
  syncStyleUI();
  updateCounter();
  updateModelStatus();
  refreshStorageUI();
  renderClips();
  refreshButtons();
  lipsyncApi = setupLipsync({ getClips: () => state.clips });

  // Let other tools (translator, PDF text, the user guide) send text here.
  window.__ttsSpeakText = (text) => {
    const btn = document.getElementById('tab-btn-speech');
    if (btn) btn.click();
    if (lipsyncApi && typeof lipsyncApi.setMode === 'function') lipsyncApi.setMode('voice');
    const box = $('tts-text');
    if (!box) return;
    box.value = String(text || '').slice(0, MAX_CHARS);
    const code = detectLanguage(box.value);
    if (code !== state.lang && voicesFor(code).length) setLanguage(code);
    updateCounter();
    saveSettingsSoon();
    box.focus();
    toast('Text loaded - press Generate speech');
  };
}
