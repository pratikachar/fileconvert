/**
 * Media Converter - Uses FFmpeg.wasm for audio & video conversion
 * Audio: MP3, WAV, OGG, AAC, FLAC, M4A, WMA
 * Video: MP4, WebM, AVI, MKV, MOV, FLV
 */

import { FFmpeg } from '@ffmpeg/ffmpeg';
import { toBlobURL, fetchFile } from '@ffmpeg/util';
import { OUTPUT_MIME_TYPES } from './registry.js';

let ffmpeg = null;
let ffmpegLoaded = false;
let ffmpegLoading = false;
let progressSink = null;
let nameSeq = 0;
/** Ring buffer of recent ffmpeg stderr lines, so failures can quote the real cause. */
const recentLogs = [];

/**
 * Build a unique, filesystem-safe name for FFmpeg's in-memory FS.
 * Callers must use the returned string in both `args` and `inputs`.
 */
export function fsName(base) {
  const safe = String(base).replace(/[^A-Za-z0-9._-]/g, '_').slice(-60) || 'file';
  return `ff_${++nameSeq}_${safe}`;
}

/**
 * Load FFmpeg.wasm (lazy-loaded, only when needed). Returns the shared
 * singleton so every feature reuses the one ~31MB core download.
 * @param {function} onProgress - Loading progress callback
 */
export async function getFFmpeg(onProgress = () => {}) {
  if (ffmpegLoaded) return ffmpeg;
  if (ffmpegLoading) {
    // Wait for existing load to complete
    while (ffmpegLoading) {
      await new Promise((r) => setTimeout(r, 100));
    }
    if (ffmpegLoaded) return ffmpeg;
  }

  ffmpegLoading = true;
  onProgress(0, 'Loading FFmpeg engine...');

  try {
    ffmpeg = new FFmpeg();

    // Log FFmpeg output for debugging
    ffmpeg.on('log', ({ message }) => {
      console.log('[FFmpeg]', message);
      recentLogs.push(message);
      if (recentLogs.length > 200) recentLogs.shift();
    });

    const baseURL = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm';

    onProgress(10, 'Downloading FFmpeg core (~31MB, first time only)...');

    await ffmpeg.load({
      coreURL: await toBlobURL(`${baseURL}/ffmpeg-core.js`, 'text/javascript'),
      wasmURL: await toBlobURL(`${baseURL}/ffmpeg-core.wasm`, 'application/wasm'),
    });

    // Registered once here (was re-registered on every convertMedia call,
    // which leaked listeners and multiplied progress callbacks).
    ffmpeg.on('progress', ({ progress }) => {
      if (progressSink) progressSink(Number.isFinite(progress) ? progress : 0);
    });

    ffmpegLoaded = true;
    onProgress(30, 'FFmpeg ready!');
    return ffmpeg;
  } catch (err) {
    ffmpegLoading = false;
    throw new Error(
      'Failed to load FFmpeg. This feature requires Cross-Origin Isolation headers. ' +
      'If running locally, make sure you\'re using the Vite dev server (npm run dev). ' +
      'Error: ' + err.message
    );
  } finally {
    ffmpegLoading = false;
  }
}

/**
 * True when the error is a wasm-engine trap (not an ordinary bad-arguments or
 * missing-file failure). Pure and Node-testable.
 */
export function getRecentFFmpegLogs() {
  return recentLogs.slice();
}
export function clearFFmpegLogs() {
  recentLogs.length = 0;
}

export function isWasmTrapError(err) {
  const msg = String((err && err.message) || err || '');
  if (/No such file|Invalid (argument|data)|not found|exited with code/i.test(msg)) return false;
  return /memory access out of bounds|out of memory|RuntimeError|abort/i.test(msg);
}

/**
 * A wasm trap (e.g. "memory access out of bounds") bricks the shared instance:
 * every later exec fails the same way until the core is reloaded. Detect it and
 * drop the instance so the next call transparently loads a fresh one instead of
 * failing forever. Ordinary command failures (bad args, missing files) never match.
 * Returns true when a reset happened (caller may retry once).
 */
function noteFFmpegCrash(err) {
  if (!isWasmTrapError(err)) return false;
  ffmpeg = null;
  ffmpegLoaded = false;
  return true;
}

/** Last few ffmpeg stderr lines, for quoting the real cause in errors. */
function ffmpegTail() {
  return recentLogs.slice(-3).join(' / ').slice(-160);
}

/**
 * Run one FFmpeg command against the shared engine.
 * Writes `inputs`, execs `args`, reads `outputs`, then always deletes the
 * temp files (matters when a tool writes a dozen intermediates).
 *
 * @param {object} o
 * @param {string[]} o.args - FFmpeg argv (use fsName() for every file path)
 * @param {Array<{name:string, file?:File, data?:Uint8Array|string}>} o.inputs
 * @param {Array<{name:string, type?:string}>} o.outputs
 * @param {function} o.onProgress - (fraction 0..1, message) => void
 * @returns {Promise<Array<{name:string, bytes:Uint8Array, type:string}>>}
 */
export async function runFFmpeg({ args, inputs = [], outputs = [], onProgress = () => {}, _retried = false }) {
  const ff = await getFFmpeg((p, m) => onProgress(p * 0.3, m));
  const prevSink = progressSink;
  progressSink = (ratio) => onProgress(0.3 + ratio * 0.65);

  const written = inputs.map((i) => i.name);
  try {
    for (const input of inputs) {
      const src = input.data !== undefined ? input.data : await fetchFile(input.file);
      // The worker transfer detaches input buffers, so always send a copy:
      // reusing a buffer (e.g. on retry) would post a detached ArrayBuffer.
      const data = src.slice ? src.slice() : src;
      await ff.writeFile(input.name, data);
    }

    // exec() resolves with the exit code: a nonzero code means ffmpeg gave up
    // (bad combo, unreadable input...) and any partial output must NOT be
    // presented as a success.
    const code = await ff.exec(args);
    if (code !== 0) {
      throw new Error(`FFmpeg exited with code ${code}. The codec/format combination may not be supported in the browser build.`);
    }

    const results = [];
    for (const out of outputs) {
      const data = await ff.readFile(out.name);
      results.push({
        name: out.name,
        bytes: data instanceof Uint8Array ? data : new Uint8Array(data),
        type: out.type || 'application/octet-stream',
      });
    }
    onProgress(1, 'Done!');
    return results;
  } catch (err) {
    // A trap poisons the shared instance; retry once on a transparently
    // reloaded core instead of failing forever. Bounded by _retried.
    if (!_retried && noteFFmpegCrash(err)) {
      progressSink = prevSink;
      return runFFmpeg({ args, inputs, outputs, onProgress, _retried: true });
    }
    noteFFmpegCrash(err);
    const tail = ffmpegTail();
    const detail = String((err && err.message) || err || '').trim();
    // The tail is already part of some errors (e.g. "Aborted()"); avoid the
    // duplicated, unreadable blob the old message produced.
    const bits = [];
    if (tail && !detail.includes(tail)) bits.push(tail);
    if (detail) bits.push(detail);
    throw new Error(`FFmpeg command failed: ${bits.join(' / ')}`);
  } finally {
    progressSink = prevSink;
    for (const n of written.concat(outputs.map((o) => o.name))) {
      try { await ff.deleteFile(n); } catch { /* already gone */ }
    }
  }
}

/**
 * Run one FFmpeg command that writes an unknown number of files (the segment
 * muxer) and read every file whose name starts with `prefix`.
 *
 * runFFmpeg() needs its outputs declared up front, which cannot work here: the
 * muxer decides the count. Listing the wasm FS after the exec is the only
 * reliable way to collect them, and lets callers prune tiny tail segments.
 * Existing single-output callers are untouched.
 */
export async function runFFmpegSegments({
  args,
  inputs = [],
  prefix,
  type = 'application/octet-stream',
  onProgress = () => {},
  _retried = false,
}) {
  const ff = await getFFmpeg((p, m) => onProgress(p * 0.3, m));
  const prevSink = progressSink;
  progressSink = (ratio) => onProgress(0.3 + ratio * 0.65);

  const written = inputs.map((i) => i.name);
  const matches = async () => (await ff.listDir('/'))
    .filter((f) => !f.isDir && f.name.startsWith(prefix))
    .map((f) => f.name)
    .sort();

  try {
    for (const input of inputs) {
      const src = input.data !== undefined ? input.data : await fetchFile(input.file);
      const data = src.slice ? src.slice() : src;
      await ff.writeFile(input.name, data);
    }

    const code = await ff.exec(args);
    if (code !== 0) {
      throw new Error(`FFmpeg exited with code ${code}. The codec/format combination may not be supported in the browser build.`);
    }

    const names = await matches();
    if (!names.length) throw new Error('FFmpeg finished but wrote no output files.');
    const results = [];
    for (const name of names) {
      const data = await ff.readFile(name);
      results.push({
        name,
        bytes: data instanceof Uint8Array ? data : new Uint8Array(data),
        type,
      });
    }
    onProgress(1, 'Done!');
    return results;
  } catch (err) {
    if (!_retried && noteFFmpegCrash(err)) {
      progressSink = prevSink;
      return runFFmpegSegments({ args, inputs, prefix, type, onProgress, _retried: true });
    }
    noteFFmpegCrash(err);
    const tail = ffmpegTail();
    const detail = String((err && err.message) || err || '').trim();
    const bits = [];
    if (tail && !detail.includes(tail)) bits.push(tail);
    if (detail) bits.push(detail);
    throw new Error(`FFmpeg command failed: ${bits.join(' / ')}`);
  } finally {
    progressSink = prevSink;
    let leftovers = [];
    try { leftovers = await matches(); } catch { /* engine already gone */ }
    for (const n of written.concat(leftovers)) {
      try { await ff.deleteFile(n); } catch { /* already gone */ }
    }
  }
}

/**
 * Run several FFmpeg commands against ONE write of the inputs.
 *
 * The exact video path needs a separate command per part, but re-uploading the
 * source into the wasm FS for every part would copy a 100 MB file dozens of
 * times. This keeps the source in place and only swaps the output name.
 * `onResult(index, bytes)` is awaited after each part, so callers can add each
 * part to the results list as it finishes.
 */
export async function runFFmpegSeries({
  jobs = [],
  inputs = [],
  onProgress = () => {},
  onResult = async () => {},
  isCancelled = () => false,
}) {
  const ff = await getFFmpeg((p, m) => onProgress(p * 0.3, m));
  const prevSink = progressSink;
  const written = inputs.map((i) => i.name);
  let produced = 0;

  try {
    for (const input of inputs) {
      const src = input.data !== undefined ? input.data : await fetchFile(input.file);
      const data = src.slice ? src.slice() : src;
      await ff.writeFile(input.name, data);
    }

    for (let i = 0; i < jobs.length; i++) {
      if (isCancelled()) return { cancelled: true, produced };
      const job = jobs[i];
      progressSink = (ratio) => onProgress(0.3 + ((i + ratio) / jobs.length) * 0.65);
      const code = await ff.exec(job.args);
      if (code !== 0) {
        throw new Error(`FFmpeg exited with code ${code} while writing part ${i + 1} of ${jobs.length}.`);
      }
      const data = await ff.readFile(job.outName);
      await onResult(i, data instanceof Uint8Array ? data : new Uint8Array(data));
      produced++;
      try { await ff.deleteFile(job.outName); } catch { /* already gone */ }
      onProgress(0.3 + (0.65 * (i + 1)) / jobs.length, `Part ${i + 1} of ${jobs.length}`);
    }
    onProgress(1, 'Done!');
    return { cancelled: false, produced };
  } catch (err) {
    // A cancelled run killed the worker on purpose - stay quiet and keep the
    // parts that were already handed to the results list.
    if (isCancelled()) return { cancelled: true, produced };
    // No transparent retry here: earlier parts are already on screen, and
    // replaying the series would add them twice.
    noteFFmpegCrash(err);
    const tail = ffmpegTail();
    const detail = String((err && err.message) || err || '').trim();
    const bits = [];
    if (tail && !detail.includes(tail)) bits.push(tail);
    if (detail) bits.push(detail);
    throw new Error(`FFmpeg command failed: ${bits.join(' / ')}`);
  } finally {
    progressSink = prevSink;
    for (const n of written) {
      try { await ff.deleteFile(n); } catch { /* already gone */ }
    }
  }
}

/**
 * Get FFmpeg output arguments for a given output extension.
 * Exported so the Convert tab's argument building is Node-testable.
 */
export function getFFmpegArgs(inputExt, outputExt) {
  const audioCodecs = {
    mp3: ['-c:a', 'libmp3lame', '-b:a', '192k'],
    wav: ['-c:a', 'pcm_s16le'],
    ogg: ['-c:a', 'libvorbis', '-b:a', '192k'],
    aac: ['-c:a', 'aac', '-b:a', '192k'],
    m4a: ['-c:a', 'aac', '-b:a', '192k'],
    flac: ['-c:a', 'flac'],
    opus: ['-c:a', 'libopus', '-b:a', '128k'],
  };

  const videoCodecs = {
    mp4: ['-c:v', 'libx264', '-preset', 'fast', '-c:a', 'aac'],
    webm: ['-c:v', 'libvpx', '-c:a', 'libvorbis', '-b:v', '1M'],
    avi: ['-c:v', 'mpeg4', '-c:a', 'mp3'],
    mkv: ['-c:v', 'libx264', '-preset', 'fast', '-c:a', 'aac'],
    gif: ['-f', 'gif', '-vf', 'fps=10'],
  };

  // Audio output: `-vn` drops the picture, so a video input becomes its
  // soundtrack (MP4 -> MP3). Without it FFmpeg selects the video stream too
  // and the audio muxer refuses it. Harmless for audio inputs.
  if (audioCodecs[outputExt]) {
    return ['-vn', ...audioCodecs[outputExt]];
  }

  // Video output
  if (videoCodecs[outputExt]) {
    return videoCodecs[outputExt];
  }

  // Fallback: just copy streams
  return ['-c', 'copy'];
}

/**
 * Convert an audio or video file using FFmpeg.wasm
 * @param {File} file - The input media file
 * @param {string} outputExt - Target format extension
 * @param {object} options - Conversion options
 * @param {function} options.onProgress - Progress callback (0-100, message)
 * @returns {Promise<Blob>} - Converted media blob
 */
export async function convertMedia(file, outputExt, options = {}) {
  const { onProgress = () => {} } = options;

  // Ensure FFmpeg is loaded (shared singleton - never a second 31MB core)
  await getFFmpeg(onProgress);

  const inputFileName = 'input.' + file.name.split('.').pop().toLowerCase();
  const outputFileName = 'output.' + outputExt;

  onProgress(35, 'Reading file...');

  // Write input file to FFmpeg virtual filesystem
  const fileData = await fetchFile(file);
  await ffmpeg.writeFile(inputFileName, fileData);

  onProgress(45, 'Converting... This may take a while for large files.');

  // Set up progress tracking (single shared listener, see getFFmpeg)
  const prevSink = progressSink;
  progressSink = (ratio) => {
    const pct = Math.min(95, 45 + Math.round(ratio * 50));
    onProgress(pct, `Converting... ${Math.round(ratio * 100)}%`);
  };

  // Build FFmpeg command
  const inputExt = file.name.split('.').pop().toLowerCase();
  const codecArgs = getFFmpegArgs(inputExt, outputExt);

  try {
    const code = await ffmpeg.exec(['-i', inputFileName, ...codecArgs, '-y', outputFileName]);
    if (code !== 0) {
      throw new Error(`FFmpeg exited with code ${code}. The format combination may not be supported.`);
    }
  } catch (err) {
    noteFFmpegCrash(err);
    const tail = ffmpegTail();
    const detail = `${tail} ${(err && err.message) || ''}`;
    if (/matches no streams|does not contain any stream|Stream map .*0:a/i.test(detail)) {
      throw new Error('This video has no audio track, so there is nothing to extract. Pick a video format instead.');
    }
    throw new Error(`Conversion failed${tail ? ' - ' + tail : ''}: ${err.message}. The format combination may not be supported.`);
  } finally {
    progressSink = prevSink;
  }

  onProgress(95, 'Encoding output...');

  // Read output file
  const outputData = await ffmpeg.readFile(outputFileName);

  // Clean up
  try {
    await ffmpeg.deleteFile(inputFileName);
    await ffmpeg.deleteFile(outputFileName);
  } catch (e) {
    // Ignore cleanup errors
  }

  const mimeType = OUTPUT_MIME_TYPES[outputExt] || 'application/octet-stream';
  const blob = new Blob([outputData.buffer], { type: mimeType });

  onProgress(100, 'Done!');
  return blob;
}

/**
 * Check if FFmpeg is already loaded
 */
export function isFFmpegLoaded() {
  return ffmpegLoaded;
}

/**
 * Check if FFmpeg is currently loading (core downloading).
 */
export function isFFmpegLoading() {
  return ffmpegLoading;
}

/**
 * Drop the shared engine (terminating its worker when possible) so the next
 * call transparently loads a fresh one. Used by Cancel and by trap recovery.
 * Safe to call any time, even mid-run: in-flight calls fail fast and the UI
 * discards their late results via its own run ids.
 */
export function resetFFmpegEngine() {
  try {
    if (ffmpeg && typeof ffmpeg.terminate === 'function') ffmpeg.terminate();
  } catch { /* already dead */ }
  ffmpeg = null;
  ffmpegLoaded = false;
  ffmpegLoading = false;
}
