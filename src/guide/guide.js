/**
 * Footer user guide: a searchable modal that explains every tab and can run a
 * small interactive demo (switch tab + prefill) without leaving the page.
 *
 * All copy lives in guideData.js (pure, Node-tested). This file is DOM wiring.
 */
import { GUIDE } from './guideData.js';

const $ = (id) => document.getElementById(id);

function gotoTab(tab) {
  const btn = $(`tab-btn-${tab}`);
  if (btn) btn.click();
}

function openTextTool(tool) {
  gotoTab('text');
  const btn = document.querySelector(`#text-toolbar [data-tool="${tool}"]`);
  if (btn) btn.click();
}

function setValue(id, value, eventName = 'input') {
  const el = $(id);
  if (!el) return;
  el.value = value;
  el.dispatchEvent(new Event(eventName, { bubbles: true }));
}

function toast(msg) {
  let t = $('app-toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'app-toast';
    t.className = 'toast';
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), 3000);
}

/** Interactive demos keyed by the `id` in guideData.js. */
const DEMOS = {
  'tts-sample': () => {
    gotoTab('speech');
    const voice = $('speech-mode-voice');
    if (voice) voice.click();
    setValue('tts-text', 'Hello! This is FileForgeX speaking entirely on your device.');
    return 'Sample loaded - press Generate speech.';
  },
  json: () => {
    openTextTool('json');
    setValue('tt-json-in', '{"name":"FileForgeX","private":true,"tools":["pdf","translate","tts"]}');
    const fmt = $('tt-json-fmt');
    if (fmt) fmt.click();
    return 'JSON sample formatted.';
  },
  b64: () => {
    openTextTool('base64');
    setValue('tt-b64-in', 'Hello, world!');
    const encode = $('tt-b64-e');
    if (encode) encode.click();
    return 'Base64 sample encoded.';
  },
  translate: () => {
    openTextTool('translate');
    setValue('tt-tr-in', 'Hello! How are you today?');
    const from = $('tt-tr-from');
    const to = $('tt-tr-to');
    if (from) from.value = 'en';
    if (to) {
      to.value = 'hi';
      to.dispatchEvent(new Event('change', { bubbles: true }));
    }
    if (from) from.dispatchEvent(new Event('change', { bubbles: true }));
    return 'English → Hindi ready - press Translate. The model downloads once.';
  },
  'pdf-text': () => {
    gotoTab('pdf');
    return 'Upload any PDF, then open 📝 PDF → Text.';
  },
};

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function sectionHtml(section, match) {
  const demoButtons = (section.demos || [])
    .filter((d) => DEMOS[d.id])
    .map((d) => `<button type="button" class="btn-secondary btn-mini" data-guide-demo="${d.id}" title="${escapeHtml(d.hint || '')}">▶ ${escapeHtml(d.label)}</button>`)
    .join('');
  return `
    <details class="guide-section"${match ? ' open' : ''}>
      <summary><span class="guide-icon">${section.icon}</span><span class="guide-title">${escapeHtml(section.title)}</span></summary>
      <p class="guide-summary">${escapeHtml(section.summary)}</p>
      <h4>What it does</h4>
      <ul>${section.features.map((f) => `<li>${escapeHtml(f)}</li>`).join('')}</ul>
      <h4>How to use it</h4>
      <ol>${section.howto.map((f) => `<li>${escapeHtml(f)}</li>`).join('')}</ol>
      <h4>Troubleshooting</h4>
      <ul>${section.fixes.map((f) => `<li>${escapeHtml(f)}</li>`).join('')}</ul>
      <div class="guide-demo-row">
        <button type="button" class="btn-secondary btn-mini" data-guide-tab="${section.tab}">Open ${escapeHtml(section.title)}</button>
        ${demoButtons}
      </div>
      ${demoButtons ? '<p class="field-hint guide-demo-hint">Demos open the right tab and prefill an example - nothing is uploaded.</p>' : ''}
    </details>`;
}

function renderGuide(query = '') {
  const body = $('guide-body');
  if (!body) return;
  const q = query.trim().toLowerCase();
  const matches = GUIDE.filter((s) => {
    if (!q) return true;
    return [s.title, s.summary, s.tab, ...s.features, ...s.howto, ...s.fixes, ...(s.demos || []).map((d) => d.label)]
      .join(' ')
      .toLowerCase()
      .includes(q);
  });
  body.innerHTML = matches.length
    ? matches.map((s, i) => sectionHtml(s, q || i === 0)).join('')
    : `<p class="field-hint">No matches for “${escapeHtml(query)}”. Try “OCR”, “PDF”, “translate”, “private” or “video”.</p>`;

  body.querySelectorAll('[data-guide-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      gotoTab(btn.dataset.guideTab);
      closeGuide();
      toast('Tab opened');
    });
  });
  body.querySelectorAll('[data-guide-demo]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const run = DEMOS[btn.dataset.guideDemo];
      if (!run) return;
      const msg = run();
      closeGuide();
      if (msg) toast(msg);
    });
  });
}

function closeGuide() {
  const dialog = $('guide-dialog');
  if (dialog) dialog.classList.add('hidden');
}

function openGuide() {
  const dialog = $('guide-dialog');
  if (!dialog) return;
  dialog.classList.remove('hidden');
  renderGuide($('guide-search') ? $('guide-search').value : '');
  if ($('guide-search')) $('guide-search').focus();
}

export function setupGuide() {
  if (!$('guide-dialog')) return;
  renderGuide('');
  const open = $('guide-open');
  if (open) open.addEventListener('click', openGuide);
  const close = $('guide-close');
  if (close) close.addEventListener('click', closeGuide);
  const dialog = $('guide-dialog');
  dialog.addEventListener('click', (e) => { if (e.target === dialog) closeGuide(); });
  const search = $('guide-search');
  if (search) search.addEventListener('input', () => renderGuide(search.value));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeGuide();
  });
}
