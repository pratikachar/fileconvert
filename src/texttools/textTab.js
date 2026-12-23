/**
 * Text & Dev Tools tab - instant utilities, everything local.
 * Pure logic lives in texttools.js (Node-tested); this file is UI only.
 * JsBarcode is lazy-imported so the ~100 KB only downloads when requested.
 */
import { marked } from 'marked';
import { revealPanel } from '../utils/scrollPanel.js';
import {
  formatJSON, b64encode, b64decode, urlEncode, urlDecode, parseJWT,
  genPassword, passwordCharset, countWords, diffLines, UNIT_CATEGORIES,
  convertUnit, tsToDate, dateToTs, testRegex, convertColor,
} from './texttools.js';
import {
  TRANSLATOR_LANGS, planTranslation, describePlan, planModelCount,
  translateText, translatorCache, clearTranslatorCache, MODEL_MB,
  detectSourceLanguage, langName,
} from './translator.js';
import { prepareTaskNotify, notifyTaskDone, taskStartedAt } from '../utils/notify.js';

const $ = (id) => document.getElementById(id);

export const TEXT_TOOLS = [
  { id: 'json', label: '{} JSON', short: '{} JSON' },
  { id: 'base64', label: '🔣 Base64', short: '🔣 B64' },
  { id: 'url', label: '🔗 URL codec', short: '🔗 URL' },
  { id: 'jwt', label: '🎫 JWT decode', short: '🎫 JWT' },
  { id: 'password', label: '🔑 Passwords', short: '🔑 PW' },
  { id: 'words', label: '📝 Word count', short: '📝 Words' },
  { id: 'translate', label: '🌐 Translate', short: '🌐 Tr' },
  { id: 'diff', label: '🔀 Text diff', short: '🔀 Diff' },
  { id: 'markdown', label: '📄 Markdown', short: '📄 MD' },
  { id: 'barcode', label: '📊 Barcodes', short: '📊 Codes' },
  { id: 'units', label: '📏 Units', short: '📏 Units' },
  { id: 'time', label: '⏱ Timestamps', short: '⏱ Time' },
  { id: 'regex', label: '🧪 Regex', short: '🧪 Regex' },
  { id: 'color', label: '🎨 Colors', short: '🎨 Color' },
];

let activeTool = 'json';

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
  t._timer = setTimeout(() => t.classList.remove('show'), 2600);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function copyText(text, what = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} to clipboard`);
  } catch {
    toast('Clipboard blocked by the browser - select and copy manually');
  }
}

export function setupTextTab() {
  $('text-toolbar').addEventListener('click', (e) => {
    const btn = e.target.closest('.audio-tool-btn');
    if (!btn) return;
    activeTool = btn.dataset.tool;
    renderTextTools();
    renderTextPanel();
    revealPanel($('text-panel'));
  });
  // Shorter rail labels on phones (rail only - the open panel is untouched).
  if (window.matchMedia) {
    window.matchMedia('(max-width: 640px)').addEventListener('change', () => renderTextTools());
  }
  renderTextTools();
  renderTextPanel();
}

function renderTextTools() {
  const narrow = window.matchMedia && window.matchMedia('(max-width: 640px)').matches;
  $('text-toolbar').innerHTML = TEXT_TOOLS.map((t) =>
    `<button type="button" class="audio-tool-btn${activeTool === t.id ? ' active' : ''}" data-tool="${t.id}">${narrow && t.short ? t.short : t.label}</button>`
  ).join('');
}

function outShell(extra = '') {
  return `<div class="editor-actions"><button type="button" class="btn-secondary btn-mini" data-tt-copy style="display:none">Copy output</button></div>
    <pre id="tt-out" class="tt-out${extra}" hidden></pre>`;
}

function showOut(text, isErr = false) {
  const pre = $('tt-out');
  pre.hidden = false;
  pre.textContent = text;
  pre.classList.toggle('tt-err', !!isErr);
  const btn = document.querySelector('[data-tt-copy]');
  btn.style.display = '';
  btn.onclick = () => copyText(text);
}

function renderTextPanel() {
  const el = $('text-panel');
  const t = activeTool;

  if (t === 'json') {
    el.innerHTML = `
      <label class="control-label" for="tt-json-in">JSON</label>
      <textarea id="tt-json-in" class="form-textarea" rows="7" placeholder='{"hello": "world"}'></textarea>
      <div class="editor-actions">
        <button type="button" class="btn-primary btn-mini" id="tt-json-fmt">Format</button>
        <button type="button" class="btn-secondary btn-mini" id="tt-json-min">Minify</button>
      </div>${outShell()}`;
    $('tt-json-fmt').addEventListener('click', () => {
      const r = formatJSON($('tt-json-in').value, 2);
      showOut(r.ok ? r.out : r.error, !r.ok);
    });
    $('tt-json-min').addEventListener('click', () => {
      const r = formatJSON($('tt-json-in').value, 0);
      showOut(r.ok ? r.out : r.error, !r.ok);
    });
    return;
  }

  if (t === 'base64') {
    el.innerHTML = `
      <label class="control-label" for="tt-b64-in">Text</label>
      <textarea id="tt-b64-in" class="form-textarea" rows="5" placeholder="Hello, world!"></textarea>
      <div class="editor-actions">
        <button type="button" class="btn-primary btn-mini" id="tt-b64-e">Encode</button>
        <button type="button" class="btn-secondary btn-mini" id="tt-b64-d">Decode</button>
      </div>${outShell()}`;
    $('tt-b64-e').addEventListener('click', () => showOut(b64encode($('tt-b64-in').value)));
    $('tt-b64-d').addEventListener('click', () => {
      const r = b64decode($('tt-b64-in').value);
      showOut(r.ok ? r.out : r.error, !r.ok);
    });
    return;
  }

  if (t === 'url') {
    el.innerHTML = `
      <label class="control-label" for="tt-url-in">Text / URL</label>
      <textarea id="tt-url-in" class="form-textarea" rows="4" placeholder="hello world & more"></textarea>
      <div class="editor-actions">
        <button type="button" class="btn-primary btn-mini" id="tt-url-e">Encode</button>
        <button type="button" class="btn-secondary btn-mini" id="tt-url-d">Decode</button>
      </div>${outShell()}`;
    $('tt-url-e').addEventListener('click', () => showOut(urlEncode($('tt-url-in').value)));
    $('tt-url-d').addEventListener('click', () => {
      const r = urlDecode($('tt-url-in').value);
      showOut(r.ok ? r.out : r.error, !r.ok);
    });
    return;
  }

  if (t === 'jwt') {
    el.innerHTML = `
      <label class="control-label" for="tt-jwt-in">Token</label>
      <textarea id="tt-jwt-in" class="form-textarea" rows="4" placeholder="eyJhbGciOi..."></textarea>
      <div class="editor-actions">
        <button type="button" class="btn-primary btn-mini" id="tt-jwt-go">Decode</button>
      </div>
      <p class="field-hint">Decodes only - the signature is never verified and your token never leaves this page.</p>${outShell()}`;
    $('tt-jwt-go').addEventListener('click', () => {
      const r = parseJWT($('tt-jwt-in').value);
      showOut(r.ok
        ? `alg: ${r.header.alg || '(missing)'} · signature ${r.signed ? 'present (not verified)' : 'ABSENT'}\n\n--- header ---\n${JSON.stringify(r.header, null, 2)}\n\n--- payload ---\n${JSON.stringify(r.payload, null, 2)}`
        : r.error, !r.ok);
    });
    return;
  }

  if (t === 'password') {
    el.innerHTML = `
      <label class="control-label" for="tt-pw-len">Length (<span id="tt-pw-lenv">20</span>)</label>
      <input type="range" id="tt-pw-len" min="4" max="128" value="20">
      <label class="control-inline"><input type="checkbox" id="tt-pw-lower" checked /> a-z</label>
      <label class="control-inline"><input type="checkbox" id="tt-pw-upper" checked /> A-Z</label>
      <label class="control-inline"><input type="checkbox" id="tt-pw-digits" checked /> 0-9</label>
      <label class="control-inline"><input type="checkbox" id="tt-pw-symbols" /> symbols</label>
      <div class="editor-actions">
        <button type="button" class="btn-primary btn-mini" id="tt-pw-go">Generate</button>
      </div>
      <p class="field-hint">Uses your device's cryptographic RNG - never Math.random.</p>${outShell()}`;
    $('tt-pw-len').addEventListener('input', (e) => { $('tt-pw-lenv').textContent = e.target.value; });
    const opts = () => ({
      lower: $('tt-pw-lower').checked, upper: $('tt-pw-upper').checked,
      digits: $('tt-pw-digits').checked, symbols: $('tt-pw-symbols').checked,
    });
    $('tt-pw-go').addEventListener('click', () => {
      const set = passwordCharset(opts());
      if (!set) { showOut('Enable at least one character set.', true); return; }
      const r = genPassword(+$('tt-pw-len').value, opts());
      showOut(r.ok ? r.out : r.error, !r.ok);
    });
    return;
  }

  if (t === 'words') {
    el.innerHTML = `
      <label class="control-label" for="tt-wc-in">Text</label>
      <textarea id="tt-wc-in" class="form-textarea" rows="7" placeholder="Paste text here…"></textarea>
      <div id="tt-wc-out" class="tt-stats"></div>`;
    const update = () => {
      const c = countWords($('tt-wc-in').value);
      $('tt-wc-out').innerHTML =
        `<span><b>${c.words}</b> words</span><span><b>${c.chars}</b> chars</span>` +
        `<span><b>${c.charsNoSpaces}</b> no spaces</span><span><b>${c.lines}</b> lines</span>` +
        `<span>~<b>${c.minutes}</b> min read</span>`;
    };
    $('tt-wc-in').addEventListener('input', update);
    update();
    return;
  }

  if (t === 'translate') {
    const opts = (sel, allowAuto = false) =>
      (allowAuto ? `<option value="auto"${sel === 'auto' ? ' selected' : ''}>🌐 Auto-detect</option>` : '') +
      TRANSLATOR_LANGS.map((l) =>
        `<option value="${l.code}"${l.code === sel ? ' selected' : ''}>${l.name}</option>`).join('');
    el.innerHTML = `
      <div class="tr-row">
        <div class="tr-col"><label class="control-label" for="tt-tr-from">From</label>
          <select id="tt-tr-from" class="form-select">${opts('auto', true)}</select></div>
        <button type="button" class="btn-secondary btn-mini tr-swap" id="tt-tr-swap" aria-label="Swap languages" title="Swap languages">⇄</button>
        <div class="tr-col"><label class="control-label" for="tt-tr-to">To</label>
          <select id="tt-tr-to" class="form-select">${opts('hi')}</select></div>
      </div>
      <p class="field-hint" id="tt-tr-route"></p>
      <label class="control-label" for="tt-tr-in">Text <span class="field-hint">(<span id="tt-tr-len">0</span> / 4000 chars)</span></label>
      <textarea id="tt-tr-in" class="form-textarea" rows="6" maxlength="4000" placeholder="Paste text to translate…"></textarea>
      <div class="editor-actions">
        <button type="button" class="btn-primary btn-mini" id="tt-tr-go">Translate</button>
        <button type="button" class="btn-secondary btn-mini" id="tt-tr-clear">Clear</button>
      </div>
      <div class="progress-section hidden" id="tt-tr-progress">
        <div class="progress-bar-track"><div class="progress-bar-fill" id="tt-tr-bar" style="width:0%"></div></div>
        <p class="progress-text" id="tt-tr-status">Working…</p>
      </div>
      <label class="control-label" for="tt-tr-out">Translation</label>
      <textarea id="tt-tr-out" class="form-textarea" rows="6" readonly placeholder="Translation appears here…"></textarea>
      <div class="editor-actions">
        <button type="button" class="btn-secondary btn-mini" id="tt-tr-copy">Copy</button>
        <button type="button" class="btn-secondary btn-mini" id="tt-tr-dl">Download .txt</button>
        <button type="button" class="btn-secondary btn-mini" id="tt-tr-speak">🔊 Speak this</button>
      </div>
      <p class="field-hint">Runs fully on this device with OPUS-MT. No account, no quota, no text sent anywhere. Each model downloads once (≈${MODEL_MB} MB) and stays cached.</p>
      <div class="editor-actions"><button type="button" class="btn-secondary btn-mini" id="tt-tr-models">Manage downloaded models</button></div>
      <div class="field-hint" id="tt-tr-cache"></div>`;

    let detectedSource = null;
    const resolveSource = () => {
      if ($('tt-tr-from').value !== 'auto') return $('tt-tr-from').value;
      const code = detectSourceLanguage($('tt-tr-in').value);
      return code && TRANSLATOR_LANGS.some((l) => l.code === code) ? code : null;
    };
    const syncRoute = () => {
      const auto = $('tt-tr-from').value === 'auto';
      const from = resolveSource();
      const to = $('tt-tr-to').value;
      detectedSource = auto ? from : null;
      const go = $('tt-tr-go');
      if (auto && !from) {
        $('tt-tr-route').textContent = $('tt-tr-in').value.trim()
          ? 'Could not detect the source language — pick it from the From list.'
          : 'Auto-detect: paste text and the language is recognised from its script and common words.';
        if (go) go.disabled = !$('tt-tr-in').value.trim();
        return null;
      }
      if (from === to) {
        $('tt-tr-route').textContent = auto
          ? `Detected ${langName(from)} · target is the same, so Translate will switch it to ${from === 'en' ? 'Hindi' : 'English'}.`
          : 'Pick two different languages.';
        if (go) go.disabled = !auto;
        return null;
      }
      const plan = planTranslation(from, to);
      const prefix = auto ? `Detected ${langName(from)} · ` : '';
      $('tt-tr-route').textContent = prefix + describePlan(plan, from, to) +
        (plan && plan.length ? ` · ${planModelCount(plan) * MODEL_MB} MB download once` : '');
      if (go) go.disabled = !plan || !plan.length;
      return plan;
    };
    const setStatus = (msg, pct) => {
      $('tt-tr-progress').classList.remove('hidden');
      $('tt-tr-status').textContent = msg;
      $('tt-tr-bar').style.width = `${Math.max(0, Math.min(100, pct || 0))}%`;
    };
    const setResult = (text) => {
      $('tt-tr-out').value = text;
      $('tt-tr-go').disabled = false;
      const disabled = !text;
      ['tt-tr-copy', 'tt-tr-dl', 'tt-tr-speak'].forEach((id) => { $(id).disabled = disabled; });
    };
    const refreshCache = async () => {
      const box = $('tt-tr-cache');
      try {
        const info = await translatorCache();
        if (!info.entries) { box.textContent = 'No translation models cached yet.'; return; }
        box.textContent = `${info.models.length || info.entries} model(s) cached · ${(info.bytes / 1048576).toFixed(0)} MB. Clear at any time - they re-download when needed.`;
      } catch (err) {
        box.textContent = 'Model cache unavailable: ' + (err && err.message ? err.message : err);
      }
    };

    $('tt-tr-in').addEventListener('input', () => {
      $('tt-tr-len').textContent = $('tt-tr-in').value.length;
      if ($('tt-tr-from').value === 'auto') syncRoute();
    });
    $('tt-tr-from').addEventListener('change', syncRoute);
    $('tt-tr-to').addEventListener('change', syncRoute);
    $('tt-tr-swap').addEventListener('click', () => {
      const from = $('tt-tr-from').value;
      const to = $('tt-tr-to').value;
      $('tt-tr-from').value = to;
      $('tt-tr-to').value = from === 'auto'
        ? (detectedSource && detectedSource !== to ? detectedSource : (to === 'en' ? 'hi' : 'en'))
        : from;
      syncRoute();
    });
    $('tt-tr-clear').addEventListener('click', () => {
      $('tt-tr-in').value = '';
      $('tt-tr-len').textContent = '0';
      setResult('');
      $('tt-tr-progress').classList.add('hidden');
    });
    $('tt-tr-go').addEventListener('click', async () => {
      const auto = $('tt-tr-from').value === 'auto';
      let from = resolveSource();
      let to = $('tt-tr-to').value;
      const text = $('tt-tr-in').value;
      if (!text.trim()) { setStatus('Type or paste some text first.', 0); return; }
      if (auto && !from) {
        setStatus('Could not detect the source language — pick it from the From list.', 0);
        return;
      }
      if (from === to) {
        to = to === 'en' ? 'hi' : 'en';
        $('tt-tr-to').value = to;
        toast(`Detected ${langName(from)} — target switched to ${langName(to)}`);
      }
      const plan = syncRoute();
      if (!plan || !plan.length) { setStatus('Pick two different supported languages.', 0); return; }
      prepareTaskNotify();
      const t0 = performance.now();
      setResult('');
      $('tt-tr-go').disabled = true;
      setStatus(`Preparing ${planModelCount(plan)} model(s)…`, 2);
      try {
        const out = await translateText(text, from, to, (p) => {
          const step = p.step || 1;
          const steps = p.steps || 1;
          if (p.phase === 'loading') {
            setStatus(`Downloading / loading model ${step}/${steps}… ${Math.round(p.percent || 0)}%`, 4 + (p.percent || 0) * 0.4);
          } else {
            setStatus(`Translating ${step}/${steps}… ${p.done}/${p.total}`, 50 + (p.done / Math.max(1, p.total)) * 48);
          }
        });
        setResult(out);
        const secs = ((performance.now() - t0) / 1000).toFixed(1);
        setStatus(`Done in ${secs}s · ${out.length} chars.`, 100);
        refreshCache();
        toast('Translation ready');
        notifyTaskDone('Translation ready', `${out.length} characters translated to ${langName(to)}.`, { startedAt: t0 });
      } catch (err) {
        setStatus('Translation failed: ' + (err && err.message ? err.message : err), 0);
        $('tt-tr-go').disabled = false;
        notifyTaskDone('Translation failed', String((err && err.message) || err), { startedAt: t0 });
      }
    });
    $('tt-tr-copy').addEventListener('click', () => copyText($('tt-tr-out').value, 'Translation copied'));
    $('tt-tr-dl').addEventListener('click', () => {
      const text = $('tt-tr-out').value;
      if (!text) return;
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `translation-${detectedSource || $('tt-tr-from').value}-${$('tt-tr-to').value}.txt`;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    });
    $('tt-tr-speak').addEventListener('click', () => {
      const text = $('tt-tr-out').value;
      if (!text) return;
      if (typeof window.__ttsSpeakText === 'function') {
        window.__ttsSpeakText(text);
      } else {
        toast('Open the Speech tab to use text-to-speech');
      }
    });
    $('tt-tr-models').addEventListener('click', async () => {
      const box = $('tt-tr-cache');
      box.textContent = 'Checking model cache…';
      const info = await translatorCache().catch(() => null);
      if (!info) { box.textContent = 'Model cache unavailable in this browser.'; return; }
      if (!info.entries) { box.textContent = 'No translation models cached yet.'; return; }
      box.innerHTML = `${info.models.length || info.entries} model(s) cached · ${(info.bytes / 1048576).toFixed(0)} MB · <button type="button" class="btn-secondary btn-mini" id="tt-tr-clear-cache">Delete</button>`;
      $('tt-tr-clear-cache').addEventListener('click', async () => {
        const n = await clearTranslatorCache();
        toast(`Deleted ${n} cached model file(s)`);
        refreshCache();
      });
    });
    syncRoute();
    setResult('');
    refreshCache();
    return;
  }

  if (t === 'diff') {
    el.innerHTML = `
      <label class="control-label" for="tt-diff-a">Original</label>
      <textarea id="tt-diff-a" class="form-textarea" rows="5" placeholder="line one&#10;line two"></textarea>
      <label class="control-label" for="tt-diff-b">Changed</label>
      <textarea id="tt-diff-b" class="form-textarea" rows="5" placeholder="line one&#10;line 2"></textarea>
      <div class="editor-actions">
        <button type="button" class="btn-primary btn-mini" id="tt-diff-go">Compare</button>
      </div>
      <div id="tt-diff-out" class="tt-diff" hidden></div>`;
    $('tt-diff-go').addEventListener('click', () => {
      const r = diffLines($('tt-diff-a').value, $('tt-diff-b').value);
      const box = $('tt-diff-out');
      box.hidden = false;
      box.innerHTML = r.ok
        ? r.rows.map((row) => `<div class="tt-d${row.t === ' ' ? 's' : row.t === '+' ? 'a' : 'd'}">${row.t} ${escapeHtml(row.text) || ' '}</div>`).join('')
        : `<div class="tt-err">${escapeHtml(r.error)}</div>`;
    });
    return;
  }

  if (t === 'markdown') {
    el.innerHTML = `
      <label class="control-label" for="tt-md-in">Markdown</label>
      <textarea id="tt-md-in" class="form-textarea" rows="7" placeholder="# Hello&#10;&#10;**bold** and *italic*"></textarea>
      <label class="control-label">Preview</label>
      <div id="tt-md-out" class="tt-md"></div>`;
    const update = () => { $('tt-md-out').innerHTML = marked($('tt-md-in').value); };
    $('tt-md-in').addEventListener('input', update);
    update();
    return;
  }

  if (t === 'barcode') {
    el.innerHTML = `
      <label class="control-label" for="tt-bc-val">Value</label>
      <input type="text" id="tt-bc-val" class="form-input" value="590123412345" maxlength="48" />
      <label class="control-label" for="tt-bc-fmt">Format</label>
      <select id="tt-bc-fmt" class="form-select">
        <option value="CODE128" selected>CODE128 (any text)</option>
        <option value="EAN13">EAN-13 (12-13 digits)</option>
      </select>
      <p class="editor-hint" id="tt-bc-msg"></p>
      <div id="tt-bc-wrap" class="tt-barcode"></div>
      <div class="editor-actions">
        <button type="button" class="btn-secondary btn-mini" id="tt-bc-dl">Download SVG</button>
      </div>`;
    let svgEl = null;
    const render = async () => {
      const val = $('tt-bc-val').value.trim();
      const fmt = $('tt-bc-fmt').value;
      const msg = $('tt-bc-msg');
      const wrap = $('tt-bc-wrap');
      wrap.innerHTML = '';
      if (!val) { msg.textContent = 'Type a value first.'; return; }
      if (fmt === 'EAN13' && !/^\d{12,13}$/.test(val)) {
        msg.textContent = 'EAN-13 needs exactly 12 or 13 digits.';
        return;
      }
      msg.textContent = '';
      try {
        const { default: JsBarcode } = await import('jsbarcode');
        svgEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        JsBarcode(svgEl, val, { format: fmt, displayValue: true, fontSize: 16, margin: 8 });
        wrap.appendChild(svgEl);
      } catch (err) {
        msg.textContent = 'Cannot encode that value: ' + (err && err.message ? err.message : err);
      }
    };
    $('tt-bc-val').addEventListener('input', render);
    $('tt-bc-fmt').addEventListener('change', render);
    $('tt-bc-dl').addEventListener('click', () => {
      if (!svgEl) { toast('Render a barcode first'); return; }
      const blob = new Blob([new XMLSerializer().serializeToString(svgEl)], { type: 'image/svg+xml' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `barcode-${$('tt-bc-val').value.trim()}.svg`;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    });
    render();
    return;
  }

  if (t === 'units') {
    const cats = Object.entries(UNIT_CATEGORIES).map(([v, c]) => `<option value="${v}">${c.label}</option>`).join('');
    el.innerHTML = `
      <label class="control-label" for="tt-u-cat">Category</label>
      <select id="tt-u-cat" class="form-select">${cats}</select>
      <label class="control-label" for="tt-u-val">Value</label>
      <input type="number" id="tt-u-val" class="form-input" value="1" step="any" />
      <div class="sliders-row">
        <div><label class="control-label" for="tt-u-from">From</label><select id="tt-u-from" class="form-select"></select></div>
        <div><label class="control-label" for="tt-u-to">To</label><select id="tt-u-to" class="form-select"></select></div>
      </div>${outShell()}`;
    const syncUnits = () => {
      const units = Object.keys(UNIT_CATEGORIES[$('tt-u-cat').value].units);
      $('tt-u-from').innerHTML = units.map((u) => `<option>${u}</option>`).join('');
      $('tt-u-to').innerHTML = units.map((u) => `<option${u === units[1] ? ' selected' : ''}>${u}</option>`).join('');
      convert();
    };
    const convert = () => {
      const r = convertUnit($('tt-u-val').value, $('tt-u-from').value, $('tt-u-to').value, $('tt-u-cat').value);
      showOut(r.ok ? `${$('tt-u-val').value} ${$('tt-u-from').value} = ${+r.out.toFixed(6)} ${$('tt-u-to').value}` : r.error, !r.ok);
    };
    $('tt-u-cat').addEventListener('change', syncUnits);
    ['tt-u-val', 'tt-u-from', 'tt-u-to'].forEach((id) => $(id).addEventListener('input', convert));
    syncUnits();
    return;
  }

  if (t === 'time') {
    el.innerHTML = `
      <label class="control-label" for="tt-ts-in">Unix timestamp (s or ms)</label>
      <input type="text" id="tt-ts-in" class="form-input" inputmode="numeric" placeholder="1718450000" />
      <div class="editor-actions">
        <button type="button" class="btn-secondary btn-mini" id="tt-ts-now">Use now</button>
        <button type="button" class="btn-primary btn-mini" id="tt-ts-go">To date</button>
      </div>
      <label class="control-label" for="tt-ts-date">Date</label>
      <input type="text" id="tt-ts-date" class="form-input" placeholder="2026-05-01T12:00:00Z" />
      <div class="editor-actions">
        <button type="button" class="btn-primary btn-mini" id="tt-ts-back">To timestamp</button>
      </div>${outShell()}`;
    $('tt-ts-now').addEventListener('click', () => { $('tt-ts-in').value = String(Math.floor(Date.now() / 1000)); });
    $('tt-ts-go').addEventListener('click', () => {
      const r = tsToDate($('tt-ts-in').value);
      showOut(r.ok ? `${r.out}\n${r.local}` : r.error, !r.ok);
    });
    $('tt-ts-back').addEventListener('click', () => {
      const r = dateToTs($('tt-ts-date').value);
      showOut(r.ok ? `seconds: ${r.s}\nms: ${r.ms}` : r.error, !r.ok);
    });
    return;
  }

  if (t === 'regex') {
    el.innerHTML = `
      <label class="control-label" for="tt-rx-pat">Pattern</label>
      <input type="text" id="tt-rx-pat" class="form-input" value="\\b\\w+@\\w+\\.\\w+\\b" />
      <label class="control-inline"><input type="checkbox" id="tt-rx-g" checked /> g <input type="checkbox" id="tt-rx-i" /> i <input type="checkbox" id="tt-rx-m" /> m</label>
      <label class="control-label" for="tt-rx-text">Test text</label>
      <textarea id="tt-rx-text" class="form-textarea" rows="5" placeholder="mail me at test@example.com"></textarea>
      <div id="tt-rx-out" class="tt-diff" hidden></div>`;
    const run = () => {
      const flags = ($('tt-rx-g').checked ? 'g' : '') + ($('tt-rx-i').checked ? 'i' : '') + ($('tt-rx-m').checked ? 'm' : '');
      const r = testRegex($('tt-rx-pat').value, flags, $('tt-rx-text').value);
      const box = $('tt-rx-out');
      box.hidden = false;
      if (!r.ok) { box.innerHTML = `<div class="tt-err">${escapeHtml(r.error)}</div>`; return; }
      box.innerHTML = r.matches.length
        ? r.matches.map((m, i) => `<div class="tt-ds"><b>#${i + 1}</b> <code>${escapeHtml(m.match)}</code> at ${m.index}${m.groups.length ? ` <span class="field-hint">groups: ${m.groups.map((g) => escapeHtml(g ?? '')).join(' · ')}</span>` : ''}</div>`).join('')
        : '<div class="field-hint">No matches.</div>';
    };
    ['tt-rx-pat', 'tt-rx-text'].forEach((id) => $(id).addEventListener('input', run));
    ['tt-rx-g', 'tt-rx-i', 'tt-rx-m'].forEach((id) => $(id).addEventListener('change', run));
    run();
    return;
  }

  if (t === 'color') {
    const hasDropper = typeof window.EyeDropper === 'function';
    el.innerHTML = `
      <div class="sliders-row">
        <div><label class="control-label" for="tt-c-in">Color (#rgb, #rrggbb, rgb(), hsl())</label>
        <input type="text" id="tt-c-in" class="form-input" value="#c0392b" /></div>
        <div><label class="control-label" for="tt-c-pick">Pick</label>
        <input type="color" id="tt-c-pick" value="#c0392b" style="width:100%;height:42px;padding:2px;"></div>
      </div>
      <div class="editor-actions">
        <button type="button" class="btn-secondary btn-mini" id="tt-c-drop"${hasDropper ? '' : ' disabled'}>🎯 Pick from screen</button>
      </div>
      <p class="editor-hint" id="tt-c-msg">${hasDropper ? '' : 'Screen picking needs a Chromium browser - the color box above works everywhere.'}</p>
      <div id="tt-c-out"></div>`;
    const run = () => {
      const r = convertColor($('tt-c-in').value);
      $('tt-c-out').innerHTML = r.ok
        ? `<div class="pal-swatch"><span class="pal-dot" style="background:${r.hex}"></span><span><b>${r.hex}</b><br><span class="field-hint">${r.rgb} · ${r.hsl}</span></span></div>
           <div class="editor-actions"><button type="button" class="btn-secondary btn-mini" id="tt-c-copy">Copy HEX</button></div>`
        : `<p class="editor-hint">${escapeHtml(r.error)}</p>`;
      const btn = $('tt-c-copy');
      if (btn) btn.addEventListener('click', () => copyText(r.hex, 'HEX copied'));
      if (r.ok) $('tt-c-pick').value = r.hex;
    };
    $('tt-c-in').addEventListener('input', run);
    $('tt-c-pick').addEventListener('input', (e) => {
      $('tt-c-in').value = e.target.value;
      run();
    });
    if (hasDropper) {
      $('tt-c-drop').addEventListener('click', async () => {
        try {
          const dropper = new window.EyeDropper();
          const { sRGBHex } = await dropper.open();
          $('tt-c-in').value = sRGBHex;
          run();
        } catch (err) {
          if (err && err.name !== 'AbortError') $('tt-c-msg').textContent = 'Picker failed: ' + (err.message || err);
        }
      });
    }
    run();
  }
}
