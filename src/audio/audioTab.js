/**
 * Audio Toolbox tab - waveform, transport, 9 FFmpeg tools, results list.
 * Everything runs client-side on the shared FFmpeg singleton.
 */

import { runFFmpeg, runFFmpegSegments, runFFmpegSeries, fsName, getFFmpeg, resetFFmpegEngine, isFFmpegLoaded, isFFmpegLoading, getRecentFFmpegLogs as getFFmpegLogs, clearFFmpegLogs } from '../converters/media.js';
import { prepareTaskNotify, notifyTaskDone, taskStartedAt } from '../utils/notify.js';
import JSZip from 'jszip';
import * as ops from './ops.js';
import { revealPanel } from '../utils/scrollPanel.js';
import {
  computePeaks,
  computePeaksFromPcm,
  drawWaveform,
  timeAtX,
  xAtTime,
  frameSnap,
  formatTime,
  formatBytes,
} from './waveform.js';

const $ = (id) => document.getElementById(id);
const MAX_FILES = 20;
const WEB_AUDIO_SKIP_BYTES = 80 * 1024 * 1024;
const PCM_FALLBACK_RATE = 8000;
const CONFIRM_TIMEOUT = 5000;

const state = {
  files: [],
  activeId: null,
  seq: 0,
  resSeq: 0,
  tool: 'cut',
  sel: { start: 0, end: 0 },
  results: [],
  /** Result ids ticked for the ZIP button (survives re-renders). */
  selected: new Set(),
  drag: null,
  confirm: { kind: null, id: null },
  confirmTimer: null,
  /** Output-format memory per mode, so switching tools never loses a pick. */
  audioOutExt: 'mp3',
  videoOutExt: 'mp4',
  vtrimMode: 'video',
  /** Merge tool: 'auto' picks videos when 2+ real videos exist, else audio. */
  mergeMode: 'auto',
  /** Chunk splitter: free-form length (no presets), remembered between visits. */
  chunkLen: 30,
  chunkUnit: 's',
  chunkMode: 'exact',
};

let canvas = null;
let ctx = null;
let player = null;
let resultPlayer = null;
let rafId = null;
let toastTimer = null;
let runSeq = 0;
let liveRunId = 0;
let elapsedTimer = null;
let elapsedStart = 0;

function toast(msg) {
  let t = document.getElementById('app-toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'app-toast';
    t.className = 'toast';
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

function activeFile() {
  return state.files.find((f) => f.id === state.activeId) || null;
}

/** Keep failed-run details on screen (toasts time out and swallow the cause). */
function showRunError(msg) {
  const box = $('audio-error');
  const text = $('audio-error-text');
  if (!box || !text) return;
  text.textContent = String(msg || 'Unknown error');
  box.classList.remove('hidden');
}
function clearRunError() {
  const box = $('audio-error');
  if (box) box.classList.add('hidden');
}

function bucketCount() {
  const w = canvas ? canvas.clientWidth : 600;
  return Math.max(240, Math.min(3200, Math.floor(w * 1.5)));
}

function snapTime(item, t) {
  const max = item.duration || 0;
  const snapped = item.sampleRate ? frameSnap(t, item.sampleRate) : Math.round(t * 100) / 100;
  return Math.max(0, Math.min(max, snapped));
}

function baseName(name) {
  return String(name).replace(/\.[^.]+$/, '') || 'audio';
}

function fmtOutExt() {
  return $('audio-out-ext').value;
}

/** vtrim in video mode is the only tool that writes a container via the shared select. */
function vtrimVideoOut() {
  return state.tool === 'vtrim' && state.vtrimMode === 'video';
}

/** Chunking a real video uses the shared container select (like Trim Video). */
function chunkVideoOut() {
  return state.tool === 'chunk' && hasVideoTrack(activeFile());
}

/** Merge mode: explicit choice, or auto = videos when at least two qualify. */
function mergeGroups() {
  const audio = [];
  const video = [];
  for (const f of state.files) {
    if (f.isImage) continue;
    if (hasVideoTrack(f)) video.push(f);
    else audio.push(f);
  }
  return { audio, video };
}

function effectiveMergeMode() {
  const g = mergeGroups();
  const videoOk = g.video.length >= 2;
  const audioOk = g.audio.length >= 2;
  const want = state.mergeMode;
  if (want === 'video') return videoOk ? 'video' : (audioOk ? 'audio' : 'video');
  if (want === 'audio') return audioOk ? 'audio' : (videoOk ? 'video' : 'audio');
  return videoOk ? 'video' : 'audio';
}

/** Merging real videos writes a video container via the shared select. */
function mergeVideoOut() {
  return state.tool === 'merge' && effectiveMergeMode() === 'video';
}

/** Tools that always write a video container (so the shared output select
 *  offers containers and the bitrate group is hidden). Change Speed is
 *  adaptive: it writes a container for a real video, audio for an audio file. */
function isVideoToolOut() {
  if (state.tool === 'vspeed') return hasVideoTrack(activeFile());
  return vtrimVideoOut() || chunkVideoOut() || mergeVideoOut() || ['vmute', 'vrotate', 'vcompress', 'vgif', 'vslideshow', 'vreplace', 'vframes'].includes(state.tool);
}

/**
 * The shared output-format select is reused for audio and video outputs so
 * there is still only one control in the run row. Options follow the active
 * tool/mode, and each mode remembers its own pick.
 */
function updateOutExtOptions() {
  const sel = $('audio-out-ext');
  if (!sel) return;
  const video = isVideoToolOut();
  const mergeVideo = mergeVideoOut();
  const fullList = video ? ops.VIDEO_OUT_FORMATS : ops.AUDIO_OUT_FORMATS;
  const list = mergeVideo ? ops.VIDEO_MERGE_OUT_FORMATS : fullList;
  const want = video ? state.videoOutExt : state.audioOutExt;
  const item = activeFile();
  // Default a video output to the source container (the always-safe copy target).
  const def = !video ? null : state.tool === 'vslideshow' || mergeVideo ? 'mp4' : item && item.isVideo ? item.ext : null;
  const remembered = want && list.some((f) => f.ext === want) ? want : null;
  const value = remembered || (def && list.some((f) => f.ext === def) ? def : list[0].ext);
  sel.innerHTML = list.map((f) => `<option value="${f.ext}">${f.label}</option>`).join('');
  sel.value = value;
  if (video) state.videoOutExt = value;
  else state.audioOutExt = value;
  updateBitrateVisibility();
}

function bitrate() {
  return parseInt($('audio-bitrate').value, 10) || 192;
}

function engineNote(msg) {
  const el = $('audio-engine-note');
  if (el) el.textContent = msg;
}

/** Download the ~31 MB core in the background so the first Process/Preview is fast. */
async function preloadAudioEngine() {
  if (isFFmpegLoaded()) {
    engineNote('Engine ready - processing starts instantly.');
    return;
  }
  engineNote('Preparing the audio engine in the background (~31 MB, once per browser)…');
  try {
    await getFFmpeg((frac) => {
      // getFFmpeg reports coarse stages (0/10/30), not bytes - show words, not a fake %.
      engineNote(`Preparing the audio engine… ${frac >= 30 ? 'almost ready' : frac >= 10 ? 'downloading core' : 'starting'}`);
    });
    engineNote('Engine ready - processing starts instantly.');
    if (!document.getElementById('tab-content-audio').classList.contains('hidden')) {
      toast('Audio engine ready.');
    }
  } catch (err) {
    engineNote('');
    console.warn('Engine preload failed (will retry on first use):', err);
  }
}

function startElapsed() {
  stopElapsed();
  elapsedStart = Date.now();
  const el = $('audio-elapsed');
  if (el) el.textContent = '';
  elapsedTimer = setInterval(() => {
    const target = $('audio-elapsed');
    if (target) target.textContent = `${Math.round((Date.now() - elapsedStart) / 1000)}s elapsed`;
  }, 1000);
}

function stopElapsed() {
  if (elapsedTimer) clearInterval(elapsedTimer);
  elapsedTimer = null;
  const el = $('audio-elapsed');
  if (el) el.textContent = '';
}

/**
 * Give up on the live run: drop the engine (its worker may be hung or
 * poisoned - the next call reloads fresh), hide progress, re-enable the UI,
 * and ignore whatever the abandoned run eventually resolves with.
 */
function cancelAudioRun() {
  if (!liveRunId) return;
  liveRunId = 0;
  resetFFmpegEngine();
  stopElapsed();
  $('audio-progress').classList.add('hidden');
  $('audio-run').disabled = false;
  $('audio-cancel').classList.add('hidden');
  toast('Run cancelled.');
}

// ============================================
// Setup
// ============================================
export function setupAudioTab() {
  const zone = $('audio-upload-zone');
  const input = $('audio-file-input');

  canvas = $('audio-canvas');
  ctx = canvas.getContext('2d');

  zone.addEventListener('click', (e) => {
    if (e.target.closest('input, select, textarea, button, a')) return;
    input.click();
  });
  zone.addEventListener('dragover', (e) => {
    e.preventDefault();
    zone.classList.add('drag-over');
  });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('drag-over');
    addFiles(Array.from(e.dataTransfer.files || []));
  });
  input.addEventListener('change', () => {
    addFiles(Array.from(input.files || []));
    input.value = '';
  });

  $('audio-add-more').addEventListener('click', () => input.click());

  const errCopy = $('audio-error-copy');
  if (errCopy) {
    errCopy.addEventListener('click', async () => {
      const txt = ($('audio-error-text') || {}).textContent || '';
      if (!txt) return;
      try { await navigator.clipboard.writeText(txt); toast('Error details copied'); }
      catch { toast('Clipboard blocked - select the text manually'); }
    });
  }

  // Multi-file drop anywhere in the workspace, so adding more files never
  // requires going back to the (hidden) upload zone.
  const workspace = $('audio-workspace');
  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  workspace.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    workspace.classList.add('drop-active');
  });
  workspace.addEventListener('dragleave', (e) => {
    if (e.target === workspace) workspace.classList.remove('drop-active');
  });
  workspace.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    workspace.classList.remove('drop-active');
    addFiles(Array.from(e.dataTransfer.files || []));
  });
  // Stop the browser from navigating away / opening files dropped outside a zone.
  ['dragover', 'drop'].forEach((t) => {
    window.addEventListener(t, (e) => { if (hasFiles(e)) e.preventDefault(); });
  });

  // Output format / bitrate
  const sel = $('audio-out-ext');
  sel.addEventListener('change', () => {
    if (isVideoToolOut()) state.videoOutExt = sel.value;
    else state.audioOutExt = sel.value;
    updateBitrateVisibility();
    renderTools();
    renderPanel();
  });
  $('audio-bitrate').innerHTML = ops.BITRATES.map((b) => `<option value="${b}"${b === 192 ? ' selected' : ''}>${b} kbps</option>`).join('');
  $('audio-bitrate').addEventListener('change', renderPanel);
  updateOutExtOptions();

  // Tools
  $('audio-toolbar').addEventListener('click', (e) => {
    const btn = e.target.closest('.audio-tool-btn');
    if (!btn || btn.disabled) return;
    state.tool = btn.dataset.tool;
    updateOutExtOptions();
    renderTools();
    renderPanel();
    revealPanel($('audio-tool-panel'));
  });
  // Shorter rail labels on phones (rail only - the open panel is untouched,
  // so no input state is ever lost on rotate/resize).
  if (window.matchMedia) {
    window.matchMedia('(max-width: 640px)').addEventListener('change', () => renderTools());
  }

  $('audio-run').addEventListener('click', runTool);
  $('audio-clear-results').addEventListener('click', () => armDelete('results-all'));
  $('audio-clear-files').addEventListener('click', () => armDelete('files-all'));
  $('audio-cancel').addEventListener('click', cancelAudioRun);
  // Results: tick files, then download the ticked set as one ZIP (or all).
  $('audio-select-all').addEventListener('change', () => {
    if ($('audio-select-all').checked) state.results.forEach((r) => state.selected.add(r.id));
    else state.selected.clear();
    renderResults();
  });
  $('audio-zip').addEventListener('click', zipSelected);

  // Warm up the engine on first tab open so Process/Preview rarely pay the
  // ~31 MB first-load cost at click time. One attempt only, silent unless it fails.
  document.getElementById('tab-btn-audio').addEventListener('click', preloadAudioEngine, { once: true });

  // Tapping anywhere else cancels an armed delete.
  document.addEventListener('pointerdown', (e) => {
    if (!state.confirm.kind) return;
    if (e.target.closest('.af-del, [data-act="remove"], [data-mv="rm"], #audio-clear-results, #audio-clear-files')) return;
    cancelArmedDelete();
  });

  // Transport
  $('audio-play').addEventListener('click', togglePlay);
  $('audio-preview-sel').addEventListener('click', previewSelection);

  // Result preview (video/image panel above the results list)
  $('audio-result-preview-close') && $('audio-result-preview-close').addEventListener('click', hideResultPreview);
  const resultVideoEl = $('audio-result-video');
  if (resultVideoEl) {
    ['play', 'pause', 'ended'].forEach((type) => resultVideoEl.addEventListener(type, syncResultPlayButtons));
  }

  // Waveform interaction
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('pointerleave', () => {
    if (!state.drag) canvas.style.cursor = '';
  });
  canvas.addEventListener('dblclick', () => {
    selectFull();
    draw();
    syncCutInputs();
    updateDenoiseProfileControl({ uncheckIfInvalid: true });
  });

  // Native video preview and the audio transport share one file: never play both at once.
  const videoPreview = $('audio-video-preview');
  if (videoPreview) {
    videoPreview.addEventListener('play', () => {
      if (player && !player.paused) {
        player.pause();
        setPlayIcon(false);
        stopTicker();
      }
      pauseResultPlayback();
    });
  }

  syncVideoPreview(null);

  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => {
      resizeCanvas();
      draw();
    }).observe(canvas);
  }
  window.addEventListener('resize', () => {
    resizeCanvas();
    draw();
  });

  window.__audioAddFiles = addFiles;
  // Read-only result accessor so automated checks can inspect real output bytes.
  window.__audioResults = () => state.results.map((r) => ({ name: r.name, mime: r.mime, size: r.size, url: r.url }));
  // Add a synthetic result (E2E checks for result previews without running FFmpeg).
  window.__audioAddResult = (name, bytes, mime = 'application/octet-stream') => {
    addResult(name, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), mime);
  };
  // Build (but do not download) the selected ZIP so checks can read the entries.
  window.__audioZip = (ids) => {
    const picked = Array.isArray(ids)
      ? state.results.filter((r) => ids.includes(r.id))
      : state.results.filter((r) => state.selected.has(r.id));
    return buildZipBlob(picked);
  };

  // Render the disabled tool rail + empty panel before any file is loaded.
  renderTools();
  renderPanel();
  renderResults();
}

function updateBitrateVisibility() {
  const ext = effectiveOutExt();
  const copies = isVideoToolOut() || state.tool === 'tags';
  $('audio-bitrate-group').classList.toggle('hidden', copies || ['wav', 'flac'].includes(ext));
}

/** Output extension actually used (denoise video mode keeps the container). */
function denoiseVideoOut() {
  // An audio-only .webm has no picture to keep: process it as audio.
  if (!hasVideoTrack(activeFile())) return false;
  const el = $('ao-dn-vout');
  return !el || el.value === 'video';
}

function effectiveOutExt() {
  const item = activeFile();
  if (state.tool === 'denoise' && item && hasVideoTrack(item) && denoiseVideoOut()) return item.ext;
  if (state.tool === 'tags' && item) return item.ext;
  return fmtOutExt();
}

function resizeCanvas() {
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || canvas.parentElement.clientWidth || 600;
  const h = canvas.clientHeight || 140;
  canvas.width = Math.max(1, Math.floor(w * dpr));
  canvas.height = Math.max(1, Math.floor(h * dpr));
}

/** Compute a video's real track presence once, without decoding frames. */
function probeVideoTrack(file) {
  return new Promise((resolve) => {
    let url = null;
    let done = false;
    let timer = null;
    const finish = (val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { if (url) URL.revokeObjectURL(url); } catch { /* ignore */ }
      resolve(val);
    };
    timer = setTimeout(() => finish(null), 6000);
    try {
      url = URL.createObjectURL(file);
      const v = document.createElement('video');
      // Some containers (HEVC phone clips, fragmented MP4s) report 0x0 at
      // `loadedmetadata` and only expose the size once a frame is ready. Only
      // `loadeddata` with a still-0x0 size really means "no picture track",
      // otherwise video tools would be disabled for perfectly good videos.
      v.preload = 'auto';
      v.muted = true;
      const check = () => {
        if (v.videoWidth && v.videoHeight) finish(true);
      };
      v.onloadedmetadata = check;
      v.onresize = check;
      v.oncanplay = check;
      v.onloadeddata = () => {
        check();
        if (!done) setTimeout(() => finish(false), 200);
      };
      v.onerror = () => finish(null); // unreadable here: fall back to the extension
      v.src = url;
    } catch {
      finish(null);
    }
  });
}

/** Frame size of one loaded video, or null when the browser cannot read it. */
function probeVideoDims(file) {
  return new Promise((resolve) => {
    let url = null;
    let v = null;
    let done = false;
    let timer = null;
    const finish = (val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { if (v) { v.removeAttribute('src'); v.load(); } } catch { /* ignore */ }
      try { if (url) URL.revokeObjectURL(url); } catch { /* ignore */ }
      resolve(val);
    };
    timer = setTimeout(() => finish(null), 6000);
    try {
      url = URL.createObjectURL(file);
      v = document.createElement('video');
      v.preload = 'auto';
      v.muted = true;
      const check = () => {
        if (v.videoWidth && v.videoHeight) finish({ width: v.videoWidth, height: v.videoHeight });
      };
      v.onloadedmetadata = check;
      v.onresize = check;
      v.oncanplay = check;
      v.onloadeddata = () => {
        check();
        if (!done) setTimeout(() => finish(null), 200);
      };
      v.onerror = () => finish(null);
      v.src = url;
    } catch {
      finish(null);
    }
  });
}

/** True only when the file really carries a picture track. Audio-only .webm
 *  (the app's own mic recordings) used to be treated as video, which made the
 *  denoise two-pass run map a missing video stream and fail outright. */
function hasVideoTrack(item) {
  return !!item && !!item.isVideo && item.hasVideo !== false;
}

/** Real duration of a produced part, read from its own metadata (null if unreadable). */
function probeBlobDuration(blob, isVideo) {
  return new Promise((resolve) => {
    let url = null;
    let done = false;
    let timer = null;
    const finish = (val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { if (url) URL.revokeObjectURL(url); } catch { /* ignore */ }
      resolve(val);
    };
    timer = setTimeout(() => finish(null), 6000);
    try {
      url = URL.createObjectURL(blob);
      const el = document.createElement(isVideo ? 'video' : 'audio');
      el.preload = 'metadata';
      el.muted = true;
      el.onloadedmetadata = () => finish(Number.isFinite(el.duration) ? el.duration : null);
      el.onerror = () => finish(null);
      el.src = url;
    } catch {
      finish(null);
    }
  });
}

/**
 * Measure produced parts in small batches - 100+ media elements at once would
 * stall the tab. Used to prune the muxer's 0.02s tail and to prove every part
 * really is under the user's limit.
 */
async function measureDurations(list, isVideo, onTick = () => {}) {
  const out = new Array(list.length).fill(null);
  const BATCH = 8;
  for (let i = 0; i < list.length; i += BATCH) {
    const slice = list.slice(i, i + BATCH);
    const vals = await Promise.all(slice.map((bytes) => probeBlobDuration(new Blob([bytes]), isVideo)));
    vals.forEach((v, j) => { out[i + j] = v; });
    onTick(Math.min(i + BATCH, list.length), list.length);
  }
  return out;
}

// ============================================
// File loading
// ============================================
function addFiles(list) {
  const accepted = [];
  const rejected = [];
  let tooBig = 0;
  let hefty = 0;
  for (const file of list) {
    const ext = ops.extOf(file.name);
    if (!ops.isSupportedInput(ext)) {
      rejected.push(file.name);
      continue;
    }
    // The wasm filesystem transiently holds ~2-3x the file size; huge files
    // hang or OOM the tab with no error. Refuse those, warn on merely big ones.
    if (ops.classifyAudioSize(file.size) === 'refuse') {
      tooBig++;
      continue;
    }
    if (ops.classifyAudioSize(file.size) === 'warn') hefty++;
    if (state.files.length >= MAX_FILES) break;
    accepted.push(file);
  }

  for (const file of accepted) {
    const ext = ops.extOf(file.name);
    state.files.push({
      id: ++state.seq,
      file,
      name: file.name,
      ext,
      size: file.size,
      isVideo: ops.isVideoExt(ext),
      isImage: ops.isImageExt(ext),
      hasVideo: null, // probed below for video containers; null = "assume video"
      duration: null,
      sampleRate: null,
      peaks: null,
      url: URL.createObjectURL(file),
    });
  }

  // A .webm/.mp4 without a picture track is audio in practice. Probe once so
  // video-only tools (Trim Video, video-out denoise) do not offer a run that
  // MUST fail, and so voice recordings can be merged/denoised as audio.
  for (const item of state.files) {
    if (!item.isVideo || item.hasVideo !== null) continue;
    probeVideoTrack(item.file).then((has) => {
      if (has === null) return;
      const live = state.files.find((f) => f.id === item.id);
      if (!live) return;
      live.hasVideo = has;
      renderFileList();
      renderTools();
      updateOutExtOptions();
      if (state.activeId === live.id) {
        renderPanel();
        syncVideoPreview(live);
      } else if (state.tool === 'merge') {
        renderPanel();
      }
    });
  }

  if (rejected.length) toast(`Unsupported: ${rejected.slice(0, 3).join(', ')}`);
  if (tooBig) toast(`Skipped ${tooBig} file(s) over 500 MB - too big for in-browser processing. Trim it first.`);
  if (hefty) toast('Large file(s) loaded - processing needs time and memory. The 8s preview is instant.');
  if (state.files.length >= MAX_FILES && accepted.length) toast(`Limit is ${MAX_FILES} files`);
  if (!accepted.length) return;

  $('audio-upload-zone').style.display = 'none';
  $('audio-workspace').classList.remove('hidden');

  renderFileList();
  // Keep the file the user is working on. Switching to the newest file would
  // reset the selection and the tool panel behind their back.
  if (state.activeId == null && state.files.length) {
    const keep = accepted.length ? state.files.find((f) => f.id === state.files[state.files.length - accepted.length].id) : state.files[0];
    setActive(keep.id);
  } else {
    updateOutExtOptions();
    renderTools();
    renderPanel();
  }
}

/**
 * Two-step delete shared by loaded files, the merge list and the results list:
 * first click arms the button, second click removes. Disarms after 5s.
 */
function armDelete(kind, id = null) {
  if (state.confirm.kind === kind && state.confirm.id === id) {
    clearTimeout(state.confirmTimer);
    state.confirm = { kind: null, id: null };
    if (kind === 'file') removeFile(id);
    else if (kind === 'result') removeResult(id);
    else if (kind === 'files-all') clearFiles();
    else if (kind === 'results-all') clearResults();
    return;
  }
  clearTimeout(state.confirmTimer);
  state.confirm = { kind, id };
  renderConfirmTargets();
  state.confirmTimer = setTimeout(() => {
    state.confirm = { kind: null, id: null };
    renderConfirmTargets();
  }, CONFIRM_TIMEOUT);
}

function cancelArmedDelete() {
  if (!state.confirm.kind) return;
  clearTimeout(state.confirmTimer);
  state.confirm = { kind: null, id: null };
  renderConfirmTargets();
}

/** Re-render whichever lists show an armed delete button. */
function renderConfirmTargets() {
  renderFileList();
  renderResults();
  updateClearButtons();
  if (state.tool === 'merge') renderPanel();
}

/** Keep the two "Clear all" buttons armed/label/disabled state in sync. */
function updateClearButtons() {
  const filesBtn = $('audio-clear-files');
  if (filesBtn) {
    const armed = state.confirm.kind === 'files-all';
    filesBtn.classList.toggle('armed', armed);
    filesBtn.textContent = armed ? '✓ Confirm clear all' : 'Clear all';
    filesBtn.disabled = !state.files.length;
    filesBtn.title = armed ? 'Click again to remove every loaded file' : 'Remove all loaded files';
  }
  const resultsBtn = $('audio-clear-results');
  if (resultsBtn) {
    const armed = state.confirm.kind === 'results-all';
    resultsBtn.classList.toggle('armed', armed);
    resultsBtn.textContent = armed ? '✓ Confirm clear all' : 'Clear all';
    resultsBtn.disabled = !state.results.length;
    resultsBtn.title = armed ? 'Click again to remove every result' : 'Remove all results';
  }
}

function removeFile(id) {
  const idx = state.files.findIndex((f) => f.id === id);
  if (idx === -1) return;
  const [gone] = state.files.splice(idx, 1);
  if (gone) URL.revokeObjectURL(gone.url);
  if (gone && gone.id === state.activeId) {
    state.activeId = null;
    const next = state.files[Math.min(idx, state.files.length - 1)];
    if (next) setActive(next.id);
  }

  renderFileList();
  if (state.tool === 'merge') updateOutExtOptions();
  renderTools();

  if (!state.files.length) {
    stopPlayback();
    syncVideoPreview(null);
    $('audio-workspace').classList.add('hidden');
    $('audio-upload-zone').style.display = '';
    state.sel = { start: 0, end: 0 };
    return;
  }
  draw();
  renderPanel();
}

/** Remove every loaded file at once and return to the upload screen. */
function clearFiles() {
  clearTimeout(state.confirmTimer);
  state.confirm = { kind: null, id: null };
  stopPlayback();
  syncVideoPreview(null);
  for (const f of state.files) URL.revokeObjectURL(f.url);
  state.files = [];
  state.activeId = null;
  state.sel = { start: 0, end: 0 };
  $('audio-workspace').classList.add('hidden');
  $('audio-upload-zone').style.display = '';
  renderFileList();
  renderTools();
}

function removeResult(id) {
  const idx = state.results.findIndex((r) => r.id === id);
  if (idx === -1) return;
  const [gone] = state.results.splice(idx, 1);
  if (gone) URL.revokeObjectURL(gone.url);
  state.selected.delete(id);
  if (resultPlayer && resultPlayer.dataset.id === String(id)) {
    resultPlayer.pause();
    resultPlayer.removeAttribute('src');
  }
  const previewBox = $('audio-result-preview');
  if (previewBox && previewBox.dataset.id === String(id)) hideResultPreview();
  renderResults();
}

function renderFileList() {
  const list = $('audio-file-list');
  $('audio-file-count').textContent = String(state.files.length);
  updateClearButtons();
  if (!state.files.length) {
    list.innerHTML = '<p class="audio-empty-note">No files loaded - drop them here or tap "+ Add files".</p>';
    return;
  }
  list.innerHTML = state.files
    .map((f) => {
      const dur = f.duration ? ` · ${formatTime(f.duration)}` : '';
      const armed = state.confirm.kind === 'file' && state.confirm.id === f.id;
      return `<div class="audio-file-chip${f.id === state.activeId ? ' active' : ''}" data-id="${f.id}" role="button" tabindex="0">
        <span class="af-icon">${hasVideoTrack(f) ? '🎬' : f.isImage ? '🖼' : '🎵'}</span>
        <span class="af-name" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</span>
        <span class="af-meta">${formatBytes(f.size)}${dur}</span>
        <button type="button" class="af-del${armed ? ' armed' : ''}" data-del="${f.id}"
          title="${armed ? 'Click again to delete' : 'Remove this file'}">${armed ? '✓ Delete' : '✕'}</button>
      </div>`;
    })
    .join('');

  list.querySelectorAll('.audio-file-chip').forEach((chip) => {
    const id = parseInt(chip.dataset.id, 10);
    chip.addEventListener('click', (e) => {
      if (e.target.closest('.af-del')) return;
      cancelArmedDelete();
      setActive(id);
    });
    chip.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setActive(id);
      }
    });
    chip.querySelector('.af-del').addEventListener('click', (e) => {
      e.stopPropagation();
      armDelete('file', id);
    });
  });
}

async function setActive(id) {
  const item = state.files.find((f) => f.id === id);
  if (!item) return;
  if (state.activeId === id) return;

  stopPlayback();
  state.activeId = id;
  syncVideoPreview(item);
  selectFull();
  renderFileList();
  updateOutExtOptions();
  renderTools();
  renderPanel();
  draw();

  const meta = $('audio-active-meta');
  if (item.isImage) {
    meta.textContent = `${item.name} · Image - no waveform. Drop more images for a slideshow, or turn a GIF into a video.`;
    $('audio-wave-note').classList.remove('hidden');
    draw();
    return;
  }
  meta.textContent = `Decoding waveform…`;
  try {
    await ensurePeaks(item, (frac, msg) => {
      meta.textContent = `${msg || 'Decoding…'} ${Math.round(frac * 100)}%`;
    });
    meta.textContent = `${item.name} · ${hasVideoTrack(item) ? 'Video' : 'Audio'} · ${formatTime(item.duration)} · ${item.sampleRate ? `${Math.round(item.sampleRate / 1000)} kHz · ` : ''}waveform via ${item.waveSource}`;
    $('audio-wave-note').classList.toggle('hidden', !!item.peaks);
    selectFull();
    renderFileList();
    updateOutExtOptions();
    renderTools();
    renderPanel();
    resizeCanvas();
    draw();
  } catch (err) {
    console.error('Waveform failed:', err);
    $('audio-wave-note').classList.remove('hidden');
    meta.textContent = `${item.name} · waveform unavailable (${err.message})`;
    renderTools();
    renderPanel();
  }
}

async function ensurePeaks(item, onProgress = () => {}) {
  if (item.peaks) return;

  if (item.size <= WEB_AUDIO_SKIP_BYTES) {
    try {
      const buf = await item.file.arrayBuffer();
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) {
        const ac = new Ctx();
        try {
          const decoded = await ac.decodeAudioData(buf);
          item.duration = decoded.duration;
          item.sampleRate = decoded.sampleRate;
          item.peaks = computePeaks(decoded, bucketCount());
          item.waveSource = 'Web Audio';
          return;
        } finally {
          ac.close();
        }
      }
    } catch (err) {
      console.warn('Web Audio decode failed, falling back to FFmpeg PCM:', err);
    }
  }

  onProgress(0.05, 'Large file - decoding waveform with FFmpeg…');
  const inName = fsName(`in.${item.ext}`);
  const outName = fsName('pcm.raw');
  const [res] = await runFFmpeg({
    args: ['-i', inName, '-f', 's16le', '-ac', '1', '-ar', String(PCM_FALLBACK_RATE), '-y', outName],
    inputs: [{ name: inName, file: item.file }],
    outputs: [{ name: outName }],
    onProgress,
  });

  const bytes = res.bytes.byteOffset % 2 === 0 ? res.bytes : new Uint8Array(res.bytes);
  const int16 = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
  item.peaks = computePeaksFromPcm(int16, bucketCount());
  item.duration = int16.length / PCM_FALLBACK_RATE;
  item.sampleRate = null;
  item.waveSource = 'FFmpeg PCM';
}

// ============================================
// Waveform + selection
// ============================================
const DRAG_THRESHOLD_PX = 3;
const PLAYHEAD_GRAB_PX = 8;

/** True when the current waveform selection is a usable noise-only profile. */
function denoiseProfileOk(item = activeFile()) {
  if (!item || !item.duration) return false;
  const len = state.sel.end - state.sel.start;
  return len >= 0.5 && len < item.duration * 0.5;
}

/**
 * Live-update the denoise "use selection as noise profile" checkbox without
 * re-rendering the tool panel (so other unsaved fields are kept).
 */
function updateDenoiseProfileControl({ uncheckIfInvalid = false } = {}) {
  const cb = $('ao-dn-profile');
  if (!cb) return;
  const ok = denoiseProfileOk();
  cb.disabled = !ok;
  if (!ok && uncheckIfInvalid) cb.checked = false;
  const note = $('ao-dn-profile-note');
  if (note) {
    note.textContent = ok
      ? ` (${ops.r3(state.sel.start)}s - ${ops.r3(state.sel.end)}s)`
      : ' (drag a short noise-only part first)';
  }
  const label = $('ao-dn-profile-label');
  if (label) {
    label.title = ok
      ? 'Use the selected noise-only stretch as the noise profile'
      : 'Drag a short noise-only stretch on the waveform first (at least 0.5s and less than half the file).';
  }
}

function selectFull() {
  const item = activeFile();
  state.sel = { start: 0, end: item && item.duration ? item.duration : 0 };
  updateDenoiseProfileControl({ uncheckIfInvalid: true });
}

/** Current playhead time, but only for the active file. */
function playTimeFor(item) {
  if (player && item && player.dataset.id === String(item.id)) {
    const t = Number(player.currentTime);
    return Number.isFinite(t) && t > 0 ? Math.min(t, item.duration || t) : 0;
  }
  return 0;
}

function draw() {
  if (!ctx || !canvas) return;
  resizeCanvas();
  const item = activeFile();
  const dpr = window.devicePixelRatio || 1;
  const playT = playTimeFor(item);
  drawWaveform(ctx, {
    peaks: item ? item.peaks : null,
    width: canvas.width / dpr,
    height: canvas.height / dpr,
    duration: item ? item.duration || 0 : 0,
    playRatio: item && item.duration ? Math.min(1, playT / item.duration) : 0,
    selStart: state.sel.start,
    selEnd: state.sel.end,
    dpr,
  });
  $('audio-time').textContent = `${formatTime(playT)} / ${formatTime(item ? item.duration : 0)}`;
}

/** Move the playhead to `t` seconds without changing the selection. */
function seekTo(t) {
  const item = activeFile();
  if (!item || !item.duration || item.isImage) return;
  const target = Math.max(0, Math.min(item.duration, t));
  const p = ensurePlayer();
  if (p.dataset.id !== String(item.id)) {
    p.src = item.url;
    p.dataset.id = String(item.id);
  }
  if (p.readyState === 0) p._pendingSeek = target;
  try {
    p.currentTime = target;
    if (p.readyState > 0) p._pendingSeek = null;
  } catch {
    /* metadata not ready yet - ensurePlayer applies _pendingSeek on loadedmetadata */
  }
  draw();
}

/** Cursor feedback: resize on playhead/selection edges, grab inside a range. */
function updateCanvasCursor(e) {
  if (!canvas || state.drag) return;
  const item = activeFile();
  if (!item || !item.duration) { canvas.style.cursor = ''; return; }
  const rect = canvas.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const dur = item.duration;
  let cursor = 'crosshair';
  if (!item.isImage && Math.abs(x - xAtTime(playTimeFor(item), rect.width, dur)) <= PLAYHEAD_GRAB_PX) {
    cursor = 'ew-resize';
  } else {
    const xs = xAtTime(state.sel.start, rect.width, dur);
    const xe = xAtTime(state.sel.end, rect.width, dur);
    const fullSel = state.sel.start <= 0.001 && state.sel.end >= dur - 0.001;
    if (!fullSel && xe - xs > 2) {
      if (Math.abs(x - xs) <= 10 || Math.abs(x - xe) <= 10) cursor = 'ew-resize';
      else if (x > xs && x < xe) cursor = 'grab';
    }
  }
  canvas.style.cursor = cursor;
}

function onPointerDown(e) {
  const item = activeFile();
  if (!item || !item.duration) return;
  const rect = canvas.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const t = timeAtX(x, rect.width, item.duration);
  const xs = xAtTime(state.sel.start, rect.width, item.duration);
  const xe = xAtTime(state.sel.end, rect.width, item.duration);
  const EDGE = 10;
  const hasRange = xe - xs > 2;
  // A full-length selection behaves like "no selection yet", otherwise every
  // drag would try to move a file-length region and get clamped to a no-op.
  const fullSel = state.sel.start <= 0.001 && (!item.duration || state.sel.end >= item.duration - 0.001);
  const playX = xAtTime(playTimeFor(item), rect.width, item.duration);

  let mode = 'new';
  if (!item.isImage && Math.abs(x - playX) <= PLAYHEAD_GRAB_PX) {
    mode = 'seek'; // grab the running line to scrub anywhere
  } else if (!fullSel && hasRange) {
    if (Math.abs(x - xs) <= EDGE) mode = 'start';
    else if (Math.abs(x - xe) <= EDGE) mode = 'end';
    else if (t > state.sel.start && t < state.sel.end) mode = 'move';
  }

  state.drag = { mode, anchor: t, start0: state.sel.start, end0: state.sel.end, x0: x, moved: false };
  canvas.setPointerCapture(e.pointerId);
  if (mode === 'seek') updateCanvasCursor(e);
  draw();
}

function onPointerMove(e) {
  if (!state.drag) {
    updateCanvasCursor(e);
    return;
  }
  const drag = state.drag;
  const item = activeFile();
  if (!drag || !item || !item.duration) return;
  const rect = canvas.getBoundingClientRect();
  const t = timeAtX(e.clientX - rect.left, rect.width, item.duration);
  const dur = item.duration;

  if (drag.mode === 'seek') {
    drag.moved = true;
    seekTo(t);
    return;
  }

  // Wait for real movement before collapsing/moving a selection: a plain click
  // on the waveform is a seek, not a selection reset.
  if (!drag.moved && Math.abs(e.clientX - drag.x0) <= DRAG_THRESHOLD_PX) return;
  drag.moved = true;

  if (drag.mode === 'new') {
    state.sel = { start: Math.min(drag.anchor, t), end: Math.max(drag.anchor, t) };
  } else if (drag.mode === 'start') {
    state.sel = { start: Math.min(t, state.sel.end), end: state.sel.end };
  } else if (drag.mode === 'end') {
    state.sel = { start: state.sel.start, end: Math.max(t, state.sel.start) };
  } else {
    const span = drag.end0 - drag.start0;
    let s = drag.start0 + (t - drag.anchor);
    s = Math.max(0, Math.min(dur - span, s));
    state.sel = { start: s, end: s + span };
  }

  if (state.sel.end - state.sel.start < 0.005) {
    state.sel.start = snapTime(item, state.sel.start);
    state.sel.end = Math.max(state.sel.start + 0.005, snapTime(item, state.sel.end));
  }
  draw();
  syncCutInputs();
  updateDenoiseProfileControl();
}

function onPointerUp(e) {
  const drag = state.drag;
  if (!drag) return;
  state.drag = null;
  try { canvas.releasePointerCapture(e.pointerId); } catch { /* not captured */ }

  if (drag.mode === 'new' || drag.mode === 'move') {
    if (!drag.moved) {
      // A plain click jumps the playhead to that point without touching the selection.
      seekTo(drag.anchor);
      updateCanvasCursor(e);
      return;
    }
  }
  if (drag.mode === 'seek') {
    updateCanvasCursor(e);
    return;
  }

  if (drag.moved && state.sel.end - state.sel.start < 0.02) selectFull();
  draw();
  syncCutInputs();
  updateDenoiseProfileControl({ uncheckIfInvalid: true });
  updateCanvasCursor(e);
}

function syncCutInputs() {
  const s = $('ao-start');
  const en = $('ao-end');
  if (s && document.activeElement !== s) s.value = ops.r3(state.sel.start);
  if (en && document.activeElement !== en) en.value = ops.r3(state.sel.end);
}

// ============================================
// Playback
// ============================================
function ensurePlayer() {
  if (!player) {
    player = new Audio();
    player.preload = 'auto';
    player.addEventListener('ended', () => {
      setPlayIcon(false);
      stopTicker();
    });
    // A seek requested before metadata arrived is applied here.
    player.addEventListener('loadedmetadata', () => {
      if (typeof player._pendingSeek === 'number') {
        const t = player._pendingSeek;
        player._pendingSeek = null;
        try {
          player.currentTime = Math.min(t, Number.isFinite(player.duration) ? player.duration : t);
        } catch { /* ignore */ }
        draw();
      }
    });
  }
  return player;
}

function ticker() {
  const item = activeFile();
  if (player && item && $('audio-loop').checked && item.duration) {
    const { start, end } = state.sel;
    if (end > start && player.currentTime >= end) player.currentTime = start;
  }
  draw();
  rafId = requestAnimationFrame(ticker);
}

function startTicker() {
  stopTicker();
  rafId = requestAnimationFrame(ticker);
}

function stopTicker() {
  if (rafId) cancelAnimationFrame(rafId);
  rafId = null;
}

function setPlayIcon(playing) {
  $('audio-play').textContent = playing ? '⏸ Pause' : '▶ Play';
}

/** Show a native video player above the waveform for files with a picture track. */
function syncVideoPreview(item = activeFile()) {
  const v = $('audio-video-preview');
  if (!v) return;
  const show = !!(item && hasVideoTrack(item));
  if (!show) {
    if (!v.paused) v.pause();
    if (v.dataset.id) {
      v.removeAttribute('src');
      delete v.dataset.id;
      try { v.load(); } catch { /* ignore */ }
    }
    v.classList.add('hidden');
    return;
  }
  if (v.dataset.id !== String(item.id)) {
    if (!v.paused) v.pause();
    v.src = item.url;
    v.dataset.id = String(item.id);
    try { v.load(); } catch { /* ignore */ }
  }
  v.classList.remove('hidden');
}

function stopPlayback() {
  if (player) {
    player.pause();
    player.removeAttribute('src');
    player._pendingSeek = null;
  }
  stopTicker();
  setPlayIcon(false);
}

async function togglePlay() {
  const item = activeFile();
  if (!item) return;
  if (item.isImage) { toast('Images have no audio - use them in Slideshow or GIF → Video.'); return; }
  const p = ensurePlayer();
  if (!p.paused) {
    p.pause();
    setPlayIcon(false);
    stopTicker();
    return;
  }
  if (p.dataset.id !== String(item.id)) {
    p.src = item.url;
    p.dataset.id = String(item.id);
    p.currentTime = 0;
  }
  try {
    pauseResultPlayback();
    const v = $('audio-video-preview');
    if (v && !v.paused) v.pause();
    await p.play();
    setPlayIcon(true);
    startTicker();
  } catch (err) {
    toast('Preview not available for this format (' + (err.message || err) + ')');
  }
}

async function previewSelection() {
  const item = activeFile();
  if (!item || !item.duration) return;
  const p = ensurePlayer();
  if (p.dataset.id !== String(item.id)) {
    p.src = item.url;
    p.dataset.id = String(item.id);
  }
  p.currentTime = Math.max(0, state.sel.start);
  try {
    pauseResultPlayback();
    const v = $('audio-video-preview');
    if (v && !v.paused) v.pause();
    await p.play();
    setPlayIcon(true);
    startTicker();
  } catch (err) {
    toast('Preview not available (' + (err.message || err) + ')');
  }
}

// ============================================
// Tools UI
// ============================================
function renderTools() {
  const item = activeFile();
  const audioCount = state.files.filter((f) => !f.isImage && !hasVideoTrack(f)).length;
  const videoCount = state.files.filter((f) => hasVideoTrack(f)).length;
  const imageCount = state.files.filter((f) => f.isImage).length;
  const narrow = window.matchMedia && window.matchMedia('(max-width: 640px)').matches;
  const bar = $('audio-toolbar');
  bar.innerHTML = ops.TOOLS.map((t) => {
    let disabled = false;
    let why = '';
    if (item && item.isImage && t.id !== 'vgif' && t.id !== 'vslideshow') {
      disabled = true;
      why = 'Images can only go to Slideshow or GIF → Video - pick an audio or video file for the other tools.';
    } else if (t.needsVideo) {
      disabled = !hasVideoTrack(item);
      why = item && item.isVideo
        ? `This ${item.ext.toUpperCase()} has no picture track (audio-only) - use Cut/Merge for the sound, or load a real video.`
        : 'Load a video file with a picture track (MP4/MOV/MKV/AVI/WEBM) first.';
    } else if (t.needsGif) {
      disabled = !(item && item.ext === 'gif');
      why = 'Load an animated GIF first.';
    } else if (t.needsImages) {
      disabled = imageCount < t.needsImages;
      why = `Load at least ${t.needsImages} images to build a slideshow.`;
    } else if (t.id === 'merge') {
      disabled = audioCount < t.needsFiles && videoCount < t.needsFiles;
      why = 'Load at least 2 audio files or 2 videos to merge them.';
    } else if (t.needsFiles) {
      disabled = audioCount < t.needsFiles;
      why = `Load at least ${t.needsFiles} audio files to merge them.`;
    } else if (t.needsTaggable) {
      disabled = !(item && ops.isTaggable(item.ext));
      why = 'Tags work on MP3/M4A/AAC/OGG/OPUS/FLAC. For a video, run Extract Audio first, then tag the result.';
    }
    const title = disabled ? why : '';
    return `<button type="button" class="audio-tool-btn${state.tool === t.id ? ' active' : ''}" data-tool="${t.id}"${disabled ? ' disabled' : ''}${title ? ` title="${escapeHtml(title)}"` : ''}>${narrow && t.short ? t.short : t.label}</button>`;
  }).join('');
}

function renderPanel() {
  const el = $('audio-tool-panel');
  const item = activeFile();
  const dur = item && item.duration ? item.duration : 0;
  const maxAttr = dur ? ops.r3(dur) : '0';
  const losslessOk = item ? ops.canLosslessTrim(item.ext, fmtOutExt()) : false;
  const t = state.tool;
  // The denoise video mode disables the shared format select; restore it here
  // so no other tool inherits the disabled state.
  $('audio-out-ext').disabled = false;

  if (t === 'cut') {
    el.innerHTML = `
      <label class="control-label" for="ao-start">Start (seconds)</label>
      <input type="number" id="ao-start" class="form-input" step="0.01" min="0" max="${maxAttr}" value="${ops.r3(state.sel.start)}" />
      <label class="control-label" for="ao-end">End (seconds)</label>
      <input type="number" id="ao-end" class="form-input" step="0.01" min="0" max="${maxAttr}" value="${ops.r3(state.sel.end)}" />
      <label class="control-inline"><input type="checkbox" id="ao-lossless"${losslessOk ? ' checked' : '' }${losslessOk ? '' : ' disabled'}/> Lossless (no re-encode - instant, bit-exact)</label>
      <label class="control-label" for="ao-fadein">Fade in (s)</label>
      <input type="number" id="ao-fadein" class="form-input" step="0.1" min="0" max="30" value="0" />
      <label class="control-label" for="ao-fadeout">Fade out (s)</label>
      <input type="number" id="ao-fadeout" class="form-input" step="0.1" min="0" max="30" value="0" />
      <p class="field-hint">${losslessOk
        ? 'Lossless only works when the output format matches the input (MP3→MP3 etc.). Fades force a re-encode.'
        : 'Re-encode is used when formats differ or fades are set. MP3 can only be cut on frame boundaries (~26 ms).'}</p>`;
    const bind = () => {
      const s = parseFloat($('ao-start').value);
      const e = parseFloat($('ao-end').value);
      if (!Number.isNaN(s) && !Number.isNaN(e) && e > s) {
        state.sel = { start: s, end: e };
        draw();
      }
    };
    $('ao-start').addEventListener('input', bind);
    $('ao-end').addEventListener('input', bind);
    if (!losslessOk) {
      $('ao-lossless').addEventListener('change', () => {
        toast('Lossless needs the same input and output format - picked a re-encode instead.');
      });
    }
    return;
  }

  if (t === 'chunk') {
    const src = item ? item.ext : '';
    const video = hasVideoTrack(item);
    const copyOk = video && ops.canLosslessVideoTrim(src, fmtOutExt());
    if (!video || !copyOk) state.chunkMode = 'exact';
    const mode = video ? state.chunkMode : 'exact';
    const unit = state.chunkUnit === 'min' ? 'min' : 's';
    const value = Number(state.chunkLen) > 0 ? state.chunkLen : 30;
    el.innerHTML = `
      <label class="control-label" for="ao-ch-len">Maximum length of each part</label>
      <div class="chunk-len-row">
        <input id="ao-ch-len" class="form-input" type="number" inputmode="decimal"
          min="${ops.CHUNK_MIN_SECONDS}" step="any" value="${value}" />
        <select id="ao-ch-unit" class="form-select">
          <option value="s"${unit === 's' ? ' selected' : ''}>seconds</option>
          <option value="min"${unit === 'min' ? ' selected' : ''}>minutes</option>
        </select>
      </div>
      ${video ? `
        <label class="control-label">Cut mode</label>
        <div class="seg-row">
          <button type="button" class="seg-btn${mode === 'exact' ? ' active' : ''}" data-chmode="exact">🎯 Exact length</button>
          <button type="button" class="seg-btn${mode === 'fast' ? ' active' : ''}" data-chmode="fast"${copyOk ? '' : ` disabled title="Fast copy needs the source container (or MKV) - ${src.toUpperCase()} cannot stream-copy into ${fmtOutExt().toUpperCase()}."`}>⚡ Fast (keyframes)</button>
        </div>` : ''}
      <p class="field-hint" id="ao-ch-est"></p>
      <p class="field-hint" id="ao-ch-why"></p>`;

    const syncState = () => {
      const v = parseFloat($('ao-ch-len').value);
      if (Number.isFinite(v) && v > 0) state.chunkLen = v;
      state.chunkUnit = $('ao-ch-unit').value === 'min' ? 'min' : 's';
    };
    $('ao-ch-len').addEventListener('input', () => { syncState(); chunkEstimate(); });
    $('ao-ch-unit').addEventListener('change', () => { syncState(); chunkEstimate(); });
    el.querySelectorAll('[data-chmode]').forEach((b) => {
      b.addEventListener('click', () => {
        if (b.disabled) return;
        state.chunkMode = b.dataset.chmode;
        syncState();
        renderPanel();
      });
    });
    chunkEstimate();
    return;
  }

  if (t === 'vtrim') {
    const item2 = activeFile();
    const src = item2 ? item2.ext : '';
    const videoMode = state.vtrimMode === 'video';
    const copyOk = videoMode && ops.canLosslessVideoTrim(src, fmtOutExt());
    el.innerHTML = `
      <label class="control-label">Output</label>
      <div class="seg-row">
        <button type="button" class="seg-btn${videoMode ? ' active' : ''}" data-vmode="video">🎞 Video (lossless cut)</button>
        <button type="button" class="seg-btn${videoMode ? '' : ' active'}" data-vmode="audio">🎵 Audio only</button>
      </div>
      <label class="control-label" for="ao-vstart">Start (seconds)</label>
      <input type="number" id="ao-vstart" class="form-input" step="0.01" min="0" max="${maxAttr}" value="${ops.r3(state.sel.start)}" />
      <label class="control-label" for="ao-vend">End (seconds)</label>
      <input type="number" id="ao-vend" class="form-input" step="0.01" min="0" max="${maxAttr}" value="${ops.r3(state.sel.end)}" />
      <div class="option-button-group">
        <button type="button" class="btn-secondary btn-mini" data-vsel="sel">↔ Use waveform selection</button>
        <button type="button" class="btn-secondary btn-mini" data-vsel="first15">⏱ First 15s</button>
        <button type="button" class="btn-secondary btn-mini" data-vsel="last15">⏱ Last 15s</button>
      </div>
      ${videoMode ? `<label class="control-inline"><input type="checkbox" id="ao-vaudio" checked /> Keep the audio track</label>` : ''}
      <p class="field-hint">${videoMode
        ? (copyOk
          ? `Lossless stream copy into <b>${fmtOutExt().toUpperCase()}</b> - instant, no quality loss. The clip can start up to one keyframe early (GOP length), which is the trade for not re-encoding.`
          : `A <b>${src.toUpperCase()}</b> file cannot be stream-copied into <b>${fmtOutExt().toUpperCase()}</b>. Pick the source container (or MKV, which accepts anything), or switch to Audio only.`)
        : 'Audio only: same trimming and re-encoding rules as the Cut tool. To change the video format, use the File Converter tab.'}</p>`;
    const applyTimes = (s, e2) => {
      state.sel = { start: s, end: e2 };
      draw();
      renderPanel();
    };
    const bindTimes = () => {
      const s = parseFloat($('ao-vstart').value);
      const e2 = parseFloat($('ao-vend').value);
      if (!Number.isNaN(s) && !Number.isNaN(e2) && e2 > s) {
        state.sel = { start: s, end: e2 };
        draw();
      }
    };
    $('ao-vstart').addEventListener('input', bindTimes);
    $('ao-vend').addEventListener('input', bindTimes);
    el.querySelectorAll('[data-vmode]').forEach((b) => {
      b.addEventListener('click', () => {
        state.vtrimMode = b.dataset.vmode;
        updateOutExtOptions();
        renderTools();
        renderPanel();
      });
    });
    el.querySelectorAll('[data-vsel]').forEach((b) => {
      b.addEventListener('click', () => {
        const d = item2 && item2.duration ? item2.duration : 0;
        if (b.dataset.vsel === 'first15') applyTimes(0, Math.min(d || 15, 15));
        else if (b.dataset.vsel === 'last15') applyTimes(Math.max(0, (d || 15) - 15), d || 15);
        else if (state.sel.end > state.sel.start) applyTimes(state.sel.start, state.sel.end);
        else toast('Drag a selection on the waveform first.');
      });
    });
    return;
  }

  if (t === 'merge') {
    const mode = effectiveMergeMode();
    const mergeVideo = mode === 'video';
    const groups = mergeGroups();
    const images = state.files.filter((f) => f.isImage);
    const picked = mergeVideo ? groups.video : groups.audio;
    const outLabel = effectiveOutExt().toUpperCase();
    const other = mergeVideo ? groups.audio : groups.video;
    const skip = [];
    if (other.length) {
      skip.push(mergeVideo
        ? `${other.length} audio file${other.length === 1 ? '' : 's'} skipped - switch to Audio to merge them.`
        : `${other.length} video file${other.length === 1 ? '' : 's'} skipped - switch to Video to join them, or use Extract Audio first.`);
    }
    if (images.length) skip.push(`${images.length} image${images.length === 1 ? '' : 's'} skipped - they belong in Slideshow.`);
    const hint = mergeVideo
      ? `Joins ${picked.length} video${picked.length === 1 ? '' : 's'} end to end into one ${outLabel} file. Each clip is letterboxed onto one shared canvas at 30 fps (H.264/AAC) so mixed sizes and codecs still join cleanly; clips without sound get a silent track.`
      : `Merges ${picked.length} audio file${picked.length === 1 ? '' : 's'} into one track, re-encoded to the chosen format so mixed sources still join cleanly.`;
    el.innerHTML = `
      <label class="control-label">What to merge</label>
      <div class="seg-row">
        <button type="button" class="seg-btn${mergeVideo ? '' : ' active'}" data-mmode="audio"${groups.audio.length < 2 ? ' disabled' : ''}>🎵 Merge audio (${groups.audio.length})</button>
        <button type="button" class="seg-btn${mergeVideo ? ' active' : ''}" data-mmode="video"${groups.video.length < 2 ? ' disabled' : ''}>🎞 Merge video (${groups.video.length})</button>
      </div>
      <label class="control-label">Merge order (top to bottom)</label>
      ${state.files.map((f, i) => {
          const armed = state.confirm.kind === 'file' && state.confirm.id === f.id;
          let meta;
          if (f.isImage) meta = 'image - skipped';
          else if (mergeVideo) meta = hasVideoTrack(f) ? `video · ${formatBytes(f.size)}` : 'audio - skipped in video merge';
          else meta = hasVideoTrack(f) ? 'video - skipped in audio merge' : `audio · ${formatBytes(f.size)}`;
          return `<div class="audio-result${armed ? ' armed' : ''}">
          <span class="ar-name">${i + 1}. ${escapeHtml(f.name)}</span>
          <span class="ar-meta">${meta}</span>
          <span class="ar-actions">
            <button type="button" class="btn-secondary btn-mini" data-mv="up" data-i="${i}"${i === 0 ? ' disabled' : ''}>↑</button>
            <button type="button" class="btn-secondary btn-mini" data-mv="down" data-i="${i}"${i === state.files.length - 1 ? ' disabled' : ''}>↓</button>
            <button type="button" class="btn-secondary btn-mini${armed ? ' armed' : ''}" data-mv="rm" data-i="${i}"
              title="${armed ? 'Click again to remove this file' : 'Remove this file from the list'}">${armed ? '✓ Delete' : '✕'}</button>
          </span>
        </div>`;
        }).join('')}
      <p class="field-hint">${hint}${skip.length ? ' ' + skip.join(' ') : ''}</p>`;
    el.querySelectorAll('[data-mmode]').forEach((b) => {
      b.addEventListener('click', () => {
        if (b.disabled) return;
        state.mergeMode = b.dataset.mmode;
        updateOutExtOptions();
        renderTools();
        renderPanel();
      });
    });
    el.querySelectorAll('[data-mv]').forEach((b) => {
      b.addEventListener('click', () => {
        const i = parseInt(b.dataset.i, 10);
        const mv = b.dataset.mv;
        if (mv === 'up' && i > 0) [state.files[i - 1], state.files[i]] = [state.files[i], state.files[i - 1]];
        else if (mv === 'down' && i < state.files.length - 1) [state.files[i + 1], state.files[i]] = [state.files[i], state.files[i + 1]];
        else if (mv === 'rm') {
          armDelete('file', state.files[i].id);
          return;
        }
        renderFileList();
        renderTools();
        renderPanel();
      });
    });
    return;
  }

  if (t === 'fade') {
    el.innerHTML = `
      <label class="control-label" for="ao-fadein">Fade in (s)</label>
      <input type="number" id="ao-fadein" class="form-input" step="0.1" min="0" max="30" value="2" />
      <label class="control-label" for="ao-fadeout">Fade out (s)</label>
      <input type="number" id="ao-fadeout" class="form-input" step="0.1" min="0" max="30" value="3" />
      <p class="field-hint">Applies to the whole file (${formatTime(dur)}). Re-encodes the audio.</p>`;
    return;
  }

  if (t === 'normalize') {
    el.innerHTML = `
      <label class="control-label" for="ao-mode">Mode</label>
      <select id="ao-mode" class="form-select">
        <option value="loudnorm" selected>Loudness normalize (broadcast target)</option>
        <option value="gain">Simple gain (dB)</option>
      </select>
      <div id="ao-loud-row">
        <label class="control-label" for="ao-lufs">Target loudness (LUFS)</label>
        <input type="number" id="ao-lufs" class="form-input" step="0.5" min="-30" max="-5" value="-14" />
        <label class="control-label" for="ao-ceiling">True peak ceiling (dBTP)</label>
        <input type="number" id="ao-ceiling" class="form-input" step="0.5" min="-9" max="0" value="-1.5" />
      </div>
      <div id="ao-gain-row" class="hidden">
        <label class="control-label" for="ao-gain">Gain (dB)</label>
        <input type="number" id="ao-gain" class="form-input" step="0.5" min="-24" max="24" value="0" />
      </div>
      <p class="field-hint">Loudness normalization evens out perceived volume but can flatten dynamics. Simple gain adds a fixed offset.</p>`;
    const sync = () => {
      const loud = $('ao-mode').value === 'loudnorm';
      $('ao-loud-row').classList.toggle('hidden', !loud);
      $('ao-gain-row').classList.toggle('hidden', loud);
    };
    $('ao-mode').addEventListener('change', sync);
    sync();
    return;
  }

  if (t === 'speed') {
    el.innerHTML = `
      <label class="control-label" for="ao-rate">Speed</label>
      <select id="ao-rate" class="form-select">
        ${[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((r) => `<option value="${r}"${r === 1 ? ' selected' : ''}>${r}×</option>`).join('')}
      </select>
      <label class="control-label" for="ao-pitch">Pitch shift (semitones)</label>
      <select id="ao-pitch" class="form-select">
        ${[-12, -7, -5, -3, -1, 0, 1, 3, 5, 7, 12].map((s) => `<option value="${s}"${s === 0 ? ' selected' : ''}>${s > 0 ? '+' : ''}${s}</option>`).join('')}
      </select>
      <p class="field-hint">Changing speed also changes pitch by default. Add a pitch value only when you want to correct it (e.g. 2× speed + -12 semitones).</p>`;
    return;
  }

  if (t === 'extract') {
    const noPicture = !hasVideoTrack(item);
    el.innerHTML = noPicture
      ? `<p class="field-hint">Pulls the audio out of <b>${escapeHtml(item ? item.name : '')}</b>. This file has no picture track, so it is already audio - Extract simply re-encodes it to your chosen format.</p>`
      : `<p class="field-hint">Pulls the audio track out of <b>${escapeHtml(item ? item.name : '')}</b> and saves it as your chosen audio format. The video is discarded.</p>`;
    return;
  }

  if (t === 'silence') {
    el.innerHTML = `
      <label class="control-label" for="ao-threshold">Silence threshold (dB)</label>
      <input type="number" id="ao-threshold" class="form-input" step="1" min="-90" max="0" value="-45" />
      <label class="control-label" for="ao-minsil">Minimum silence length (s)</label>
      <input type="number" id="ao-minsil" class="form-input" step="0.1" min="0.05" max="10" value="0.4" />
      <label class="control-label" for="ao-pad">Keep padding (s)</label>
      <input type="number" id="ao-pad" class="form-input" step="0.05" min="0" max="2" value="0.15" />
      <p class="field-hint">Trims leading and trailing silence (voice memo clean-up) and keeps a little padding so words are not clipped. Silences in the middle of the track are left alone.</p>`;
    return;
  }

  if (t === 'reverse') {
    el.innerHTML = `<p class="field-hint">Reverses the whole audio. The browser engine holds the track in memory, so very long files may run out of memory.</p>`;
    return;
  }

  if (t === 'karaoke') {
    el.innerHTML = `<p class="field-hint">Reduces dead-centre vocals (mid/side cancel). Stereo recordings only.</p>` +
      `<label class="control-label">Intensity (0.3 to 1.5)</label>` +
      `<input type="number" id="ao-ka-int" class="form-input" step="0.05" min="0.3" max="1.5" value="0.5" />` +
      `<label class="control-inline"><input type="checkbox" id="ao-ka-hp" checked /> Cut rumble first (highpass 180 Hz)</label>` +
      `<p class="field-hint">Honest limits: also softens drums, bass and duplicate content between channels, so it gets thinner. Mono files give almost no effect. Measured centre drop around 15 dB on a dead-centre 440 Hz tone.</p>`;
    return;
  }

  if (t === 'ringtone') {
    const m = activeFile();
    const maxA = m && m.duration ? ops.r3(m.duration) : '0';
    const selEndDefault = (m && m.duration && m.duration > 30) ? '30' : maxA;
    el.innerHTML =
      `<label class="control-label" for="ao-ri-s">Start (seconds)</label>` +
      `<input type="number" id="ao-ri-s" class="form-input" step="0.01" min="0" max="${maxA}" value="${ops.r3(state.sel.start)}" />` +
      `<label class="control-label" for="ao-ri-e">End (seconds, <=30)</label>` +
      `<input type="number" id="ao-ri-e" class="form-input" step="0.01" min="0" max="${maxA}" value="${selEndDefault}" />` +
      `<p class="field-hint">Cuts the section, then 0.1s fade-in, 0.3s fade-out, loudness normalisation and 0.95 peak limiter.</p>`;
    return;
  }

  if (t === 'bpm') {
    el.innerHTML =
      `<h3 class="controls-title">BPM tap counter</h3>` +
      `<p class="field-hint">Press the button or hit space in rhythm. Outliers 35% from the mean are discarded. Pure browser, no upload.</p>` +
      `<div style="text-align:center;margin:12px 0"><button type="button" class="btn-primary btn-lg" id="ao-bpm-tap">Tap</button></div>` +
      `<p id="ao-bpm-out" style="text-align:center;font-size:1.6rem;font-weight:600">--</p>` +
      `<p id="ao-bpm-detail" class="field-hint" style="text-align:center">0 taps collected</p>` +
      `<div class="editor-actions"><button type="button" class="btn-secondary" id="ao-bpm-reset">Reset</button></div>`;
    let taps = [];
    let lastTap = 0;
    const showBpm = () => {
      const det = document.getElementById('ao-bpm-detail');
      if (taps.length < 2) { document.getElementById('ao-bpm-out').textContent = '--'; det.textContent = taps.length + ' taps collected'; return; }
      const ints = [];
      for (let i = 1; i < taps.length; i++) ints.push(taps[i] - taps[i - 1]);
      const mean = ints.reduce((a, b) => a + b, 0) / ints.length;
      const use = ints.filter((x) => Math.abs(x - mean) <= mean * 0.35);
      const final = (use.length ? use : ints).reduce((a, b) => a + b, 0) / (use.length || ints.length);
      document.getElementById('ao-bpm-out').textContent = Math.round(60000 / final) + ' BPM';
      det.textContent = use.length + '/' + ints.length + ' intervals used, ~' + Math.round(final) + ' ms per beat.';
    };
    const onTap = () => {
      const now = performance.now();
      if (!lastTap || now - lastTap > 4000) taps = [now];
      else taps.push(now);
      if (taps.length > 9) taps = taps.slice(-9);
      lastTap = now;
      showBpm();
      const btn = document.getElementById('ao-bpm-tap');
      btn.classList.add('armed');
      setTimeout(() => btn.classList.remove('armed'), 120);
    };
    document.getElementById('ao-bpm-tap').addEventListener('click', onTap);
    const keyH = (e) => { if (e.code === 'Space' && !e.target.closest('input,textarea,button')) { e.preventDefault(); onTap(); } };
    document.addEventListener('keydown', keyH);
    document.getElementById('ao-bpm-reset').addEventListener('click', () => { taps = []; lastTap = 0; showBpm(); });
    return;
  }




  if (t === 'record') {
    el.innerHTML =
      `<h3 class="controls-title">Record from microphone</h3>` +
      `<p class="field-hint">Records locally in your browser via the system mic. Supports choosing the input device when the browser allows it. Stops and adds the recording as a normal file. Max six minutes; re-encode afterwards for format/trim.</p>` +
      `<label class="control-label" for="ao-rec-device">Microphone</label>` +
      `<select id="ao-rec-device" class="form-select"></select>` +
      `<div class="option-button-group" style="margin-top:10px">` +
        `<button type="button" class="btn-primary" id="ao-rec-start">Start recording</button>` +
        `<button type="button" class="btn-secondary" id="ao-rec-stop" disabled>Stop</button>` +
      `</div>` +
      `<p id="ao-rec-status" class="field-hint" style="margin-top:8px">Not recording.</p>`;
    const status = $('ao-rec-status');
    const deviceSel = $('ao-rec-device');
    const populateDevices = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((t) => t.stop());
      } catch (err) {
        status.textContent = 'Microphone permission denied or unavailable: ' + (err && err.message ? err.message : err);
        return;
      }
      const devs = await navigator.mediaDevices.enumerateDevices();
      const mics = devs.filter((d) => d.kind === 'audioinput');
      deviceSel.innerHTML = mics.map((d, i) => `<option value="${d.deviceId}">${escapeHtml(d.label || 'Mic ' + (i + 1))}</option>`).join('');
      if (!mics.length) status.textContent = 'No microphone detected.';
    };
    populateDevices().catch((e) => { status.textContent = 'Device list failed: ' + e.message; });
    const startBtn = $('ao-rec-start');
    const stopBtn = $('ao-rec-stop');
    let rec = null, chunks = [], stream = null, startedAt = 0, tick = null;
    startBtn.addEventListener('click', async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: deviceSel.value ? { deviceId: { exact: deviceSel.value } } : true });
        const mt = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' :
                  MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '';
        rec = mt ? new MediaRecorder(stream, { mimeType: mt }) : new MediaRecorder(stream);
        chunks = [];
        rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
        rec.onstop = async () => {
          const type = rec.mimeType || 'audio/webm';
          const ext = type.includes('mp4') ? 'm4a' : 'webm';
          const blob = new Blob(chunks, { type });
          const file = new File([blob], `recording-${new Date().toISOString().replace(/[:.]/g, '-')}.${ext}`, { type });
          addFiles([file]);
          status.textContent = `Saved ${formatBytes(file.size)} - select it in the file list.`;
          stream.getTracks().forEach((t) => t.stop());
          stream = null;
        };
        rec.start(200);
        startedAt = Date.now();
        tick = setInterval(() => {
          const sec = (Date.now() - startedAt) / 1000;
          status.textContent = `Recording... ${sec.toFixed(1)}s${sec > 300 ? '  (auto stop at 6 min)' : ''}`;
        }, 250);
        setTimeout(() => { if (rec && rec.state === 'recording') stopBtn.click(); }, 360000);
        startBtn.disabled = true; stopBtn.disabled = false; stopBtn.classList.remove('hidden');
      } catch (err) {
        status.textContent = 'Recording failed: ' + (err && err.message ? err.message : err);
        if (stream) stream.getTracks().forEach((t) => t.stop());
      }
    });
    stopBtn.addEventListener('click', () => {
      if (rec && rec.state !== 'inactive') rec.stop();
      clearInterval(tick);
      tick = null;
      startBtn.disabled = false;
      stopBtn.disabled = true;
    });
    return;
  }

  if (t === 'screen') {
    const supported = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) && typeof MediaRecorder !== 'undefined';
    el.innerHTML =
      `<h3 class="controls-title">Record the screen</h3>` +
      `<p class="field-hint">Captures a screen, window or browser tab - your browser asks which one after you press Start. Everything stays on this device; the clip lands in the file list as a video. Max ten minutes per take.</p>` +
      (supported ? '' : `<p class="au-warn">This browser cannot capture the screen here (needs screen-capture + MediaRecorder - some WebViews and older browsers lack it).</p>`) +
      `<label class="control-inline"><input type="checkbox" id="ao-sc-audio" checked /> Capture audio too (system sound, where the browser offers it)</label>` +
      `<div class="option-button-group" style="margin-top:10px">` +
        `<button type="button" class="btn-primary" id="ao-sc-start"${supported ? '' : ' disabled'}>Start capture</button>` +
        `<button type="button" class="btn-secondary" id="ao-sc-wait" disabled>Cancel wait</button>` +
        `<button type="button" class="btn-secondary" id="ao-sc-stop" disabled>Stop</button>` +
      `</div>` +
      `<p id="ao-sc-status" class="field-hint" style="margin-top:8px">Not recording.</p>`;
    if (!supported) return;
    const status = $('ao-sc-status');
    const startBtn = $('ao-sc-start'), waitBtn = $('ao-sc-wait'), stopBtn = $('ao-sc-stop');
    let rec = null, chunks = [], stream = null, startedAt = 0, tick = null, waitToken = 0, capTimer = null;
    const setIdle = (msg) => {
      clearInterval(tick); tick = null;
      clearTimeout(capTimer); capTimer = null;
      startBtn.disabled = false; waitBtn.disabled = true; stopBtn.disabled = true;
      if (msg) status.textContent = msg;
    };
    const finish = (note) => {
      try {
        const type = (rec && rec.mimeType) || 'video/webm';
        const ext = /mp4/.test(type) ? 'mp4' : 'webm';
        const blob = new Blob(chunks, { type });
        if (blob.size > 0) {
          const file = new File([blob], `screen-${new Date().toISOString().replace(/[:.]/g, '-')}.${ext}`, { type });
          addFiles([file]);
          status.textContent = `Saved ${formatBytes(file.size)}${note ? ' - ' + note : ''} - select it in the file list.`;
        } else {
          status.textContent = 'Nothing was captured' + (note ? ` (${note})` : '') + '.';
        }
      } catch (err) {
        status.textContent = 'Save failed: ' + (err && err.message ? err.message : err);
      }
      if (stream) stream.getTracks().forEach((t) => t.stop());
      stream = null; rec = null; chunks = [];
      setIdle();
    };
    startBtn.addEventListener('click', async () => {
      const myWait = ++waitToken;
      startBtn.disabled = true; waitBtn.disabled = false;
      status.textContent = 'Waiting for you to pick a screen, window or tab…';
      let sc = null;
      try {
        sc = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: $('ao-sc-audio').checked });
      } catch (err) {
        if (myWait !== waitToken) return; // user cancelled the wait meanwhile
        setIdle('Screen pick cancelled or unavailable: ' + (err && err.message ? err.message : err));
        return;
      }
      if (myWait !== waitToken) { sc.getTracks().forEach((t) => t.stop()); return; } // picked after cancelling
      stream = sc;
      if ($('ao-sc-audio').checked && !stream.getAudioTracks().length) toast('This share has no audio track - recording video only.');
      const mt = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus') ? 'video/webm;codecs=vp8,opus' :
                 MediaRecorder.isTypeSupported('video/webm') ? 'video/webm' : '';
      try {
        rec = mt ? new MediaRecorder(stream, { mimeType: mt, videoBitsPerSecond: 2500000 }) : new MediaRecorder(stream);
      } catch (err) {
        setIdle('Recorder failed: ' + (err && err.message ? err.message : err));
        stream.getTracks().forEach((t) => t.stop());
        stream = null;
        return;
      }
      chunks = [];
      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onstop = () => finish();
      // Stopping the share from the browser bar saves whatever was captured.
      stream.getVideoTracks().forEach((tr) => { tr.onended = () => { if (rec && rec.state === 'recording') { rec.stop(); toast('Share ended - saved what was captured.'); } }; });
      rec.start(500);
      startedAt = Date.now();
      waitBtn.disabled = true; stopBtn.disabled = false;
      tick = setInterval(() => {
        const sec = (Date.now() - startedAt) / 1000;
        status.textContent = `Recording screen… ${sec.toFixed(0)}s / 600s max`;
      }, 500);
      capTimer = setTimeout(() => { if (rec && rec.state === 'recording') { rec.stop(); toast('Reached the 10-minute cap - saved.'); } }, 600000);
    });
    waitBtn.addEventListener('click', () => { waitToken++; setIdle('Screen pick cancelled.'); });
    stopBtn.addEventListener('click', () => { if (rec && rec.state !== 'inactive') rec.stop(); });
    return;
  }

  if (t === 'split') {
    const item = activeFile();
    el.innerHTML = `
      <p class="field-hint">Detects silence and exports each non-silent segment as its own result. Configure the cut limits below.</p>
      <label class="control-label" for="ao-sp-thr">Silence threshold (dB, default -40)</label>
      <input type="number" id="ao-sp-thr" class="form-input" step="1" value="-40" min="-80" max="0" />
      <label class="control-label" for="ao-sp-min">Minimum silence length (s)</label>
      <input type="number" id="ao-sp-min" class="form-input" step="0.1" value="0.4" min="0.1" max="10" />
      <label class="control-label" for="ao-sp-pad">Padding kept around each segment (s)</label>
      <input type="number" id="ao-sp-pad" class="form-input" step="0.05" value="0.08" min="0" max="1" />
      <p class="field-hint">Uses silencedetect plus FFmpeg cuts. A very loud or continuous track may yield a single segment (nothing to split).</p>`;
    return;
  }

  if (t === 'denoise') {
    const presets = Object.entries(ops.DENOISE_PRESETS)
      .map(([id, p]) => `<option value="${id}"${id === 'standard' ? ' selected' : ''}>${p.label} - ${p.desc}</option>`)
      .join('');
    const profOk = denoiseProfileOk(item);
    el.innerHTML = `
      <label class="control-label" for="ao-dn-preset">Cleanup strength</label>
      <select id="ao-dn-preset" class="form-select">${presets}</select>
      <label class="control-inline" id="ao-dn-profile-label" title="${profOk ? 'Use the selected noise-only stretch as the noise profile' : 'Drag a short noise-only stretch on the waveform first (at least 0.5s and less than half the file).'}"><input type="checkbox" id="ao-dn-profile"${profOk ? '' : ' disabled'} />
        Use the waveform selection as the noise profile<span id="ao-dn-profile-note">${profOk ? ` (${ops.r3(state.sel.start)}s - ${ops.r3(state.sel.end)}s)` : ' (drag a short noise-only part first)'}</span></label>
      <p class="field-hint">Pick a stretch with ONLY background noise in it (room tone, no speech or music) - like a noise profile. Whole-file selections are rejected.</p>
      ${item && hasVideoTrack(item) ? `
      <label class="control-label" for="ao-dn-vout">For this video, output</label>
      <select id="ao-dn-vout" class="form-select">
        <option value="video" selected>Same video with cleaned audio (.${item.ext})</option>
        <option value="audio">Audio only (uses the format below)</option>
      </select>` : item && item.isVideo ? `
      <p class="editor-hint">This file has no video track (audio-only ${item.ext.toUpperCase()}) - it is cleaned as audio in the format below.</p>` : ''}
      <details class="au-advanced">
        <summary>Advanced</summary>
        <label class="control-label" for="ao-dn-nr">Strength (<span class="range-val" id="ao-dn-nrv">12 dB</span>)</label>
        <input type="range" id="ao-dn-nr" min="1" max="30" step="1" value="12" />
        <label class="control-label" for="ao-dn-nf">Noise floor (dB)</label>
        <input type="number" id="ao-dn-nf" class="form-input" step="1" min="-50" max="-15" value="-25" />
        <label class="control-label" for="ao-dn-rf">Residual floor (dB)</label>
        <input type="number" id="ao-dn-rf" class="form-input" step="1" min="-80" max="-20" value="-50" />
        <label class="control-label" for="ao-dn-nt">Noise type</label>
        <select id="ao-dn-nt" class="form-select">
          <option value="white" selected>White (hiss, fan, room tone)</option>
          <option value="vinyl">Vinyl crackle</option>
          <option value="shellac">Shellac crackle</option>
        </select>
        <label class="control-inline"><input type="checkbox" id="ao-dn-tn" /> Track changing noise (can weaken cleanup on short files)</label>
        <label class="control-label" for="ao-dn-hp">Cut rumble below</label>
        <select id="ao-dn-hp" class="form-select">
          ${ops.HIGHPASS_CHOICES.map((f) => `<option value="${f}"${f === 80 ? ' selected' : ''}>${f === 0 ? 'Off' : f + ' Hz'}</option>`).join('')}
        </select>
        <label class="control-label" for="ao-dn-lp">Cut harsh highs above</label>
        <select id="ao-dn-lp" class="form-select">
          ${ops.LOWPASS_CHOICES.map((f) => `<option value="${f}"${f === 0 ? ' selected' : ''}>${f === 0 ? 'Off' : (f / 1000) + ' kHz'}</option>`).join('')}
        </select>
        <label class="control-inline"><input type="checkbox" id="ao-dn-norm" /> Normalize loudness after cleanup</label>
      </details>
      <label class="control-inline"><input type="checkbox" id="ao-dn-hear" /> Hear the removed noise instead (runs an 8s preview)</label>
      <div class="editor-actions">
        <button type="button" class="btn-secondary" id="ao-dn-preview">▶ Preview 8s</button>
      </div>
      ${dur && dur > ops.LONG_DENOISE_WARN_SECS ? `<p class="au-warn">⚠ ${Math.round(dur / 60)} min of audio - expect a few minutes of processing on phones. Try the 8s preview first.</p>` : ''}
      <p class="field-hint">Best on steady noise (hiss, hum, fan). Crowd babble and music bleed will not clean well.</p>`;
    const applyPreset = () => {
      const p = ops.DENOISE_PRESETS[$('ao-dn-preset').value] || ops.DENOISE_PRESETS.standard;
      $('ao-dn-nr').value = p.nr;
      $('ao-dn-nrv').textContent = `${p.nr} dB`;
      $('ao-dn-nf').value = p.nf;
      $('ao-dn-rf').value = p.rf;
      $('ao-dn-nt').value = p.nt;
      $('ao-dn-tn').checked = p.tn;
      $('ao-dn-hp').value = p.highpass;
      $('ao-dn-lp').value = p.lowpass;
    };
    $('ao-dn-preset').addEventListener('change', applyPreset);
    const markCustom = () => { $('ao-dn-preset').value = 'custom'; };
    ['ao-dn-nf', 'ao-dn-rf', 'ao-dn-nt', 'ao-dn-tn', 'ao-dn-hp', 'ao-dn-lp'].forEach((id) => {
      $(id).addEventListener('change', markCustom);
    });
    $('ao-dn-nr').addEventListener('input', () => {
      $('ao-dn-nrv').textContent = `${$('ao-dn-nr').value} dB`;
      markCustom();
    });
    if ($('ao-dn-vout')) {
      const syncFmt = () => {
        $('audio-out-ext').disabled = $('ao-dn-vout').value === 'video';
        updateBitrateVisibility();
      };
      $('ao-dn-vout').addEventListener('change', syncFmt);
      syncFmt();
    }
    $('ao-dn-preview').addEventListener('click', previewDenoise);
    return;
  }


  if (t === 'vmute') {
    const m = activeFile();
    el.innerHTML = `
      <p class="field-hint">Writes a new video without an audio track. The picture is stream-copied if the output container matches the source, otherwise re-encoded.</p>
      <label class="control-inline"><input type="checkbox" id="ao-vm-meta" checked /> Strip all metadata too</label>
      <p class="field-hint">Useful for trimming storage or sharing clips without sound.</p>`;
    return;
  }

  if (t === 'vrotate') {
    el.innerHTML = `
      <label class="control-label" for="ao-vr-mode">Transform</label>
      <select id="ao-vr-mode" class="form-select">
        <option value="cw">Rotate 90° clockwise</option>
        <option value="ccw">Rotate 90° counter-clockwise</option>
        <option value="180">Rotate 180°</option>
        <option value="flipH">Flip horizontally</option>
        <option value="flipV">Flip vertically</option>
      </select>
      <p class="field-hint">Re-encodes the picture (libx264 fast, CRF 22); the audio stream is copied untouched.</p>`;
    return;
  }

  if (t === 'vspeed') {
    const withPicture = hasVideoTrack(item);
    const rates = [0.25, 0.5, 0.75, 1.25, 1.5, 1.75, 2, 3, 4]
      .map((r) => `<option value="${r}">${r}x</option>`).join('');
    el.innerHTML = withPicture ? `
      <label class="control-label" for="ao-vsp-rate">Playback speed</label>
      <select id="ao-vsp-rate" class="form-select">${rates}</select>
      <label class="control-inline"><input type="checkbox" id="ao-vsp-audio" checked /> Adjust audio to match</label>
      <p class="field-hint">Re-encodes. Pick the option below to mute or leave the original audio.</p>` : `
      <label class="control-label" for="ao-vsp-rate">Playback speed</label>
      <select id="ao-vsp-rate" class="form-select">${rates}</select>
      <p class="field-hint">This is an audio file, so the output stays audio and only the tempo changes - the pitch is preserved. Use <b>Speed &amp; Pitch</b> if you want to shift the pitch too.</p>`;
    $('ao-vsp-rate').value = '1.25';
    return;
  }

  if (t === 'vcompress') {
    el.innerHTML = `
      <label class="control-label" for="ao-vc-target">Target height</label>
      <select id="ao-vc-target" class="form-select">
        <option value="720" selected>720p (good quality, moderate size)</option>
        <option value="480">480p (smallest, fine for chat)</option>
        <option value="360">360p (tiny)</option>
      </select>
      <label class="control-label" for="ao-vc-crf">CRF quality (${28})</label>
      <input type="range" id="ao-vc-crf" min="18" max="35" value="28" />
      <p class="field-hint">libx264 fast, AAC 96k, +faststart so it streams. Replaces the original entirely with the smaller file.</p>`;
    const crfOut = el.querySelector('label[for="ao-vc-crf"]');
    $('ao-vc-crf').addEventListener('input', (e) => { crfOut.textContent = 'CRF quality (' + e.target.value + ')'; });
    return;
  }

  if (t === 'vframes') {
    $('audio-out-ext').disabled = true;
    el.innerHTML = `
      <label class="control-label" for="ao-fr-every">One frame every (seconds)</label>
      <input type="number" id="ao-fr-every" class="form-input" step="0.5" min="0.5" max="10" value="2" />
      <p class="field-hint">Grabs PNG stills across the whole clip (at most ${ops.MAX_EXTRACT_FRAMES} frames - widen the step for long videos). Each picture is re-rendered at its timestamp, so there is no keyframe snap.</p>`;
    return;
  }

  if (t === 'vgif') {
    $('audio-out-ext').value = 'mp4';
    state.videoOutExt = 'mp4';
    $('audio-out-ext').disabled = true;
    el.innerHTML = `
      <label class="control-label" for="ao-gif-w">Output width</label>
      <select id="ao-gif-w" class="form-select">
        <option value="320">320 px (tiny)</option>
        <option value="480" selected>480 px (balanced)</option>
        <option value="640">640 px (large)</option>
      </select>
      <p class="field-hint">Converts the GIF to a universally playable <b>MP4</b> (H.264, faststart). Transparency is flattened onto black because MP4 has no alpha channel.</p>`;
    return;
  }

  if (t === 'vslideshow') {
    const simgs = state.files.filter((f) => f.isImage);
    const sauds = state.files.filter((f) => !f.isImage && !hasVideoTrack(f));
    el.innerHTML = `
      <p class="field-hint">Builds an MP4 from <b>${simgs.length}</b> loaded image${simgs.length === 1 ? '' : 's'}, in file-list order. Mixed portrait/landscape sources are padded onto one canvas.</p>
      <label class="control-label" for="ao-ss-secs">Seconds per photo</label>
      <input type="number" id="ao-ss-secs" class="form-input" step="0.5" min="0.5" max="10" value="2" />
      <label class="control-label" for="ao-ss-w">Video size</label>
      <select id="ao-ss-w" class="form-select">
        <option value="640">640x360</option>
        <option value="854">854x480</option>
        <option value="1280" selected>1280x720</option>
      </select>
      <label class="control-label" for="ao-ss-music">Background music (optional)</label>
      <select id="ao-ss-music" class="form-select">
        <option value="">None - silent slideshow</option>
        ${sauds.map((f) => `<option value="${f.id}">${escapeHtml(f.name)}</option>`).join('')}
      </select>
      <p class="field-hint">Re-encodes with libx264 (fast). At most 12 photos per run; a longer song is cut to the slideshow length.</p>`;
    return;
  }

  if (t === 'vreplace') {
    const rauds = state.files.filter((f) => !f.isImage && !hasVideoTrack(f));
    el.innerHTML = `
      <p class="field-hint">Swaps the video's soundtrack for one of your loaded audio files. The picture is stream-copied with no quality loss; the new track is re-encoded to fit the container (AAC/MP3/Vorbis), so even a WAV works.</p>
      <label class="control-label" for="ao-vr-audio">New soundtrack</label>
      <select id="ao-vr-audio" class="form-select">
        ${rauds.length ? rauds.map((f) => `<option value="${f.id}">${escapeHtml(f.name)}</option>`).join('') : '<option value="">Load an audio file first</option>'}
      </select>
      ${item ? `<p class="field-hint">Output container: <b>${fmtOutExt().toUpperCase()}</b>. Keep the source container (${item.ext.toUpperCase()}) or MKV for a guaranteed fit.</p>` : ''}`;
    return;
  }

  if (t === 'tags') {
    el.innerHTML = `
      <p class="field-hint">Rewrites ID3 tags without touching the audio data (stream copy). Output keeps the input format (<b>${item ? item.ext.toUpperCase() : ''}</b>).</p>
      <label class="control-label" for="ao-title">Title</label>
      <input type="text" id="ao-title" class="form-input" placeholder="Song title" />
      <label class="control-label" for="ao-artist">Artist</label>
      <input type="text" id="ao-artist" class="form-input" placeholder="Artist" />
      <label class="control-label" for="ao-album">Album</label>
      <input type="text" id="ao-album" class="form-input" placeholder="Album" />
      <label class="control-label" for="ao-genre">Genre</label>
      <input type="text" id="ao-genre" class="form-input" placeholder="Genre" />
      <label class="control-label" for="ao-year">Year</label>
      <input type="text" id="ao-year" class="form-input" placeholder="2026" />
      <label class="control-label" for="ao-comment">Comment</label>
      <input type="text" id="ao-comment" class="form-input" placeholder="Optional note" />`;
    return;
  }
}

function num(id, fallback = 0) {
  const el = $(id);
  if (!el) return fallback;
  const v = parseFloat(el.value);
  return Number.isNaN(v) ? fallback : v;
}

function chunkLimitSeconds() {
  const len = parseFloat((($('ao-ch-len') || {}).value));
  const factor = (($('ao-ch-unit') || {}).value) === 'min' ? 60 : 1;
  return Number.isFinite(len) ? len * factor : NaN;
}

/** Panel explanation of what will actually happen with the current settings. */
function chunkWhy(strategy, item, video) {
  const out = fmtOutExt().toUpperCase();
  if (strategy === 'audio-copy') {
    return `Lossless stream copy (${out}) - instant and bit-exact. Cuts follow the codec's frame grid (±26 ms).`;
  }
  if (strategy === 'audio-encode') return `Format change to ${out} - every part is re-encoded.`;
  if (strategy === 'video-copy') {
    return 'Fast: copies the streams (instant, no quality loss) but cuts snap to keyframes, so a part can be LONGER than your limit. Use Exact for hard platform caps.';
  }
  if (video && item && !ops.canLosslessVideoTrim(item.ext, fmtOutExt())) {
    return `Exact (re-encode): this ${item.ext.toUpperCase()} picture track cannot be stream-copied into ${out}, so Fast is unavailable.`;
  }
  return 'Exact: re-encodes each part so its length is true to the millisecond. A long HD video can take minutes - keep this tab open.';
}

/** Live "how many parts" line for the chunk panel (no presets, any value). */
function chunkEstimate() {
  const est = $('ao-ch-est');
  if (!est) return;
  const item = activeFile();
  const limit = chunkLimitSeconds();
  const video = hasVideoTrack(item);
  const fast = video && state.chunkMode === 'fast' && !!item && ops.canLosslessVideoTrim(item.ext, fmtOutExt());
  const strategy = ops.chunkStrategy({ isVideo: video, sourceExt: item ? item.ext : '', outExt: fmtOutExt(), fast });
  const plan = ops.chunkPlan({
    duration: item && item.duration,
    limitSeconds: limit,
    allowUnknownDuration: strategy !== 'video-exact',
  });
  est.classList.toggle('tt-err', !plan.ok);
  if (!plan.ok) {
    est.textContent = plan.error;
  } else if (plan.unknown) {
    est.textContent = `Splitting every ${plan.safe.toFixed(1)}s or less - the file length is unknown, so the part count follows once it runs.`;
  } else {
    est.textContent = `${plan.count} part${plan.count === 1 ? '' : 's'} · about ${plan.seconds.toFixed(2)}s each · every part stays under your ${plan.limit}s limit.`;
  }
  const why = $('ao-ch-why');
  if (why) why.textContent = chunkWhy(strategy, item, video);
}

function readPanel() {
  const t = state.tool;
  if (t === 'cut') {
    return {
      start: num('ao-start', state.sel.start),
      end: num('ao-end', state.sel.end),
      fadeIn: num('ao-fadein', 0),
      fadeOut: num('ao-fadeout', 0),
      lossless: !!(($('ao-lossless') || {}).checked),
    };
  }
  if (t === 'chunk') {
    const raw = num('ao-ch-len', 30);
    return {
      chunkLen: raw * ((($('ao-ch-unit') || {}).value) === 'min' ? 60 : 1),
      fastMode: state.chunkMode === 'fast',
    };
  }
  if (t === 'vtrim') {
    return {
      start: num('ao-vstart', state.sel.start),
      end: num('ao-vend', state.sel.end),
      keepAudio: !!(($('ao-vaudio') || {}).checked),
      videoMode: state.vtrimMode === 'video',
    };
  }
  if (t === 'fade') return { fadeIn: num('ao-fadein', 2), fadeOut: num('ao-fadeout', 3) };
  if (t === 'normalize') {
    const mode = ($('ao-mode') || {}).value || 'loudnorm';
    return { mode, targetLufs: num('ao-lufs', -14), ceiling: num('ao-ceiling', -1.5), gainDb: num('ao-gain', 0) };
  }
  if (t === 'speed') return { rate: num('ao-rate', 1), semitones: num('ao-pitch', 0) };
  if (t === 'silence') return { thresholdDb: num('ao-threshold', -45), minSilence: num('ao-minsil', 0.4), keepPad: num('ao-pad', 0.15) };
  if (t === 'split') return { thresholdDb: num('ao-sp-thr', -40), minSilence: num('ao-sp-min', 0.4), pad: num('ao-sp-pad', 0.08) };
  if (t === 'denoise') {
    return {
      preset: ($('ao-dn-preset') || {}).value || 'standard',
      nr: num('ao-dn-nr', 12), nf: num('ao-dn-nf', -25), rf: num('ao-dn-rf', -50),
      tn: !!(($('ao-dn-tn') || {}).checked),
      nt: ($('ao-dn-nt') || {}).value || 'white',
      highpass: num('ao-dn-hp', 80), lowpass: num('ao-dn-lp', 0),
      profile: !!(($('ao-dn-profile') || {}).checked),
      normalize: !!(($('ao-dn-norm') || {}).checked),
      hear: !!(($('ao-dn-hear') || {}).checked),
      videoOut: denoiseVideoOut(),
    };
  }
  if (t === 'vmute') return { stripMeta: !!($('ao-vm-meta') || {}).checked };
  if (t === 'vrotate') return { mode: ($('ao-vr-mode') || {}).value || 'cw' };
  if (t === 'vspeed') return { rate: parseFloat(($('ao-vsp-rate') || {}).value || '1.25'), adjustAudio: !!($('ao-vsp-audio') || {}).checked };
  if (t === 'vcompress') return { target: parseInt(($('ao-vc-target') || {}).value || '720', 10), crf: parseInt(($('ao-vc-crf') || {}).value || '28', 10) };
  if (t === 'vframes') return { every: num('ao-fr-every', 2) };
  if (t === 'vgif') return { width: num('ao-gif-w', 480) };
  if (t === 'vslideshow') return { secs: num('ao-ss-secs', 2), width: num('ao-ss-w', 1280), musicId: parseInt(($('ao-ss-music') || {}).value || '', 10) || null };
  if (t === 'vreplace') return { audioId: parseInt(($('ao-vr-audio') || {}).value || '', 10) || null };
  if (t === 'tags') {
    return {
      tags: {
        title: ($('ao-title') || {}).value || '',
        artist: ($('ao-artist') || {}).value || '',
        album: ($('ao-album') || {}).value || '',
        genre: ($('ao-genre') || {}).value || '',
        year: ($('ao-year') || {}).value || '',
        comment: ($('ao-comment') || {}).value || '',
      },
    };
  }
  return {};
}

// ============================================
// Run
// ============================================
/** Returns an error string when a video trim cannot run as configured, else null. */
function vtrimGuardrail(item, o, outExt) {
  if (!item || !item.isVideo) return 'Trim Video needs a video file (MP4/MOV/MKV/AVI/WEBM).';
  if (!hasVideoTrack(item)) return 'This file has no picture track (audio-only ' + item.ext.toUpperCase() + ') - use Cut for audio, or Extract Audio on a real video.';
  if (!(o.end > o.start)) return 'Pick an end time after the start time.';
  if (item.duration && o.start >= item.duration) return `Start time is past the end of the clip (${formatTime(item.duration)}).`;
  if (o.videoMode && !ops.canLosslessVideoTrim(item.ext, outExt)) {
    return `A ${item.ext.toUpperCase()} file cannot be stream-copied into ${outExt.toUpperCase()}. Choose the source container (or MKV), or switch to Audio only.`;
  }
  return null;
}

/** Returns an error string when the denoise settings cannot run, else null. */
function denoiseGuardrail(item, o) {
  if (!o.profile) return null;
  if (!item.duration) return 'Waveform unavailable - type exact times or pick a preset without the noise profile.';
  const len = state.sel.end - state.sel.start;
  if (!(len >= 0.5)) return 'Drag a noise-only stretch on the waveform first (at least half a second).';
  if (len >= item.duration * 0.5) return 'That selection covers most of the file - pick a short noise-only stretch instead.';
  return null;
}

/**
 * Video-out denoising as two passes. The pinned core traps when `-c:v copy`
 * meets `-af` in one command, so pass 1 denoises the audio alone (proven
 * extract-style path) and pass 2 muxes with pure stream copy (no filters,
 * no re-encode). Returns { res, mime, outName } like a single runFFmpeg call.
 */
async function runDenoiseVideo(item, o, { previewFrom = null, previewLen = null, listenRemoved = false, onProgress = () => {} } = {}) {
  const br = bitrate();
  const audioExt = ops.VIDEO_CONTAINER_AUDIO[item.ext] || 'aac';
  const tmpExt = ops.intermediateAudioExt(item.ext);
  const inName = fsName(`in.${item.ext}`);
  const tmpName = fsName(`dn_tmp.${tmpExt}`);
  const outName = fsName(`out.${item.ext}`);
  const mime = ops.VIDEO_MIME_TYPES[item.ext] || 'video/mp4';
  const chainOpts = {
    highpass: o.highpass, lowpass: o.lowpass,
    nr: o.nr, nf: o.nf, rf: o.rf, tn: o.tn, nt: o.nt,
    listenRemoved,
    profileStart: o.profile ? state.sel.start : null,
    profileEnd: o.profile ? state.sel.end : null,
    normalize: o.normalize, outExt: audioExt, bitrate: br, isVideo: true,
  };
  if (previewFrom != null && previewLen != null) {
    chainOpts.previewFrom = previewFrom;
    chainOpts.previewLen = previewLen;
  }
  const [tmp] = await runFFmpeg({
    args: ops.buildDenoise({ inName, outName: tmpName, ...chainOpts }),
    inputs: [{ name: inName, file: item.file }],
    outputs: [{ name: tmpName, type: 'audio/' + tmpExt }],
    onProgress: (f, m) => onProgress(f * 0.7, (m ? m + ' · ' : '') + 'Cleaning audio (1/2)'),
  });
  const [res] = await runFFmpeg({
    args: ops.buildRemux({ videoIn: inName, audioIn: tmpName, outName }),
    inputs: [{ name: inName, file: item.file }, { name: tmpName, data: tmp.bytes }],
    outputs: [{ name: outName, type: mime }],
    onProgress: (f, m) => onProgress(0.7 + f * 0.3, 'Muxing video (2/2)'),
  });
  return { res, mime, outName };
}

/** Runs the current denoise settings on a short window so users can hear it first. */
async function previewDenoise() {
  const item = activeFile();
  if (!item) return;
  clearRunError();
  const o = readPanel();
  if (o.profile) {
    const problem = denoiseGuardrail(item, o);
    if (problem) { toast(problem); return; }
  }
  const useProfile = o.profile && !!item.duration;
  let from = 0;
  let len = Math.min(item.duration || ops.DENOISE_PREVIEW_SECS, ops.DENOISE_PREVIEW_SECS);
  if (useProfile) {
    from = Math.max(0, state.sel.start - 2);
    len = Math.min((item.duration || from + 10) - from, (state.sel.end - state.sel.start) + 4, 12);
  }
  const videoMode = hasVideoTrack(item) && o.videoOut;
  const ext = videoMode ? item.ext : fmtOutExt();
  const br = bitrate();
  const audioMeta = ops.AUDIO_OUT_FORMATS.find((f) => f.ext === ext);
  const mime = audioMeta ? audioMeta.mime : (ops.VIDEO_MIME_TYPES[ext] || 'application/octet-stream');

  const progress = $('audio-progress');
  const bar = $('audio-progress-bar');
  const text = $('audio-progress-text');
  progress.classList.remove('hidden');
  bar.style.width = '0%';
  text.textContent = 'Rendering preview…';
  $('audio-run').disabled = true;
  $('audio-cancel').classList.remove('hidden');
  const myRun = ++runSeq;
  liveRunId = myRun;
  startElapsed();

  try {
    const inName = fsName(`in.${item.ext}`);
    const outName = fsName(`preview.${ext}`);
    let res;
    if (videoMode) {
      ({ res } = await runDenoiseVideo(item, o, {
        previewFrom: from, previewLen: len, listenRemoved: o.hear,
        onProgress: (frac, msg) => {
          bar.style.width = `${Math.max(0, Math.min(100, Math.round(frac * 100)))}%`;
          text.textContent = msg || 'Rendering preview…';
        },
      }));
    } else {
      const args = ops.buildDenoise({
        inName, outName, highpass: o.highpass, lowpass: o.lowpass,
        nr: o.nr, nf: o.nf, rf: o.rf, tn: o.tn, nt: o.nt,
        listenRemoved: o.hear,
        profileStart: useProfile ? state.sel.start : null,
        profileEnd: useProfile ? state.sel.end : null,
        normalize: o.normalize, outExt: ext, bitrate: br,
        isVideo: item.isVideo,
        previewFrom: from, previewLen: len,
      });
      const [r] = await runFFmpeg({
        args,
        inputs: [{ name: inName, file: item.file }],
        outputs: [{ name: outName, type: mime }],
        onProgress: (frac, msg) => {
          bar.style.width = `${Math.max(0, Math.min(100, Math.round(frac * 100)))}%`;
          text.textContent = msg || 'Rendering preview…';
        },
      });
      res = r;
    }
    if (liveRunId !== myRun) return; // cancelled while finishing: discard result, stay quiet
    addResult(`${baseName(item.name)}-denoise-preview.${ext}`, res.bytes, mime);
    text.textContent = 'Done!';
    bar.style.width = '100%';
    toast(o.hear ? 'That is the removed noise - Process cleans the whole file.' : 'Preview rendered - Process runs the whole file.');
  } catch (err) {
    if (liveRunId !== myRun) return; // cancelled - cancelAudioRun already reported
    console.error('Denoise preview failed:', err);
    const msg = String((err && err.message) || err);
    showRunError(msg);
    toast(msg.slice(0, 180));
    progress.classList.add('hidden');
  } finally {
    stopElapsed();
    $('audio-cancel').classList.add('hidden');
    $('audio-run').disabled = false;
    if (liveRunId === myRun) liveRunId = 0;
  }
}

async function runTool() {
  const item = activeFile();
  if (!item) return;
  prepareTaskNotify();
  const startedAt = taskStartedAt();

  clearRunError();
  const o = readPanel();
  const outExt = effectiveOutExt();
  const br = bitrate();
  const audioMeta = ops.AUDIO_OUT_FORMATS.find((f) => f.ext === outExt);
  const mime = audioMeta ? audioMeta.mime : (ops.VIDEO_MIME_TYPES[outExt] || 'application/octet-stream');
  const base = baseName(item.name);

  const progress = $('audio-progress');
  const bar = $('audio-progress-bar');
  const text = $('audio-progress-text');
  const runBtn = $('audio-run');
  progress.classList.remove('hidden');
  bar.style.width = '0%';
  text.textContent = 'Preparing…';
  runBtn.disabled = true;
  $('audio-cancel').classList.remove('hidden');
  const myRun = ++runSeq;
  liveRunId = myRun;
  startElapsed();

  /** Refuse a run before touching FFmpeg: toast, restore the UI, stay idle. */
  const bailRun = (msg) => {
    toast(msg);
    progress.classList.add('hidden');
    stopElapsed();
    $('audio-cancel').classList.add('hidden');
    runBtn.disabled = false;
    liveRunId = 0;
  };

  try {
    let args = [];
    let inputs = [];
    let outName = '';
    let downloadName = `${base}-${state.tool}.${outExt}`;
    let precomputedRes = null;

    if (state.tool === 'record' || state.tool === 'screen' || state.tool === 'bpm') {
      bailRun('This tool works from its own panel buttons - there is nothing to process.');
      return;
    }

    if (state.tool === 'merge') {
      const mergeMode = effectiveMergeMode();
      if (mergeMode === 'video') {
        const mergeItems = state.files.filter((f) => hasVideoTrack(f));
        if (mergeItems.length < 2) { bailRun('Load at least 2 videos with a picture track to merge them.'); return; }
        const dims = await Promise.all(mergeItems.map((f) => probeVideoDims(f.file)));
        if (liveRunId !== myRun) return;
        const canvas = ops.pickMergeCanvas(dims);
        const clips = [];
        for (let i = 0; i < mergeItems.length; i++) {
          if (liveRunId !== myRun) return;
          const f = mergeItems[i];
          const sN = fsName(`mv${i}.${f.ext}`);
          const cN = fsName(`mvn${i}.mp4`);
          const opts = { inName: sN, outName: cN, width: canvas.width, height: canvas.height, fps: 30, crf: 23 };
          const stage = (frac, msg) => {
            bar.style.width = `${Math.max(0, Math.min(100, Math.round(((i + frac) / mergeItems.length) * 82)))}%`;
            text.textContent = `Normalising clip ${i + 1}/${mergeItems.length}${msg ? ' · ' + msg : ''}`;
          };
          let clipRes;
          try {
            [clipRes] = await runFFmpeg({
              args: ops.buildVideoMergeClip({ ...opts, withAudio: true }),
              inputs: [{ name: sN, file: f.file }],
              outputs: [{ name: cN, type: 'video/mp4' }],
              onProgress: stage,
            });
          } catch (err) {
            if (liveRunId !== myRun) return;
            if (!ops.isMissingAudioError(String((err && err.message) || err))) throw err;
            text.textContent = `Clip ${i + 1}/${mergeItems.length} has no sound - adding a silent track…`;
            [clipRes] = await runFFmpeg({
              args: ops.buildVideoMergeClip({ ...opts, withAudio: false }),
              inputs: [{ name: sN, file: f.file }],
              outputs: [{ name: cN, type: 'video/mp4' }],
              onProgress: stage,
            });
          }
          if (liveRunId !== myRun) return;
          clips.push({ name: cN, data: clipRes.bytes });
        }
        if (liveRunId !== myRun) return;
        const finalOut = fsName(`merged.${outExt}`);
        const [finalRes] = await runFFmpeg({
          args: ops.buildVideoMergeConcat({ listName: 'list.txt', outName: finalOut, outExt }),
          inputs: [...clips, { name: 'list.txt', data: ops.concatList(clips.map((c) => c.name)) }],
          outputs: [{ name: finalOut, type: mime }],
          onProgress: (frac, msg) => {
            bar.style.width = `${82 + Math.round(frac * 18)}%`;
            text.textContent = msg || 'Joining videos…';
          },
        });
        precomputedRes = finalRes;
        downloadName = `merged-${mergeItems.length}-videos.${outExt}`;
      } else {
        const mergeItems = state.files.filter((f) => !f.isImage && !hasVideoTrack(f));
        if (mergeItems.length < 2) { bailRun('Load at least 2 audio files or 2 videos to merge them.'); return; }
        const names = mergeItems.map((f, i) => fsName(`m${i}.${f.ext}`));
        inputs = mergeItems.map((f, i) => ({ name: names[i], file: f.file }));
        inputs.push({ name: 'list.txt', data: ops.concatList(names) });
        outName = fsName(`merged.${outExt}`);
        args = ops.buildConcat({ outName, outExt, bitrate: br });
        downloadName = `merged-${mergeItems.length}-tracks.${outExt}`;
      }
    } else {
      const inName = fsName(`in.${item.ext}`);
      inputs = [{ name: inName, file: item.file }];
      outName = fsName(`out.${outExt}`);

      if (state.tool === 'cut') {
        args = ops.buildTrim({ inName, outName, start: o.start, end: o.end, outExt, bitrate: br, fadeIn: o.fadeIn, fadeOut: o.fadeOut, lossless: o.lossless, audioOnly: item.isVideo });
      } else if (state.tool === 'vtrim') {
        const guard = vtrimGuardrail(item, o, outExt);
        if (guard) { bailRun(guard); return; }
        downloadName = `${base}-trimmed.${outExt}`;
        if (o.videoMode) {
          args = ops.buildVideoTrim({
            inName, outName, start: o.start, end: o.end,
            keepVideo: true, keepAudio: o.keepAudio,
          });
        } else {
          // Audio-only mode reuses the proven audio cutter path.
          args = ops.buildTrim({
            inName, outName, start: o.start, end: o.end, outExt, bitrate: br,
            fadeIn: 0, fadeOut: 0, lossless: false, audioOnly: true,
          });
        }
      } else if (state.tool === 'fade') {
        args = ops.buildFade({ inName, outName, duration: item.duration, fadeIn: o.fadeIn, fadeOut: o.fadeOut, outExt, bitrate: br });
      } else if (state.tool === 'normalize') {
        args = ops.buildNormalize({ inName, outName, mode: o.mode, targetLufs: o.targetLufs, ceiling: o.ceiling, gainDb: o.gainDb, outExt, bitrate: br });
      } else if (state.tool === 'speed') {
        const chain = [...ops.atempoChain(o.rate)];
        if (o.semitones) {
          const factor = Math.pow(2, o.semitones / 12);
          const rate0 = item.sampleRate || 44100;
          chain.push(
            `aresample=${Math.round(rate0)}`,
            `asetrate=${Math.round(rate0 * factor)}`,
            `aresample=${Math.round(rate0)}`,
            ...ops.atempoChain(1 / factor)
          );
        }
        args = ['-i', inName];
        if (chain.length) args.push('-af', chain.join(','));
        args.push(...ops.codecArgs(outExt, br), '-y', outName);
      } else if (state.tool === 'extract') {
        args = ops.buildExtractAudio({ inName, outName, outExt, bitrate: br });
      } else if (state.tool === 'silence') {
        args = ops.buildSilenceTrim({ inName, outName, thresholdDb: o.thresholdDb, minSilence: o.minSilence, keepPad: o.keepPad, outExt, bitrate: br });

      } else if (state.tool === 'vmute') {
        downloadName = base + '-muted.' + outExt;
        args = ops.buildVideoMute({ inName, outName, outExt, sourceExt: item.ext, bitrate: br });
      } else if (state.tool === 'vrotate') {
        downloadName = base + '-rotated.' + outExt;
        args = ops.buildVideoRotate({ inName, outName, mode: o.mode, outExt });
      } else if (state.tool === 'vspeed') {
        downloadName = base + '-' + o.rate + 'x.' + outExt;
        // Audio files keep an audio output (atempo, no picture stream to scale).
        args = hasVideoTrack(item)
          ? ops.buildVideoSpeed({ inName, outName, speed: o.rate, outExt })
          : ops.buildSpeed({ inName, outName, rate: o.rate, outExt, bitrate: br });
      } else if (state.tool === 'vcompress') {
        downloadName = base + '-compressed.' + outExt;
        args = ops.buildVideoCompress({ inName, outName, target: o.target, crf: o.crf });
      } else if (state.tool === 'chunk') {
        const isVid = hasVideoTrack(item);
        const strategy = ops.chunkStrategy({ isVideo: isVid, sourceExt: item.ext, outExt, fast: !!o.fastMode });
        const plan = ops.chunkPlan({
          duration: item.duration,
          limitSeconds: o.chunkLen,
          allowUnknownDuration: strategy !== 'video-exact',
        });
        if (!plan.ok) { bailRun(plan.error); return; }

        const parts = [];
        const addPart = (i, bytes, count, seconds) => {
          const name = ops.chunkName(base, i, count, outExt);
          addResult(name, bytes, mime, { batch: base });
          parts.push({ name, bytes, seconds });
        };

        if (strategy === 'video-exact') {
          // True-length parts: one re-encoded command per part, all against a
          // single write of the source (a 10-min HD file is not copied N times).
          const jobs = [];
          for (let i = 0; i < plan.count; i++) {
            const start = i * plan.seconds;
            const dur = Math.min(plan.seconds, plan.duration - start);
            const outFile = fsName(`part.${outExt}`);
            jobs.push({ args: ops.buildVideoChunk({ inName, outName: outFile, start, duration: dur, outExt }), outName: outFile });
          }
          text.textContent = `Cutting ${plan.count} part${plan.count === 1 ? '' : 's'}…`;
          const outcome = await runFFmpegSeries({
            jobs,
            inputs: [{ name: inName, file: item.file }],
            isCancelled: () => liveRunId !== myRun,
            onProgress: (frac, msg) => {
              bar.style.width = `${Math.max(0, Math.min(100, Math.round(frac * 100)))}%`;
              if (msg) text.textContent = msg;
            },
            onResult: (i, bytes) => addPart(i, bytes, plan.count, null),
          });
          if (outcome.cancelled) return;
          const durations = await measureDurations(parts.map((p) => p.bytes), true, (done, of) => {
            text.textContent = `Checking part lengths… ${done}/${of}`;
          });
          durations.forEach((d, i) => { if (parts[i]) parts[i].seconds = d; });
        } else {
          const copy = strategy === 'audio-copy' || strategy === 'video-copy';
          const segSeconds = plan.unknown ? plan.safe : plan.seconds;
          const segPrefix = fsName('seg_');
          const segs = await runFFmpegSegments({
            args: ops.buildChunkSegments({
              inName,
              outPattern: `${segPrefix}%03d.${outExt}`,
              seconds: segSeconds,
              outExt,
              bitrate: br,
              copy,
            }),
            inputs: [{ name: inName, file: item.file }],
            prefix: segPrefix,
            type: mime,
            onProgress: (frac, msg) => {
              bar.style.width = `${Math.max(0, Math.min(100, Math.round(frac * 100)))}%`;
              if (msg) text.textContent = msg;
            },
          });
          // The segment muxer can emit a 0.02s tail on MP3/M4A. Measure first:
          // that lets us drop the sliver and number the kept parts without gaps.
          const durations = await measureDurations(segs.map((s) => s.bytes), isVid, (done, of) => {
            text.textContent = `Checking part lengths… ${done}/${of}`;
          });
          const kept = [];
          segs.forEach((s, i) => {
            const d = durations[i];
            const sliver = d != null ? d < 0.1 : s.bytes.length < 2048;
            if (!sliver) kept.push({ bytes: s.bytes, seconds: d });
          });
          const list = kept.length ? kept : segs.map((s, i) => ({ bytes: s.bytes, seconds: durations[i] }));
          list.forEach((s, i) => addPart(i, s.bytes, list.length, s.seconds));
        }

        const known = parts.map((p) => p.seconds).filter((d) => typeof d === 'number');
        const longest = known.length ? Math.max(...known) : null;
        const overs = known.filter((d) => d >= o.chunkLen - 1e-3);
        bar.style.width = '100%';
        liveRunId = 0;
        progress.classList.add('hidden');
        stopElapsed();
        $('audio-cancel').classList.add('hidden');
        runBtn.disabled = false;
        if (overs.length) {
          const advice = strategy === 'video-copy'
            ? 'Fast copy cuts on keyframes - switch to Exact length for a hard cap.'
            : 'Try a slightly smaller maximum length.';
          showRunError(`${overs.length} part(s) reached the ${o.chunkLen}s limit (longest ${longest.toFixed(2)}s). ${advice}`);
          toast(`Heads up: longest part is ${longest.toFixed(2)}s (limit ${o.chunkLen}s).`);
        } else {
          toast(`Split into ${parts.length} part${parts.length === 1 ? '' : 's'}${longest != null ? ` - longest ${longest.toFixed(2)}s` : ''}.`);
        }
        notifyTaskDone('Split finished', `${parts.length} part${parts.length === 1 ? '' : 's'} ready to download.`, { startedAt });
        return;
      } else if (state.tool === 'split') {
        const thr = Number(o.thresholdDb || -40);
        const minSil = Number(o.minSilence) || 0.4;
        clearFFmpegLogs();
        try {
          await runFFmpeg({
            args: ['-i', inName, '-af', 'silencedetect=noise=' + thr + 'dB:d=' + minSil, '-f', 'null', '-'],
            inputs: [{ name: inName, file: item.file }],
            outputs: [],
            onProgress: (f, m) => { bar.style.width = (Math.round(f * 100)) + '%'; text.textContent = m || 'Detecting silence...'; },
          });
        } catch (e) {
          bailRun('Silence detection failed: ' + (e && e.message ? e.message : e));
          return;
        }
        const logs = getFFmpegLogs();
        const silences = [];
        let cur = null;
        for (const l of logs) {
          const ms = l.match(/silence_start:\s*([\d.]+)/);
          if (ms) { cur = { start: parseFloat(ms[1]) }; continue; }
          const me = cur && l.match(/silence_end:\s*([\d.]+)/);
          if (me) { cur.end = parseFloat(me[1]); silences.push(cur); cur = null; }
        }
        const duration = item.duration || 0;
        const pad = Number(o.pad) || 0.08;
        const segs = [];
        let cursor = 0;
        for (const sl of silences) {
          const segEnd = Math.max(cursor, sl.start - pad);
          if (segEnd - cursor >= 0.35) segs.push({ s: cursor, e: segEnd });
          cursor = Math.min(duration, (sl.end != null ? sl.end : sl.start) + pad);
        }
        if (duration - cursor >= 0.35) segs.push({ s: cursor, e: duration });
        if (!segs.length) segs.push({ s: 0, e: duration });
        const outExt2 = item.isVideo ? item.ext : outExt;
        const mime2 = item.isVideo ? (ops.VIDEO_MIME_TYPES[outExt2] || 'video/mp4') : ((ops.AUDIO_OUT_FORMATS.find((f) => f.ext === outExt2) || {}).mime || mime);
        let count = 0;
        for (let i = 0; i < segs.length; i++) {
          const seg = segs[i];
          const sN = fsName('sg_' + i + '.' + item.ext);
          const oN = fsName('out_' + i + '.' + outExt2);
          const a = item.isVideo
            ? ops.buildVideoTrim({ inName: sN, outName: oN, start: seg.s, end: seg.e, keepVideo: true, keepAudio: true })
            : ops.buildTrim({ inName: sN, outName: oN, start: seg.s, end: seg.e, outExt: outExt2, bitrate: br, lossless: false, audioOnly: item.isVideo });
          const [res] = await runFFmpeg({
            args: a, inputs: [{ name: sN, file: item.file }], outputs: [{ name: oN, type: mime2 }],
            onProgress: (f) => { bar.style.width = (Math.round((i + f) / segs.length * 100)) + '%'; text.textContent = 'Splitting segment ' + (i + 1) + '/' + segs.length; },
          });
          addResult(base + '-part' + (i + 1) + '.' + outExt2, res.bytes, mime2);
          count++;
        }
        text.textContent = 'Split into ' + count + ' part' + (count === 1 ? '' : 's');
        bar.style.width = '100%';
        liveRunId = 0;
        progress.classList.add('hidden');
        stopElapsed();
        $('audio-cancel').classList.add('hidden');
        runBtn.disabled = false;
        notifyTaskDone('Split finished', `Split into ${count} part${count === 1 ? '' : 's'}.`, { startedAt });
        return;
      } else if (state.tool === 'denoise') {
        const videoMode = hasVideoTrack(item) && o.videoOut;
        const guard = denoiseGuardrail(item, o);
        if (guard) { bailRun(guard); return; }
        if (item.duration && item.duration > ops.LONG_DENOISE_WARN_SECS) {
          toast(`Long file (${formatTime(item.duration)}) - this can take a few minutes.`);
        }
        downloadName = `${base}-denoised.${outExt}`;
        if (videoMode) {
          const r = await runDenoiseVideo(item, o, {
            listenRemoved: false,
            onProgress: (frac, msg) => {
              bar.style.width = `${Math.max(0, Math.min(100, Math.round(frac * 100)))}%`;
              text.textContent = msg || 'Working…';
            },
          });
          precomputedRes = r.res;
        } else {
          args = ops.buildDenoise({
            inName, outName, highpass: o.highpass, lowpass: o.lowpass,
            nr: o.nr, nf: o.nf, rf: o.rf, tn: o.tn, nt: o.nt,
            listenRemoved: false,
            profileStart: o.profile ? state.sel.start : null,
            profileEnd: o.profile ? state.sel.end : null,
            normalize: o.normalize, outExt, bitrate: br,
            isVideo: item.isVideo,
          });
        }
      } else if (state.tool === 'reverse') {
        args = ops.buildReverse({ inName, outName, outExt, bitrate: br });
      } else if (state.tool === 'karaoke') {
        args = ops.buildKaraoke({ inName, outName, intensity: o.intensity, highpass: o.highpass, outExt, bitrate: br });
        downloadName = `${base}-karaoke.${outExt}`;
      } else if (state.tool === 'ringtone') {
        args = ops.buildRingtone({ inName, outName, start: o.start, end: o.end, outExt, bitrate: br });
        downloadName = `${base}-ringtone.${outExt}`;
      } else if (state.tool === 'vframes') {
        if (!item.duration) { bailRun('Duration unknown - reload the video and try again.'); return; }
        const every = Math.max(0.5, o.every || 2);
        const count = Math.min(ops.MAX_EXTRACT_FRAMES, Math.max(1, Math.floor(item.duration / every)));
        if (Math.floor(item.duration / every) > ops.MAX_EXTRACT_FRAMES) {
          toast('That step would make ' + Math.floor(item.duration / every) + ' frames - capped at ' + ops.MAX_EXTRACT_FRAMES + '.');
        }
        for (let i = 0; i < count; i++) {
          const at = Math.min(item.duration - 0.05, i * every + every / 2);
          const fName = fsName('frame' + i + '.png');
          const [fr] = await runFFmpeg({
            args: ops.buildExtractFrame({ inName, outName: fName, at }),
            inputs: [{ name: inName, file: item.file }],
            outputs: [{ name: fName, type: 'image/png' }],
            onProgress: (f) => {
              bar.style.width = Math.round(((i + f) / count) * 100) + '%';
              text.textContent = 'Extracting frame ' + (i + 1) + '/' + count;
            },
          });
          if (liveRunId !== myRun) return;
          addResult(base + '-frame' + (i + 1) + '.png', fr.bytes, 'image/png');
        }
        text.textContent = 'Done!';
        bar.style.width = '100%';
        stopElapsed();
        $('audio-cancel').classList.add('hidden');
        runBtn.disabled = false;
        liveRunId = 0;
        progress.classList.add('hidden');
        notifyTaskDone('Frames extracted', `${count} frame${count === 1 ? '' : 's'} ready to download.`, { startedAt });
        return;
      } else if (state.tool === 'vgif') {
        downloadName = base + '-from-gif.mp4';
        outName = fsName('gif.mp4');
        args = ops.buildGifToVideo({ inName, outName, width: o.width });
      } else if (state.tool === 'vslideshow') {
        const simgs = state.files.filter((f) => f.isImage).slice(0, 12);
        if (simgs.length < 2) { bailRun('Load at least 2 images to build a slideshow.'); return; }
        const music = o.musicId ? state.files.find((f) => f.id === o.musicId && !f.isImage && !hasVideoTrack(f)) : null;
        const names = simgs.map((f, i) => fsName('ss' + i + '.' + f.ext));
        inputs = simgs.map((f, i) => ({ name: names[i], file: f.file }));
        let musicName = null;
        if (music) { musicName = fsName('music.' + music.ext); inputs.push({ name: musicName, file: music.file }); }
        const sw = [640, 854, 1280].includes(o.width) ? o.width : 1280;
        const sh = { 640: 360, 854: 480, 1280: 720 }[sw];
        outName = fsName('slideshow.' + outExt);
        args = ops.buildSlideshow({ inNames: names, outName, secs: o.secs, width: sw, height: sh, musicName });
        downloadName = 'slideshow-' + simgs.length + '-photos.' + outExt;
      } else if (state.tool === 'vreplace') {
        const track = state.files.find((f) => f.id === o.audioId && !f.isImage && !hasVideoTrack(f));
        if (!track) { bailRun('Pick one of your loaded audio files as the new soundtrack.'); return; }
        if (!ops.canLosslessVideoTrim(item.ext, outExt)) { bailRun('A ' + item.ext.toUpperCase() + ' picture track cannot be muxed into ' + outExt.toUpperCase() + ' - keep the source container or pick MKV.'); return; }
        const aName = fsName('track.' + track.ext);
        inputs = [{ name: inName, file: item.file }, { name: aName, file: track.file }];
        args = ops.buildReplaceAudio({ videoIn: inName, audioIn: aName, outName, containerExt: outExt, bitrate: br });
        downloadName = base + '-new-audio.' + outExt;
      } else if (state.tool === 'tags') {
        args = ops.buildTags({ inName, outName, tags: o.tags, audioOnly: item.isVideo });
        downloadName = `${base}-tagged.${outExt}`;
      }
    }

    // An audio target from a video source must drop the picture stream:
    // otherwise FFmpeg selects the video too and the audio muxer aborts with
    // "Could not find tag for codec h264". `-vn` has to land BEFORE the output
    // path or FFmpeg treats it as a trailing option and ignores it. Tools that
    // already map audio explicitly (extract/denoise/cut) are left untouched.
    if (item.isVideo && ops.isAudioOutExt(outExt) && args.length) {
      args = ops.withVideoDropped(args);
    }

    let res = precomputedRes;
    if (!res) {
      const [r] = await runFFmpeg({
        args,
        inputs,
        outputs: [{ name: outName, type: mime }],
        onProgress: (frac, msg) => {
          bar.style.width = `${Math.max(0, Math.min(100, Math.round(frac * 100)))}%`;
          text.textContent = msg || 'Working…';
        },
      });
      res = r;
    }

    if (liveRunId !== myRun) return; // cancelled while finishing: discard result, stay quiet
    addResult(downloadName, res.bytes, mime);
    notifyTaskDone('Conversion finished', `${downloadName} is ready (${formatBytes(res.bytes)}).`, { startedAt });
    text.textContent = 'Done!';
    bar.style.width = '100%';
  } catch (err) {
    if (liveRunId !== myRun) return; // cancelled - cancelAudioRun already reported
    console.error('Audio tool failed:', err);
    const raw = String((err && err.message) || err);
    const friendly = ops.explainMediaError(raw);
    const msg = friendly || raw;
    showRunError(msg);
    toast(msg.slice(0, 180));
    notifyTaskDone('Task failed', msg.slice(0, 180), { startedAt });
    progress.classList.add('hidden');
  } finally {
    stopElapsed();
    $('audio-cancel').classList.add('hidden');
    runBtn.disabled = false;
    if (liveRunId === myRun) liveRunId = 0;
  }
}

// ============================================
// Results
// ============================================
function addResult(name, bytes, mime, meta = {}) {
  const blob = new Blob([bytes], { type: mime });
  state.results.push({
    id: ++state.resSeq,
    name,
    mime,
    blob,
    url: URL.createObjectURL(blob),
    size: blob.size,
    /** Shared source name for a chunk run - gives the ZIP a sensible title. */
    batch: meta.batch || null,
  });
  renderResults();
}

function renderResults() {
  const wrap = $('audio-results');
  if (!wrap) return;
  updateClearButtons();
  if (!state.results.length) {
    wrap.innerHTML = '<p class="audio-empty-note">No results yet - pick a tool and press Process.</p>';
    updateZipBar();
    return;
  }
  wrap.innerHTML = state.results
    .map((r) => {
      const armed = state.confirm.kind === 'result' && state.confirm.id === r.id;
      const checked = state.selected.has(r.id);
      const kind = resultKind(r);
      const icon = kind === 'video' ? '🎬' : kind === 'image' ? '🖼' : '🎧';
      return `<div class="audio-result${armed ? ' armed' : ''}">
        <input type="checkbox" class="ar-check" data-act="check" data-id="${r.id}"
          ${checked ? 'checked' : ''} aria-label="Select ${escapeHtml(r.name)} for the ZIP" />
        <span class="af-icon">${icon}</span>
        <span class="ar-name" title="${escapeHtml(r.name)}">${escapeHtml(r.name)}</span>
        <span class="ar-meta">${formatBytes(r.size)}</span>
        <span class="ar-actions">
          <button type="button" class="btn-secondary btn-mini" data-act="play" data-id="${r.id}" title="Preview">▶</button>
          <button type="button" class="btn-primary btn-mini" data-act="download" data-id="${r.id}">⬇</button>
          <button type="button" class="btn-secondary btn-mini" data-act="share" data-id="${r.id}">📤</button>
          <button type="button" class="btn-secondary btn-mini${armed ? ' armed' : ''}" data-act="remove" data-id="${r.id}"
            title="${armed ? 'Click again to delete this result' : 'Delete this result'}">${armed ? '✓ Delete' : '✕'}</button>
        </span>
      </div>`;
    })
    .join('');

  wrap.querySelectorAll('button[data-act], input[data-act="check"]').forEach((b) => {
    if (b.dataset.act === 'check') {
      b.addEventListener('change', () => {
        const id = parseInt(b.dataset.id, 10);
        if (b.checked) state.selected.add(id);
        else state.selected.delete(id);
        updateZipBar();
      });
      return;
    }
    b.addEventListener('click', () => {
      const r = state.results.find((x) => x.id === parseInt(b.dataset.id, 10));
      if (!r) return;
      const act = b.dataset.act;
      if (act === 'download') downloadResult(r);
      else if (act === 'play') playResult(r, b);
      else if (act === 'share') shareResult(r);
      else if (act === 'remove') armDelete('result', r.id);
    });
  });
  updateZipBar();
  syncResultPlayButtons();
}

/** Keep the header's Select all / ZIP controls in sync with the selection. */
function updateZipBar() {
  const zipBtn = $('audio-zip');
  const all = $('audio-select-all');
  const n = state.results.filter((r) => state.selected.has(r.id)).length;
  if (zipBtn) {
    zipBtn.disabled = n < 1;
    zipBtn.textContent = n ? `⬇ ZIP selected (${n})` : '⬇ ZIP selected';
  }
  if (all) {
    all.checked = state.results.length > 0 && n === state.results.length;
    all.indeterminate = n > 0 && n < state.results.length;
    all.disabled = !state.results.length;
  }
}

/** Two files can share a name after several runs - keep every entry in the zip. */
function uniqueZipNames(list) {
  const used = new Set();
  return list.map((r) => {
    let name = r.name;
    if (used.has(name)) {
      const dot = name.lastIndexOf('.');
      const stem = dot > 0 ? name.slice(0, dot) : name;
      const ext = dot > 0 ? name.slice(dot) : '';
      let n = 2;
      while (used.has(`${stem} (${n})${ext}`)) n++;
      name = `${stem} (${n})${ext}`;
    }
    used.add(name);
    return { name, blob: r.blob };
  });
}

async function buildZipBlob(list) {
  const zip = new JSZip();
  // Media is already compressed; STORE is much faster than deflating a video.
  uniqueZipNames(list).forEach((f) => zip.file(f.name, f.blob));
  return zip.generateAsync({ type: 'blob', compression: 'STORE' });
}

function zipDownloadName(list) {
  const batches = new Set(list.map((r) => r.batch).filter(Boolean));
  if (list.length && list.every((r) => r.batch) && batches.size === 1) {
    const base = [...batches][0].replace(/[\\/:*?"<>|]/g, '_');
    return `${base}-parts.zip`;
  }
  return `fileforge-files-${list.length}.zip`;
}

async function zipSelected() {
  const picked = state.results.filter((r) => state.selected.has(r.id));
  if (!picked.length) return;
  const total = picked.reduce((n, r) => n + r.size, 0);
  if (total > 600 * 1024 * 1024) {
    toast('That selection is over 600 MB - download those files individually.');
    return;
  }
  const btn = $('audio-zip');
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Zipping…';
  try {
    const blob = await buildZipBlob(picked);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = zipDownloadName(picked);
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast(`Zipped ${picked.length} file${picked.length === 1 ? '' : 's'}.`);
  } catch (err) {
    toast('Could not build the ZIP: ' + ((err && err.message) || err));
  } finally {
    btn.textContent = label;
    updateZipBar();
  }
}

function downloadResult(r) {
  const a = document.createElement('a');
  a.href = r.url;
  a.download = r.name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

/** Classify a result so the preview can pick the right player. */
function resultKind(r) {
  const mime = String((r && r.mime) || '').toLowerCase();
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('image/')) return 'image';
  return 'audio';
}

/** Sync the ▶/⏸ glyphs with whichever result is currently playing. */
function syncResultPlayButtons() {
  const wrap = $('audio-results');
  if (!wrap) return;
  const audioId = resultPlayer && !resultPlayer.paused ? resultPlayer.dataset.id : null;
  const rv = $('audio-result-video');
  const videoId = rv && !rv.paused && !rv.classList.contains('hidden') ? rv.dataset.id : null;
  wrap.querySelectorAll('[data-act="play"]').forEach((b) => {
    b.textContent = String(b.dataset.id) === audioId || String(b.dataset.id) === videoId ? '⏸' : '▶';
  });
}

/** Hide the video/image result preview panel and release its source. */
function hideResultPreview() {
  const box = $('audio-result-preview');
  const v = $('audio-result-video');
  const img = $('audio-result-image');
  if (v) {
    v.pause();
    if (v.dataset.id) {
      v.removeAttribute('src');
      delete v.dataset.id;
      try { v.load(); } catch { /* ignore */ }
    }
    v.classList.add('hidden');
  }
  if (img) {
    img.removeAttribute('src');
    img.classList.add('hidden');
  }
  if (box) {
    box.classList.add('hidden');
    delete box.dataset.id;
  }
  syncResultPlayButtons();
}

/** Pause any playing result preview (used when the main transport starts). */
function pauseResultPlayback() {
  if (resultPlayer && !resultPlayer.paused) resultPlayer.pause();
  const rv = $('audio-result-video');
  if (rv && !rv.paused) rv.pause();
  syncResultPlayButtons();
}

function pauseMainPreview() {
  if (player && !player.paused) {
    player.pause();
    setPlayIcon(false);
    stopTicker();
  }
  const v = $('audio-video-preview');
  if (v && !v.paused) v.pause();
}

function playResult(r, btn) {
  const kind = resultKind(r);
  const rv = $('audio-result-video');
  const img = $('audio-result-image');
  const box = $('audio-result-preview');
  const nameEl = $('audio-result-preview-name');
  pauseMainPreview();

  if (kind === 'audio') {
    hideResultPreview();
    if (!resultPlayer) {
      resultPlayer = new Audio();
      ['ended', 'pause', 'play'].forEach((type) => resultPlayer.addEventListener(type, syncResultPlayButtons));
    }
    if (resultPlayer.dataset.id === String(r.id) && !resultPlayer.paused) {
      resultPlayer.pause();
      syncResultPlayButtons();
      return;
    }
    resultPlayer.pause();
    resultPlayer.src = r.url;
    resultPlayer.dataset.id = String(r.id);
    resultPlayer.play().catch((err) => {
      toast('Cannot preview this format here (' + (err.message || err) + ')');
      syncResultPlayButtons();
    });
    syncResultPlayButtons();
    return;
  }

  if (resultPlayer && !resultPlayer.paused) resultPlayer.pause();
  if (!box) return;

  if (kind === 'video') {
    if (!rv) return;
    if (img) {
      img.classList.add('hidden');
      img.removeAttribute('src');
    }
    box.classList.remove('hidden');
    box.dataset.id = String(r.id);
    if (nameEl) nameEl.textContent = r.name;
    rv.classList.remove('hidden');
    const same = rv.dataset.id === String(r.id);
    if (!same) {
      rv.pause();
      rv.src = r.url;
      rv.dataset.id = String(r.id);
      try { rv.load(); } catch { /* ignore */ }
    }
    if (same && !rv.paused) {
      rv.pause();
    } else {
      rv.play().catch(() => { /* autoplay blocked - the player has its own controls */ });
    }
    syncResultPlayButtons();
    return;
  }

  // Image result: show it in the preview panel.
  if (rv) {
    rv.pause();
    rv.classList.add('hidden');
  }
  box.classList.remove('hidden');
  box.dataset.id = String(r.id);
  if (nameEl) nameEl.textContent = r.name;
  if (img) {
    img.src = r.url;
    img.alt = r.name;
    img.classList.remove('hidden');
  }
  syncResultPlayButtons();
}

async function shareResult(r) {
  const file = new File([r.blob], r.name, { type: r.blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: r.name });
    } catch (e) {
      if (e.name !== 'AbortError') toast('Share failed');
    }
  } else {
    downloadResult(r);
    toast('Sharing not supported - downloaded instead');
  }
}

function clearResults() {
  clearTimeout(state.confirmTimer);
  state.confirm = { kind: null, id: null };
  if (resultPlayer) {
    resultPlayer.pause();
    resultPlayer.removeAttribute('src');
  }
  hideResultPreview();
  for (const r of state.results) URL.revokeObjectURL(r.url);
  state.results = [];
  state.selected.clear();
  renderResults();
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}