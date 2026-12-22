/**
 * Talking Photo result history.
 *
 * Keeps every generated video for the current session so the user can click
 * between them, preview any of them, download one, or download all as a ZIP.
 * Object URL creation/revocation is injected so the store can be unit-tested
 * in Node without a browser.
 */

export function createResultStore(options = {}) {
  const createUrl = options.createUrl || ((blob) => URL.createObjectURL(blob));
  const revokeUrl = options.revokeUrl || ((url) => URL.revokeObjectURL(url));
  const now = options.now || (() => new Date());

  const items = [];
  const usedNames = new Set();
  let seq = 0;
  let activeId = null;

  function stamp(date) {
    try {
      return date.toISOString().replace(/[:.]/g, '-').slice(0, 19);
    } catch {
      return 'video';
    }
  }

  function makeName() {
    const base = `talking-photo-${stamp(now())}`;
    let name = `${base}.mp4`;
    let n = 2;
    while (usedNames.has(name)) name = `${base}-${n++}.mp4`;
    usedNames.add(name);
    return name;
  }

  function active() {
    return items.find((item) => item.id === activeId) || null;
  }

  return {
    get items() {
      return items.slice();
    },
    get size() {
      return items.length;
    },
    get activeId() {
      return activeId;
    },
    active,
    add(blob, meta = {}) {
      const item = {
        id: ++seq,
        name: meta.name || makeName(),
        blob,
        url: createUrl(blob),
        size: (blob && blob.size) || 0,
        mime: (blob && blob.type) || 'video/mp4',
        fps: meta.fps || 0,
        durationSec: meta.durationSec || 0,
        width: meta.width || 0,
        height: meta.height || 0,
        trimmed: !!meta.trimmed,
        cap: meta.cap || 0,
      };
      items.push(item);
      activeId = item.id;
      return item;
    },
    setActive(id) {
      if (!items.some((item) => item.id === id)) return null;
      activeId = id;
      return active();
    },
    remove(id) {
      const idx = items.findIndex((item) => item.id === id);
      if (idx === -1) return null;
      const [gone] = items.splice(idx, 1);
      try {
        revokeUrl(gone.url);
      } catch {
        /* ignore */
      }
      if (activeId === id) {
        const next = items[Math.min(idx, items.length - 1)] || null;
        activeId = next ? next.id : null;
      }
      return active();
    },
    clear() {
      for (const item of items) {
        try {
          revokeUrl(item.url);
        } catch {
          /* ignore */
        }
      }
      items.length = 0;
      activeId = null;
      usedNames.clear();
    },
  };
}

/** One-line summary shown under the video preview. */
export function resultMetaText(r, fmtDuration, formatBytes) {
  if (!r) return '';
  const parts = [];
  if (r.durationSec) parts.push(fmtDuration(r.durationSec));
  if (r.size) parts.push(formatBytes(r.size));
  if (r.width && r.height) parts.push(`${r.width}×${r.height}`);
  if (r.fps) parts.push(`${r.fps} fps`);
  if (r.trimmed && r.cap) parts.push(`trimmed to ${r.cap}s`);
  return parts.join(' · ');
}

/** Names for ZIP entries, de-duplicated even if a caller passes repeats. */
export function uniqueZipNames(list) {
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
