/**
 * Talking Photo - downloaded model cache.
 *
 * Same idea as the Speech voice cache: nothing heavy ships with the app. The
 * Wav2Lip checkpoint (145 MB) and MediaPipe's face landmarker (3.6 MB) are
 * fetched on first use, stored in OPFS, and deletable. A user who only makes
 * one 5-second clip still gets the real model; a return visit works offline.
 */

const DIR_NAME = 'fileforge-lipsync';
const memory = new Map();

export const MODEL_SPECS = Object.freeze({
  wav2lip: {
    id: 'wav2lip',
    file: 'wav2lip_gan.onnx',
    label: 'Wav2Lip 96 GAN',
    url: 'https://huggingface.co/bluefoxcreation/Wav2lip-Onnx/resolve/main/wav2lip_gan.onnx',
    sizeMB: 138.5,
    license: 'Wav2Lip research licence - personal / non-commercial use only',
    licenseUrl: 'https://github.com/Rudrabha/Wav2Lip#license-and-citation',
    notice:
      'The Wav2Lip weights are released for research and personal use. Do not use this mode for commercial ' +
      'work or to impersonate anyone without consent. The checkpoint is downloaded by you, not by this site.',
  },
  face: {
    id: 'face',
    file: 'face_landmarker.task',
    label: 'MediaPipe Face Landmarker',
    // Google Storage sends no ACAO, so this goes through the same-origin
    // /mp-data proxy configured in vite.config.js / vercel.json / netlify.toml.
    url: '/mp-data/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
    sizeMB: 3.6,
    license: 'Apache 2.0',
    licenseUrl: 'https://github.com/google-ai-edge/mediapipe#license',
    notice: 'Apache 2.0 face mesh model by Google. Runs locally; the photo is never uploaded.',
  },
});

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

async function fetchBytes(url, { signal, onProgress } = {}) {
  const res = await fetch(url, { signal, mode: 'cors' });
  if (!res.ok) throw new Error(`Model download failed (HTTP ${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  if (!res.body) {
    const buf = await res.arrayBuffer();
    onProgress && onProgress(buf.byteLength, total || buf.byteLength);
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

export function modelById(id) {
  return MODEL_SPECS[id] || null;
}

export async function isModelStored(id) {
  if (memory.has(id)) return true;
  const spec = modelById(id);
  if (!spec) return false;
  return !!(await readFile(spec.file));
}

/**
 * @returns {Promise<{data: ArrayBuffer, cached: boolean}>}
 */
export async function ensureModel(id, { onProgress, signal } = {}) {
  const spec = modelById(id);
  if (!spec) throw new Error(`Unknown model: ${id}`);

  const cached = await readFile(spec.file);
  if (cached) {
    return { data: await cached.arrayBuffer(), cached: true };
  }
  const mem = memory.get(id);
  if (mem) return { data: mem.slice(0), cached: true };

  if (navigator.storage && navigator.storage.persist) {
    try {
      await navigator.storage.persist();
    } catch {
      /* not fatal */
    }
  }

  const bytes = await fetchBytes(spec.url, { signal, onProgress });
  try {
    await writeFile(spec.file, bytes);
  } catch {
    // Quota / private mode: keep it for this session only.
    memory.set(id, bytes);
  }
  return { data: bytes.buffer, cached: false };
}

export async function deleteModel(id) {
  const spec = modelById(id);
  if (!spec) return;
  memory.delete(id);
  await removeFile(spec.file);
}

/** Cached models with byte sizes, newest/unknown order. */
export async function listModels() {
  const out = new Map();
  for (const [id, bytes] of memory) out.set(id, bytes.byteLength);
  try {
    const dir = await opfsDir(false);
    for await (const name of dir.keys()) {
      const spec = Object.values(MODEL_SPECS).find((m) => m.file === name);
      if (!spec) continue;
      try {
        const handle = await dir.getFileHandle(name);
        out.set(spec.id, (await handle.getFile()).size);
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* no OPFS */
  }
  return [...out].map(([id, bytes]) => ({ id, bytes }));
}

export async function modelsBytes() {
  const list = await listModels();
  return list.reduce((sum, m) => sum + m.bytes, 0);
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
