/**
 * Stage pdf.js resources into public/pdfjs/ (gitignored), mirroring the other
 * copy-*.mjs scripts.
 *
 * - standard_fonts: PDFs that rely on the 14 base fonts render correctly when
 *   pdf.js converts a scanned/mixed page to canvas for OCR.
 * - cmaps: text extraction for CJK documents with non-embedded CID fonts.
 *
 * The worker itself is bundled by Vite through `?url` in src/pdftools/pdfText.js.
 */
import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'node_modules', 'pdfjs-dist');
const out = join(root, 'public', 'pdfjs');

if (!existsSync(join(src, 'build', 'pdf.worker.min.mjs'))) {
  console.error('pdfjs-dist is missing. Run npm install first.');
  process.exit(1);
}

let folders = 0;
for (const dir of ['standard_fonts', 'cmaps']) {
  const from = join(src, dir);
  if (!existsSync(from)) continue;
  const to = join(out, dir);
  mkdirSync(to, { recursive: true });
  cpSync(from, to, { recursive: true });
  console.log(`copied ${dir} (${readdirSync(to).length} files)`);
  folders++;
}

if (!folders) {
  console.error('No pdf.js resource folders found.');
  process.exit(1);
}
console.log('pdf.js resources ready in public/pdfjs (gitignored).');
