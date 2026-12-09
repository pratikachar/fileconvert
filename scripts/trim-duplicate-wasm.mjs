/**
 * Vite bundles the onnxruntime-web wasm binaries because its runtime references
 * them through `new URL(..., import.meta.url)`. Every ORT consumer in this app
 * sets `wasmPaths` to a self-hosted folder (`/ort/` or `/ort-hf/`) BEFORE
 * creating a session, so the hashed copies in dist/assets are never requested.
 *
 * Removing them keeps the static deploy ~45 MB smaller - meaningful on free
 * Vercel/Netlify tiers. This runs only after `vite build`.
 */
import { readdirSync, statSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const assets = join(root, 'dist', 'assets');
let freed = 0;
let removed = 0;

for (const f of readdirSync(assets)) {
  if (!/^ort-wasm-.*\.wasm$/.test(f)) continue;
  const p = join(assets, f);
  freed += statSync(p).size;
  unlinkSync(p);
  removed++;
}

console.log(`trim: removed ${removed} unused ort wasm asset(s), saved ${(freed / 1048576).toFixed(1)} MB`);
