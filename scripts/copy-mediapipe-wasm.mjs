/**
 * Stage the MediaPipe Tasks Vision wasm runtime into public/mediapipe/
 * (gitignored), mirroring copy-ort-wasm.mjs / copy-ocr.mjs.
 *
 * The talking-photo mode uses FaceLandmarker for face detection and the
 * puppet mode. Under COEP require-corp the wasm loader must fetch these files
 * same-origin, so they can never come from a CDN at runtime.
 */
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = resolve(root, 'node_modules/@mediapipe/tasks-vision/wasm');
const destDir = resolve(root, 'public/mediapipe');
mkdirSync(destDir, { recursive: true });

const FILES = ['vision_wasm_internal.js', 'vision_wasm_internal.wasm'];

let copied = 0;
let skipped = 0;
let total = 0;
for (const file of FILES) {
  const src = resolve(srcDir, file);
  const dest = resolve(destDir, file);
  if (!existsSync(src)) {
    console.error(`Missing ${file} in @mediapipe/tasks-vision - reinstall the package.`);
    process.exit(1);
  }
  if (existsSync(dest) && statSync(dest).size === statSync(src).size) {
    skipped++;
    total += statSync(dest).size;
    continue;
  }
  copyFileSync(src, dest);
  copied++;
  total += statSync(dest).size;
}
console.log(
  `mediapipe assets ready (copied ${copied}, skipped ${skipped}) - ${(total / 1024 / 1024).toFixed(1)} MB`
);
