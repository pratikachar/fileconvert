/**
 * Speech tab - voice cache.
 *
 * Voices are 60-75 MB each, so they are never bundled: they stream from
 * HuggingFace on first use and are stored in the Origin Private File System
 * (OPFS). That gives instant reuse, offline support, and lets the user delete
 * them. When OPFS is unavailable (some private modes) the downloaded Blob is
 * kept in memory for the session instead.
 */

import { configFileName, modelFileName } from './catalog.js';

const DIR_NAME = 'fileforge-tts';
/** id -> { blob: Blob, config: object } when OPFS is unavailable. */
const memory = new Map();

async function opfsDir(create = true) {
  if (!navigator.storage || typeof navigator.storage.getDirectory !== 'function') {
    throw new Error('OPFS unavailable');
  }
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(DIR_NAME, { create });
}

async function readFile(name) {
  try {
    const dir = await opfsDir(false);
    const handle = await dir.getFileHandle(name);
    return await handle.getFile();
  } catch {
    return null;
  }
}

async function writeFile(name, data) {
  const dir = await opfsDir(true);
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(data);
  } finally {
    await writable.close();
  }
}

async function removeFile(name) {
  try {
    const dir = await opfsDir(false);
    await dir.removeEntry(name);
  } catch {
    /* already gone */
  }
}

/** Stream a URL into memory, reporting bytes as they arrive. */
async function fetchBytes(url, { signal, onProgress } = {}) {
  const res = await fetch(url, { signal, mode: 'cors' });
  if (!res.ok) throw new Error(`Voice download failed (HTTP ${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  if (!res.body) {
    const buf = await res.arrayBuffer();
    onProgress && onProgress(buf.byteLength, buf.byteLength);
    return new Uint8Array(buf);
  }
  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress && onProgress(loaded, total);
  }
  const out = new Uint8Array(loaded);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/** Does this voice have a cached model + config? */
export async function isStored(voiceId) {
  if (memory.has(voiceId)) return true;
  const model = await readFile(modelFileName(voiceId));
  if (!model) return false;
  const config = await readFile(configFileName(voiceId));
  return !!config;
}

/**
 * Return `{ model: ArrayBuffer, config: object, cached: boolean }` for a voice,
 * downloading and caching it when needed.
 *
 * @param {string} voiceId
 * @param {{model:string,config:string}} urls
 * @param {{onProgress?:function, signal?:AbortSignal}} opts - onProgress(loaded,total)
 */
export async function ensureVoice(voiceId, urls, opts = {}) {
  const { onProgress, signal } = opts;
  if (!urls) throw new Error('Unknown voice');

  // Cache hit ---------------------------------------------------------------
  const cachedModel = await readFile(modelFileName(voiceId));
  const cachedConfig = await readFile(configFileName(voiceId));
  if (cachedModel && cachedConfig) {
    const config = JSON.parse(await cachedConfig.text());
    return { model: await cachedModel.arrayBuffer(), config, cached: true };
  }

  const mem = memory.get(voiceId);
  if (mem) {
    return { model: await mem.blob.arrayBuffer(), config: mem.config, cached: true };
  }

  // Download ----------------------------------------------------------------
  onProgress && onProgress(0, 0, 'config');
  const configBytes = await fetchBytes(urls.config, { signal });
  let config;
  try {
    config = JSON.parse(new TextDecoder().decode(configBytes));
  } catch {
    throw new Error('Voice config is not valid JSON');
  }
  if (!config || !config.audio || !config.espeak) {
    throw new Error('Voice config is missing audio/espeak settings');
  }

  const modelBytes = await fetchBytes(urls.model, {
    signal,
    onProgress: (loaded, total) => onProgress && onProgress(loaded, total, 'model'),
  });

  const blob = new Blob([modelBytes], { type: 'application/octet-stream' });
  const configText = JSON.stringify(config);

  try {
    await writeFile(modelFileName(voiceId), modelBytes);
    await writeFile(configFileName(voiceId), configText);
  } catch {
    // Quota/private-mode fallback: keep the blob for this session only.
    memory.set(voiceId, { blob, config });
  }

  return { model: modelBytes.buffer, config, cached: false };
}

/** Delete one cached voice (no-op when absent). */
export async function deleteVoice(voiceId) {
  memory.delete(voiceId);
  await removeFile(modelFileName(voiceId));
  await removeFile(configFileName(voiceId));
}

/** Cached voice ids. */
export async function listStored() {
  const ids = new Set(memory.keys());
  try {
    const dir = await opfsDir(false);
    for await (const name of dir.keys()) {
      if (name.endsWith('.onnx')) ids.add(name.slice(0, -5));
    }
  } catch {
    /* no OPFS */
  }
  return [...ids];
}

/** Total bytes used by the cache (best effort). */
export async function storedBytes() {
  let total = 0;
  for (const { blob } of memory.values()) total += blob.size;
  try {
    const dir = await opfsDir(false);
    for await (const name of dir.keys()) {
      try {
        const handle = await dir.getFileHandle(name);
        const file = await handle.getFile();
        total += file.size;
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* no OPFS */
  }
  return total;
}

export async function storageEstimate() {
  let usage = 0;
  let quota = 0;
  let persisted = false;
  try {
    const est = await navigator.storage.estimate();
    usage = est.usage || 0;
    quota = est.quota || 0;
  } catch {
    /* unsupported */
  }
  try {
    persisted = await navigator.storage.persisted();
  } catch {
    /* unsupported */
  }
  return { usage, quota, persisted };
}

/** Ask the browser to keep the cache when storage is tight. */
export async function requestPersist() {
  try {
    if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
  } catch {
    /* unsupported */
  }
  return false;
}
