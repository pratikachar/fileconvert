/**
 * Copy the onnxruntime-web wasm runtime that @huggingface/transformers bundles
 * (a newer build than the app's top-level onnxruntime-web) into public/ort-hf/
 * so the translator loads it same-origin under COEP require-corp.
 *
 * Only the SIMD + threaded files are needed; transformers.js never falls back
 * to the plain non-SIMD runtime on current browsers.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const nested = join(root, 'node_modules', '@huggingface', 'transformers', 'node_modules', 'onnxruntime-web', 'dist');
const flat = join(root, 'node_modules', 'onnxruntime-web', 'dist');
const srcDir = existsSync(nested) ? nested : flat;
const outDir = join(root, 'public', 'ort-hf');
mkdirSync(outDir, { recursive: true });

let n = 0;
for (const f of readdirSync(srcDir)) {
  if (/^ort-wasm-simd-threaded(?:\.jsep)?\.(wasm|mjs)$/.test(f)) {
    copyFileSync(join(srcDir, f), join(outDir, f));
    console.log('copied', f);
    n++;
  }
}
if (n === 0) {
  console.error('No transformers.js onnxruntime-web wasm files found. Run npm install first.');
  process.exit(1);
}
console.log('translator wasm ready in public/ort-hf (gitignored).');
