/**
 * PDF -> text pure helpers (src/pdftools/pdfText.js).
 * Run: node scripts/test-pdftext.mjs
 */
import {
  textItemsToLines,
  cleanExtractedText,
  needsOcr,
  docxXmlToText,
} from '../src/pdftools/pdfText.js';
import { PDF_TOOLS } from '../src/pdftools/pdfTab.js';

let pass = 0;
const fails = [];
function check(name, cond, extra = '') {
  if (cond) pass++;
  else fails.push(`${name}${extra ? ' :: ' + extra : ''}`);
}

const item = (str, x, y, size = 12) => ({ str, transform: [size, 0, 0, size, x, y] });

{
  // Rows are grouped by baseline, sorted top-down, then left-right.
  const lines = textItemsToLines([
    item('world', 60, 700),
    item('Hello ', 10, 700),
    item('second line', 10, 680),
    { str: '   ', transform: [12, 0, 0, 12, 10, 660] },
    { str: null, transform: [12, 0, 0, 12, 10, 650] },
  ]);
  check('lines: groups by baseline', lines[0] === 'Hello world', JSON.stringify(lines));
  check('lines: sorts top to bottom', lines[1] === 'second line');
  check('lines: drops blank/null items', lines.length === 2, JSON.stringify(lines));
}

{
  const raw = 'exam-\nple continues\r\nline two   \n\n\n\nend  \u0000\u0007';
  const clean = cleanExtractedText(raw);
  check('clean: joins hyphenated breaks', clean.includes('example continues'), clean);
  check('clean: strips control chars', !/[\u0000-\u0008]/.test(clean));
  check('clean: collapses blank lines', !/\n{3,}/.test(clean), JSON.stringify(clean));
  check('clean: trims trailing spaces', !/ $/m.test(clean));
  check('clean: keeps text without break hyphens', cleanExtractedText('well-known') === 'well-known');
  check('clean: empty input', cleanExtractedText('') === '');
}

{
  check('ocr: empty page needs OCR', needsOcr(''));
  check('ocr: tiny text layer needs OCR', needsOcr('  12  '));
  check('ocr: real text does not', !needsOcr('This page already has a text layer.'));
  check('ocr: custom threshold', needsOcr('short text', 5) === false);
}

{
  const xml = '<w:p><w:r><w:t>Hello</w:t></w:r><w:r><w:tab/><w:t>world</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>A &amp; B &lt;ok&gt;</w:t></w:r><w:br/><w:r><w:t>next</w:t></w:r></w:p>';
  const text = docxXmlToText(xml);
  check('docx: paragraphs become lines', text.split('\n')[0] === 'Hello\tworld', JSON.stringify(text));
  check('docx: entities decoded', text.includes('A & B <ok>'), text);
  check('docx: breaks become newlines', text.includes('A & B <ok>\nnext'), text);
  check('docx: empty input', docxXmlToText('') === '');
}

{
  check('tools: PDF -> text is registered', PDF_TOOLS.some((t) => t.id === 'text'));
  check('tools: every tool has a short label', PDF_TOOLS.every((t) => t.short && t.label));
}

console.log(`PDF text tests: ${pass} passed, ${fails.length} failed`);
if (fails.length) {
  for (const f of fails) console.error('  FAIL ' + f);
  process.exit(1);
}
