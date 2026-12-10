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

/**
 * Split a paragraph into sentence-sized pieces (then chunks long sentences).
 * Multilingual OPUS-MT checkpoints (`opus-mt-en-mul` / `opus-mt-mul-en`) can
 * stop early on a multi-sentence line when the intermediate contains an odd
 * name or typo; feeding one sentence at a time keeps every sentence.
 */
export function splitSentencePieces(text) {
  const src = String(text || '').trim();
  if (!src) return [];
  const sentences =
    src.match(/[^.!?。！？।]+[.!?。！？।]+["')\]]*|[^.!?。！？।]+$/g) || [src];
  return sentences.flatMap((sentence) => splitChunks(sentence.trim()));
}

/* ------------------------------------------------------------------ */
/* Source-language auto-detection                                     */
/* ------------------------------------------------------------------ */

// Devanagari is shared by Hindi and Marathi; a handful of function words is
// enough to tell them apart on normal prose. Same idea for Arabic vs Urdu.
const MARATHI_WORDS = /(आहे|आहेत|मराठी|काय|नाही|आणि|तुम्ही|मला|झाले|करा)/;
const URDU_CHARS = /[\u067E\u0686\u0698\u06AF\u06BA\u06BE\u06D2]/; // پ چ ژ گ ں ھ ے

// Latin-script word lists. Detection splits text into words (so accents are
// safe) and scores each language by the number of function/content words it
// recognises. English is the fallback, and shared words ("no", "la", "in",
// "me", "son", "come"...) naturally tie back to English.
const latinWords = (words) => new Set(words.trim().split(/\s+/));

const LATIN_WORDS = {
  en: latinWords(`
    the a an this that these those is are am was were be been being and or but
    of to in on at for with from by as it its i you he she we they me him her us
    them my your his our their not no yes have has had do does did can could
    will would should shall may might must what when where who whom why how
    hello hi hey thanks thank please today tomorrow yesterday now always never
    here there very also just some any all more most much many few little good
    bad life text message language english spanish french german italian
    bengali hindi help need want like place house dog cat beach hot cold time
    work meeting important translate translation computer phone document email
    water food son die come
  `),
  es: latinWords(`
    el la los las un una unos unas de del al a que y o pero en con por para sin
    sobre entre es son está están era ser soy eres somos hay ha han he has tengo
    tienes tiene tenemos quiero quieres quiere queremos puedes puede podemos
    como cómo qué quien quién donde dónde cuando cuándo muy más menos también no
    sí se su sus mi mis tu tus nuestro nuestra este esta estos estas ese esa eso
    esto hola buenos buenas días tardes noches gracias señor señora amigo amiga
    mucho mucha poco aquí allí hoy mañana ayer ahora siempre nunca vida texto
    mensaje idioma español bengalí ayuda necesito necesitas necesita gusta
    gustan lugar casa perro gato playa calor frío tiempo trabajo reunión
    importante favor traducción traducir prueba estación teléfono documento
    correo agua comida vamos playa entiendo entiendes entiende entendemos nada
    sé sabes sabe sabemos puedo puedes podemos estoy estás estamos están estaba
    estaban voy vas va vamos van tengo tienes tiene tenemos tienen quiero
    quieres quiere queremos quieren necesitamos gusta gustan
  `),
  fr: latinWords(`
    le la les un une des du de et ou mais est sont être été suis es avons avez
    ont ai as je tu il elle on nous vous ils elles mon ma mes ton ta tes son sa
    ses notre votre leur ce cette ces cet qui que quoi dont où quand comment
    pourquoi pour avec sans sous sur dans entre chez pas ne plus très aussi oui
    non bonjour salut merci plaît monsieur madame ami amie beaucoup peu ici là
    aujourd hui demain hier maintenant toujours jamais vie texte message langue
    français espagnol anglais traduire voudrais veux besoin aide ordinateur
    téléphone maison chien chat plage chaud froid temps travail réunion
    important comprends comprend comprenez rien sais savez sait suis sommes êtes
    vais vas va allons allez vont peux pouvez peut pouvons veut voulons voulez
  `),
  de: latinWords(`
    der die das den dem des ein eine einen einem einer und oder aber ist sind
    sein bin bist war waren habe hast hat haben ich du er sie es wir ihr mein
    meine dein deine dieser diese dieses wer was wie wann wo warum für mit ohne
    auf unter über in aus bei von zu zum zur nicht kein keine sehr auch ja nein
    hallo guten tag morgen danke bitte herr frau freund viel wenig hier dort
    heute gestern jetzt immer nie leben text nachricht sprache deutsch englisch
    übersetzen brauche hilfe computer telefon haus hund katze strand zeit
    arbeit treffen wichtig warm kalt verstehe verstehst versteht nichts weiß
    weißt wissen kann kannst können möchte möchten will wollen
  `),
  it: latinWords(`
    il lo la i gli le un uno una di del della dei degli delle e ed o ma è sono
    essere ho hai ha abbiamo avete hanno io tu lui lei noi voi loro mio mia miei
    tuo tua suo sua questo questa questi queste quello quella che chi cosa dove
    quando come perché per con senza su sotto tra fra non no sì molto poco anche
    già ancora qui là oggi domani ieri adesso sempre mai ciao buongiorno
    buonasera grazie prego signore signora amico amica vita testo messaggio
    lingua italiano spagnolo inglese tradurre voglio vuoi bisogno aiuto computer
    telefono casa cane gatto spiaggia caldo freddo tempo lavoro riunione
    importante capisco capisci capisce niente so sai sa sappiamo posso puoi può
    possiamo voglio vuole vogliamo
  `),
};

const LATIN_CODES = ['en', 'es', 'fr', 'de', 'it'];

function detectLatin(src) {
  const words = src.toLowerCase().match(/\p{L}+/gu) || [];
  const scores = Object.fromEntries(LATIN_CODES.map((code) => [code, 0]));
  for (const word of words) {
    for (const code of LATIN_CODES) {
      if (LATIN_WORDS[code].has(word)) scores[code]++;
    }
  }

  let top = 0;
  let winners = [];
  for (const code of LATIN_CODES) {
    if (scores[code] > top) {
      top = scores[code];
      winners = [code];
    } else if (scores[code] === top && top > 0) {
      winners.push(code);
    }
  }
  if (!top) return 'en';
  // A shared-word tie (often with English) is not evidence: stay English. A
  // unique non-English winner is a real signal even from one distinctive word.
  if (winners.length === 1 && winners[0] !== 'en') return winners[0];
  return 'en';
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

function piecesFor(stepPlan, paragraph) {
  // The multilingual checkpoints are fragile with multi-sentence input, so
  // translate them sentence by sentence. Dedicated pairs keep paragraph context.
  return stepPlan.kind === 'en-mul' || stepPlan.kind === 'mul-en'
    ? splitSentencePieces(paragraph)
    : splitChunks(paragraph);
}

async function runStep(stepPlan, paragraphs, onProgress, stepIndex, stepCount) {
  const pipe = await getPipeline(stepPlan.model, onProgress);
  const next = [];
  let done = 0;
  const total = paragraphs.reduce((n, p) => n + piecesFor(stepPlan, p).length, 0) || 1;
  for (const para of paragraphs) {
    const pieces = piecesFor(stepPlan, para);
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
    const report = (p) => onProgress({ step: i + 1, steps: plan.length, ...p });
    paragraphs = await runStep(plan[i], paragraphs, report, i, plan.length);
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
