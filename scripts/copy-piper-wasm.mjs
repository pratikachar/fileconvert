// Copies the Piper phonemizer (espeak-ng) wasm build into public/tts/ so the
// Speech tab loads it same-origin (COEP require-corp) and it ships with the
// static build. public/tts is gitignored - files are generated from
// node_modules at dev/build time, keeping the repo light.
//
// The upstream glue is a classic Emscripten factory that assigns a global
// `createPiperPhonemize`; appending an ES export lets a module worker import()
// it. The .data file is the compressed espeak-ng-data filesystem (~17 MB) and
// is fetched once, then kept by the HTTP cache.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = join(root, 'node_modules', '@diffusionstudio', 'piper-wasm', 'build');
const outDir = join(root, 'public', 'tts');
mkdirSync(outDir, { recursive: true });

for (const f of ['piper_phonemize.wasm', 'piper_phonemize.data']) {
  copyFileSync(join(srcDir, f), join(outDir, f));
  console.log('copied', f);
}

const glue = readFileSync(join(srcDir, 'piper_phonemize.js'), 'utf8');
const withExport = /\bexport\s+default\b/.test(glue)
  ? glue
  : `${glue}\n\nexport default createPiperPhonemize;\n`;
writeFileSync(join(outDir, 'piper_phonemize.js'), withExport);
console.log('copied piper_phonemize.js (+ESM export)');
