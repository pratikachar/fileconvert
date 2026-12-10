/**
 * On-device text translation (Helsinki-NLP OPUS-MT via Transformers.js).
 *
 * Everything runs locally in WebAssembly; models download on first use from
 * the Hugging Face CDN and stay in the browser Cache API afterwards. No text
 * ever leaves the device.
 *
 * Routing is pure and tested in scripts/test-translator.mjs:
 *   - dedicated en<->hi / en<->es / en<->fr / en<->de / en<->it / en<->ru /
 *     en<->ar / en<->zh / en<->ja pairs when one exists,
 *   - en->bn/ta/te/mr/gu/ur through the multilingual `opus-mt-en-mul` model
 *     with its `>>ben<<`-style target token,
 *   - any->en through `opus-mt-mul-en`,
 *   - everything else pivots through English.
 *
 * @huggingface/transformers is imported lazily so its ~1 MB runtime stays out
 * of the main bundle until the Translate tool is actually opened.
 */

export const TRANSLATOR_LANGS = Object.freeze([
  { code: 'en', name: 'English', token: 'eng' },
  { code: 'hi', name: 'Hindi', token: 'hin' },
  { code: 'bn', name: 'Bengali', token: 'ben' },
  { code: 'es', name: 'Spanish', token: 'spa' },
  { code: 'fr', name: 'French', token: 'fra' },
  { code: 'de', name: 'German', token: 'deu' },
  { code: 'it', name: 'Italian', token: 'ita' },
  { code: 'ru', name: 'Russian', token: 'rus' },
  { code: 'ar', name: 'Arabic', token: 'ara' },
  { code: 'zh', name: 'Chinese (Simplified)', token: 'zho' },
  { code: 'ja', name: 'Japanese', token: 'jpn' },
  { code: 'ta', name: 'Tamil', token: 'tam' },
  { code: 'te', name: 'Telugu', token: 'tel' },
  { code: 'mr', name: 'Marathi', token: 'mar' },
  { code: 'gu', name: 'Gujarati', token: 'guj' },
  { code: 'ur', name: 'Urdu', token: 'urd' },
]);

const byCode = new Map(TRANSLATOR_LANGS.map((l) => [l.code, l]));

/** Dedicated bilingual checkpoints that exist as ONNX on the HF hub. */
export const DIRECT_MODELS = Object.freeze({
  'en-hi': 'Xenova/opus-mt-en-hi',
  'hi-en': 'Xenova/opus-mt-hi-en',
  'en-es': 'Xenova/opus-mt-en-es',
  'es-en': 'Xenova/opus-mt-es-en',
  'en-fr': 'Xenova/opus-mt-en-fr',
  'fr-en': 'Xenova/opus-mt-fr-en',
  'en-de': 'Xenova/opus-mt-en-de',
  'de-en': 'Xenova/opus-mt-de-en',
  'en-it': 'Xenova/opus-mt-en-it',
  'it-en': 'Xenova/opus-mt-it-en',
  'en-ru': 'Xenova/opus-mt-en-ru',
  'ru-en': 'Xenova/opus-mt-ru-en',
  'en-ar': 'Xenova/opus-mt-en-ar',
  'ar-en': 'Xenova/opus-mt-ar-en',
  'en-zh': 'Xenova/opus-mt-en-zh',
  'zh-en': 'Xenova/opus-mt-zh-en',
  // OPUS uses the `jap` language id for Japanese.
  'en-ja': 'Xenova/opus-mt-en-jap',
  'ja-en': 'Xenova/opus-mt-ja-en',
});

export const EN_MUL_MODEL = 'Xenova/opus-mt-en-mul';
export const MUL_EN_MODEL = 'Xenova/opus-mt-mul-en';

/** Rough download of one quantized OPUS-MT pair (encoder + decoder + vocab). */
export const MODEL_MB = 112;

export function langName(code) {
  return (byCode.get(code) || {}).name || code;
}

function step(model, kind, token = null) {
  return { model, kind, token };
}

/**
 * Work out which checkpoints (in order) perform `from -> to`.
 * Returns [] when source and target are equal, or null when unsupported.
 */
export function planTranslation(from, to) {
  if (!byCode.has(from) || !byCode.has(to)) return null;
  if (from === to) return [];
  const direct = DIRECT_MODELS[`${from}-${to}`];
  if (direct) return [step(direct, 'direct')];

  const target = byCode.get(to);
  if (from === 'en' && target && target.token) {
    return [step(EN_MUL_MODEL, 'en-mul', `>>${target.token}<<`)];
  }
  if (to === 'en' && from !== 'en') {
    // opus-mt-mul-en recognises the source language itself - no token.
    return [step(MUL_EN_MODEL, 'mul-en')];
  }
  // Non-English -> non-English: pivot through English.
  if (from !== 'en' && to !== 'en') {
    const first = planTranslation(from, 'en');
    const second = planTranslation('en', to);
    if (first && second) return [...first, ...second];
  }
  return null;
}

/** Human explanation of a plan, shown above the Translate button. */
export function describePlan(plan, from, to) {
  if (!plan) return 'That language pair is not available.';
  if (!plan.length) return 'Pick two different languages.';
  if (plan.length === 1) {
    const s = plan[0];
    if (s.kind === 'direct') return `Direct model: ${langName(from)} → ${langName(to)}`;
    if (s.kind === 'en-mul') return `Multilingual model: ${langName(from)} → ${langName(to)}`;
    return `Multilingual model: ${langName(from)} → ${langName(to)}`;
  }
  return `Pivots through English: ${langName(from)} → English → ${langName(to)} (2 models)`;
}

/** Number of distinct model files a plan has to download once. */
export function planModelCount(plan) {
  return new Set((plan || []).map((s) => s.model)).size;
}

/**
 * Split a paragraph into pieces of at most `max` characters, preferring
 * sentence boundaries (Latin + Devanagari + CJK stops) and falling back to
 * word boundaries, then a hard cut.
 */
export function splitChunks(paragraph, max = 420) {
  const text = String(paragraph || '').replace(/\s+/g, ' ').trim();
  if (!text) return [];
  if (text.length <= max) return [text];

  const sentences = text.match(/[^.!?。！？।]+[.!?。！？।]+["')\]]*|[^.!?。！？।]+$/g) || [text];
  const chunks = [];
  let current = '';
  const push = () => {
    if (current.trim()) chunks.push(current.trim());
    current = '';
  };
  for (const sentence of sentences) {
    const s = sentence.trim();
    if (!s) continue;
    if ((current + ' ' + s).trim().length <= max) {
      current = current ? `${current} ${s}` : s;
      continue;
    }
    push();
    if (s.length <= max) {
      current = s;
      continue;
    }
    // Long sentence: pack words, hard-split any single monster word.
    for (const word of s.split(' ')) {
      if (word.length > max) {
        push();
        for (let i = 0; i < word.length; i += max) chunks.push(word.slice(i, i + max));
        continue;
      }
      if ((current + ' ' + word).trim().length <= max) {
        current = current ? `${current} ${word}` : word;
      } else {
        push();
        current = word;
      }
    }
  }
  push();
  return chunks;
}

export function splitParagraphs(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/* ------------------------------------------------------------------ */
/* Source-language auto-detection                                     */
/* ------------------------------------------------------------------ */

// Devanagari is shared by Hindi and Marathi; a handful of function words is
// enough to tell them apart on normal prose. Same idea for Arabic vs Urdu.
const MARATHI_WORDS = /(आहे|आहेत|मराठी|काय|नाही|आणि|तुम्ही|मला|झाले|करा)/;
const URDU_CHARS = /[\u067E\u0686\u0698\u06AF\u06BA\u06BE\u06D2]/; // پ چ ژ گ ں ھ ے

const LATIN_HINTS = [
  {
    code: 'es',
    chars: /[ñ¿¡]/g,
    words: /\b(el|la|los|las|una|que|es|para|con|por|del|hola|gracias|está|cómo|muy|pero|buenos|días)\b/gi,
  },
  {
    code: 'fr',
    chars: /[àâçèêëîïôûùüÿœ]/g,
    words: /\b(le|la|les|des|une|est|et|pour|avec|dans|que|qui|sur|pas|bonjour|merci|très|comment|vous)\b/gi,
  },
  {
    code: 'de',
    chars: /[äöüß]/g,
    words: /\b(der|die|das|und|ist|ein|eine|mit|für|auf|nicht|sich|hallo|danke|wie|sehr|geht|dir)\b/gi,
  },
  {
    code: 'it',
    chars: /[ìòù]/g,
    words: /\b(il|lo|gli|una|che|è|e|per|con|non|ciao|grazie|come|questo|molto|sono|stai)\b/gi,
  },
];

const ENGLISH_HINTS =
  /\b(the|a|an|this|that|these|those|is|are|am|was|were|and|or|but|of|to|in|on|at|for|with|from|by|as|it|i|you|he|she|we|they|my|your|not|no|yes|have|has|had|do|does|did|can|will|would|should|could|what|when|where|who|how|why|hello|hi|thanks|please)\b/gi;

function detectLatin(src) {
  const english = (src.match(ENGLISH_HINTS) || []).length;
  let best = { code: 'en', score: 0 };
  for (const hint of LATIN_HINTS) {
    const chars = (src.match(hint.chars) || []).length;
    const words = (src.match(hint.words) || []).length;
    const score = chars * 1.5 + words - english * 1.2;
    if (score > best.score) best = { code: hint.code, score };
  }
  return best.score >= 2 ? best.code : 'en';
}

/**
 * Guess the source language of a text sample, returning a translator language
 * code (or null when there are no letters). Unsupported-but-recognisable
 * languages (e.g. Portuguese) are returned as their code so the UI can say so
 * instead of silently translating them as English.
 */
export function detectSourceLanguage(text) {
  const src = String(text || '');
  const letters = src.match(/\p{L}/gu) || [];
  if (!letters.length) return null;
  const total = letters.length;
  const count = (re) => (src.match(re) || []).length;

  // Japanese first: kana is decisive even when the text is mostly kanji.
  if (count(/[\u3040-\u30FF]/g) / total >= 0.15) return 'ja';

  const scripts = [
    ['bn', /[\u0980-\u09FF]/g],
    ['gu', /[\u0A80-\u0AFF]/g],
    ['ta', /[\u0B80-\u0BFF]/g],
    ['te', /[\u0C00-\u0C7F]/g],
    ['ru', /[\u0400-\u04FF]/g],
    ['zh', /[\u4E00-\u9FFF]/g],
  ];
  let best = { code: null, ratio: 0.2 };
  for (const [code, re] of scripts) {
    const ratio = count(re) / total;
    if (ratio > best.ratio) best = { code, ratio };
  }

  // Languages that share a script need a little extra evidence.
  const deva = count(/[\u0900-\u097F]/g) / total;
  if (deva >= 0.2) return MARATHI_WORDS.test(src) ? 'mr' : 'hi';
  const arabic = count(/[\u0600-\u06FF]/g) / total;
  if (arabic >= 0.2) return URDU_CHARS.test(src) ? 'ur' : 'ar';

  if (best.code) return best.code;
  return detectLatin(src);
}

/* ------------------------------------------------------------------ */
/* Browser-only model execution                                       */
/* ------------------------------------------------------------------ */

let envReady = false;
const pipeCache = new Map();

async function loadEngine() {
  const tf = await import('@huggingface/transformers');
  if (!envReady) {
    tf.env.allowLocalModels = false;
    tf.env.useBrowserCache = true;
    // Same-origin wasm copied by scripts/copy-ort-hf.mjs (COEP-safe).
    // Build an ABSOLUTE url at runtime: a literal "/ort-hf/" gets folded into
    // ort's dynamic import by the bundler, which then asks Vite for
    // "/ort-hf/x.mjs?import" and fails in dev. An absolute URL is left alone.
    tf.env.backends.onnx.wasm.wasmPaths = new URL('/ort-hf/', window.location.href).href;
    envReady = true;
  }
  return tf;
}

function progressReporter(onProgress) {
  const seen = new Map();
  let fileName = '';
  return (p) => {
    if (!p) return;
    if (p.status === 'progress' && p.total) {
      seen.set(p.file || fileName, { loaded: p.loaded || 0, total: p.total });
      const loaded = [...seen.values()].reduce((n, f) => n + f.loaded, 0);
      const total = [...seen.values()].reduce((n, f) => n + f.total, 0);
      onProgress({ percent: total ? Math.min(100, (loaded / total) * 100) : 0, file: p.file || '' });
    } else if (p.status === 'done') {
      const key = p.file || fileName;
      if (seen.has(key)) {
        const f = seen.get(key);
        f.loaded = f.total;
      }
    }
  };
}

async function getPipeline(model, onProgress) {
  if (!pipeCache.has(model)) {
    const promise = (async () => {
      const tf = await loadEngine();
      onProgress && onProgress({ phase: 'loading', percent: 0, file: model });
      const pipe = await tf.pipeline('translation', model, {
        dtype: 'q8',
        progress_callback: progressReporter(onProgress && ((p) => onProgress({ phase: 'loading', ...p }))),
      });
      return pipe;
    })().catch((err) => {
      pipeCache.delete(model);
      throw err;
    });
    pipeCache.set(model, promise);
  }
  return pipeCache.get(model);
}

async function runStep(stepPlan, paragraphs, onProgress, stepIndex, stepCount) {
  const pipe = await getPipeline(stepPlan.model, onProgress);
  const next = [];
  let done = 0;
  const total = paragraphs.reduce((n, p) => n + splitChunks(p).length, 0) || 1;
  for (const para of paragraphs) {
    const pieces = splitChunks(para);
    const outs = [];
    for (const piece of pieces) {
      const input = stepPlan.token ? `${stepPlan.token} ${piece}` : piece;
      const result = await pipe(input, { max_new_tokens: 512 });
      outs.push((result && result[0] && result[0].translation_text) || '');
      done++;
      onProgress &&
        onProgress({
          phase: 'translating',
          step: stepIndex + 1,
          steps: stepCount,
          done,
          total,
        });
    }
    const joined = outs.filter(Boolean).join(' ');
    if (joined) next.push(joined);
  }
  return next;
}

/**
 * Translate text locally. Returns the translated string.
 *
 * @param {string} text
 * @param {string} from language code
 * @param {string} to language code
 * @param {function} [onProgress] ({phase, percent, file, step, steps, done, total})
 */
export async function translateText(text, from, to, onProgress = () => {}) {
  const clean = String(text || '').trim();
  if (!clean) throw new Error('Type or paste some text first.');
  const plan = planTranslation(from, to);
  if (!plan || !plan.length) throw new Error('Pick two different supported languages.');

  let paragraphs = splitParagraphs(clean);
  for (let i = 0; i < plan.length; i++) {
    onProgress({
      phase: 'loading',
      step: i + 1,
      steps: plan.length,
      percent: 0,
      file: plan[i].model,
    });
    paragraphs = await runStep(plan[i], paragraphs, onProgress, i, plan.length);
    if (!paragraphs.length) break;
  }
  return paragraphs.join('\n\n');
}

/** Downloaded translation models in the Transformers.js cache. */
export async function translatorCache() {
  if (typeof caches === 'undefined') return { entries: 0, bytes: 0, models: [] };
  const cache = await caches.open('transformers-cache');
  const keys = await cache.keys();
  const models = new Set();
  let bytes = 0;
  for (const req of keys) {
    const m = req.url.match(/huggingface\.co\/([^/]+\/[^/]+)\//);
    if (m) models.add(m[1]);
    const res = await cache.match(req);
    const len = res && res.headers.get('content-length');
    if (len) bytes += Number(len) || 0;
  }
  return { entries: keys.length, bytes, models: [...models].sort() };
}

/** Delete only OPUS-MT cache entries (never other cached app data). */
export async function clearTranslatorCache() {
  if (typeof caches === 'undefined') return 0;
  const cache = await caches.open('transformers-cache');
  let n = 0;
  for (const req of await cache.keys()) {
    if (/opus-mt|huggingface\.co\/(Xenova|Helsinki-NLP)/.test(req.url)) {
      if (await cache.delete(req)) n++;
    }
  }
  return n;
}
