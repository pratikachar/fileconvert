/**
 * PDF -> text.
 *
 * Two stages, both local:
 *   1. the real text layer (pdf.js). Fast and exact for digital PDFs.
 *   2. OCR fallback per page (tesseract.js, already used by the Image Editor)
 *      when a page has (almost) no text layer - i.e. a scan or a photo.
 *
 * Pure helpers (line building, de-hyphenation, DOCX XML) live at the top so
 * scripts/test-pdftext.mjs can test them in Node. pdf.js/tesseract are imported
 * lazily inside loadPdfjs()/extractPdfText() and never at module scope.
 */

let pdfjsPromise = null;

/** Lazy pdf.js loader. The worker is bundled same-origin (COEP-safe). */
export function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const pdfjs = await import('pdfjs-dist');
      const workerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
      pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
      return pdfjs;
    })().catch((err) => {
      pdfjsPromise = null;
      throw err;
    });
  }
  return pdfjsPromise;
}
/**
 * pdf.js text items -> reading-order lines.
 *
 * Items are grouped by baseline (y), nearest row wins, then sorted by x within
 * the row. That is enough for prose, reports and letters; complex multi-column
 * layouts can interleave, which the UI states plainly.
 */
export function textItemsToLines(items) {
  const rows = [];
  for (const it of items || []) {
    if (!it || typeof it.str !== 'string' || !it.str.trim()) continue;
    const t = it.transform || [1, 0, 0, 10, 0, 0];
    const x = Number(t[4]) || 0;
    const y = Number(t[5]) || 0;
    const size = Math.abs(Number(t[3]) || 10) || 10;
    const tolerance = Math.max(1.5, size * 0.42);
    let row = null;
    for (const r of rows) {
      if (Math.abs(r.y - y) <= tolerance) {
        row = r;
        break;
      }
    }
    if (!row) {
      row = { y, size, items: [] };
      rows.push(row);
    }
    row.items.push({ x, str: it.str, eol: !!it.hasEOL });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map((r) => {
    const parts = r.items.sort((a, b) => a.x - b.x).map((i) => i.str);
    return parts.join('').replace(/[ \t]+/g, ' ').trim();
  });
}

/**
 * Normalise extracted/OCR text: fix hyphenated line breaks, strip stray
 * control characters, collapse >2 blank lines and trailing spaces.
 */
export function cleanExtractedText(text) {
  if (!text) return '';
  return String(text)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    // "exam-\nple" -> "example", but keep real compounds ("well-\nknown").
    .replace(/([A-Za-z])-\n([a-z])/g, '$1$2')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, '').replace(/^[ \t]+/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** True when a page needs OCR because its text layer is missing or junk. */
export function needsOcr(text, minChars = 12) {
  return String(text || '').replace(/\s/g, '').length < minChars;
}

/**
 * Pull readable text out of word/document.xml (DOCX). Pure string work so it
 * can be tested without a browser.
 */
export function docxXmlToText(xml) {
  if (!xml) return '';
  return cleanExtractedText(
    String(xml)
      .replace(/<w:tab\/>/g, '\t')
      .replace(/<w:br\/>/g, '\n')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&')
  );
}

async function canvasFromPdfPage(page) {
  const base = page.getViewport({ scale: 1 });
  const longest = Math.max(base.width, base.height);
  // ~1800 px is enough for body text and keeps tesseract fast.
  const scale = Math.min(2.6, Math.max(1.2, 1800 / Math.max(1, longest)));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  await page.render({ canvas, canvasContext: ctx, viewport }).promise;
  return canvas;
}

/**
 * Extract all text from a PDF File/Blob.
 *
 * @param {File|Blob} file
 * @param {object} [opts]
 * @param {boolean} [opts.ocr=true]  OCR pages whose text layer is empty
 * @param {string}  [opts.ocrLang='eng']
 * @param {function} [opts.onProgress] ({phase, page, pages, status, progress})
 * @returns {Promise<{text: string, pages: number, ocrPages: number, chars: number}>}
 */
export async function extractPdfText(file, { ocr = true, ocrLang = 'eng', onProgress = () => {} } = {}) {
  if (!file) throw new Error('Pick a PDF first');
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjs.getDocument({
    data,
    isEvalSupported: false,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
  }).promise;
  const out = [];
  let ocrPages = 0;

  try {
    for (let n = 1; n <= doc.numPages; n++) {
      onProgress({ phase: 'reading', page: n, pages: doc.numPages });
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let text = cleanExtractedText(textItemsToLines(content.items).join('\n'));

      if (ocr && needsOcr(text)) {
        onProgress({ phase: 'rendering', page: n, pages: doc.numPages });
        try {
          const canvas = await canvasFromPdfPage(page);
          const { recognizeImage } = await import('../editors/ocr.js');
          const result = await recognizeImage(
            canvas,
            (p) =>
              onProgress({
                phase: 'ocr',
                page: n,
                pages: doc.numPages,
                status: p && p.status,
                progress: p && p.progress,
              }),
            { mode: 'smart', lang: ocrLang }
          );
          const ocrText = cleanExtractedText(result.text);
          if (ocrText) {
            text = ocrText;
            ocrPages++;
          }
        } catch (err) {
          // Keep the (tiny) text layer rather than failing the whole document.
          onProgress({
            phase: 'ocr-failed',
            page: n,
            pages: doc.numPages,
            message: String((err && err.message) || err),
          });
        }
      }

      if (text) out.push(text);
      page.cleanup();
    }
  } finally {
    try {
      await doc.destroy();
    } catch {
      /* ignore */
    }
  }

  const text = out.join('\n\n');
  return { text, pages: doc.numPages, ocrPages, chars: text.length };
}
