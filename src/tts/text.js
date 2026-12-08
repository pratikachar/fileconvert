/**
 * Speech tab - text processing + PCM/WAV helpers.
 * Pure functions only (no DOM, no network) so they are Node-testable.
 */

const LETTER_RE = /\p{L}/gu;

const SCRIPT_TESTS = [
  { code: 'bn', re: /[\u0980-\u09FF]/g },
  { code: 'hi', re: /[\u0900-\u097F]/g },
  { code: 'ru', re: /[\u0400-\u04FF]/g },
  { code: 'ar', re: /[\u0600-\u06FF]/g },
  { code: 'zh', re: /[\u4E00-\u9FFF]/g },
];

// Latin-script language hints. Scores are deliberately conservative: with no
// clear signal the text stays English instead of jumping to a random voice.
const LATIN_HINTS = [
  {
    code: 'es',
    chars: /[ñ¿¡]/gi,
    words: /\b(el|la|los|las|una|un|que|es|para|con|por|del|se|su|más|pero|como|está|hola|gracias|texto|audio)\b/gi,
  },
  {
    code: 'fr',
    chars: /[àâçèêëîïôûùüÿœ]/gi,
    words: /\b(le|la|les|des|une|un|est|et|pour|avec|dans|que|qui|sur|pas|plus|au|aux|bonjour|merci|texte)\b/gi,
  },
  {
    code: 'de',
    chars: /[äöüß]/gi,
    words: /\b(der|die|das|und|ist|ein|eine|mit|für|auf|nicht|sich|dem|den|hallo|danke|text|audiodatei)\b/gi,
  },
  {
    code: 'pt',
    chars: /[ãõçáâêô]/gi,
    words: /\b(que|não|uma|para|com|por|dos|das|mais|olá|obrigado|texto|áudio|você)\b/gi,
  },
  {
    code: 'pl',
    chars: /[ąćęłńóśźż]/gi,
    words: /\b(i|jest|nie|się|na|do|z|że|jak|tekst|cześć)\b/gi,
  },
  {
    code: 'sv',
    chars: /[åäö]/gi,
    words: /\b(och|att|det|är|en|ett|med|för|på|inte|jag|hej|text)\b/gi,
  },
  {
    code: 'nl',
    chars: /[éëï]/gi,
    words: /\b(de|het|een|en|van|is|niet|met|voor|op|dat|ik|hallo|tekst)\b/gi,
  },
];

// Common English function words. Latin scripts share a lot of short words
// ("is" is also Dutch, "en" is Dutch/Swedish), so English evidence is
// subtracted before trusting another Latin language.
const ENGLISH_HINTS =
  /\b(the|a|an|this|that|these|those|is|are|am|was|were|be|been|being|and|or|but|of|to|in|on|at|for|with|from|by|as|it|its|i|you|he|she|we|they|my|your|his|her|our|their|not|no|yes|have|has|had|do|does|did|can|will|would|should|could|there|here|what|when|where|who|how|why|while|about|after|before|over|under|just|very|so|if|then|than|because|typed|selected|sentence|voice|text|audio)\b/gi;

/**
 * Guess the language of a text sample.
 * Script tests win (Bengali/Devanagari/Cyrillic...), then Latin stop-words.
 * Returns a language code from catalog.js, or 'en' when unsure.
 */
export function detectLanguage(text) {
  const src = String(text || '');
  const letters = (src.match(LETTER_RE) || []).length;
  if (!letters) return 'en';

  let best = { code: 'en', ratio: 0 };
  for (const { code, re } of SCRIPT_TESTS) {
    const hits = (src.match(re) || []).length;
    if (hits / letters > best.ratio) best = { code, ratio: hits / letters };
  }
  // A few stray characters should not flip the voice.
  if (best.ratio >= 0.2) return best.code;

  const lower = src.toLowerCase();
  const english = (lower.match(ENGLISH_HINTS) || []).length;
  let latinBest = { code: 'en', score: 0 };
  for (const hint of LATIN_HINTS) {
    const chars = (lower.match(hint.chars) || []).length;
    const words = (lower.match(hint.words) || []).length;
    const score = chars * 1.5 + words - english;
    if (score > latinBest.score) latinBest = { code: hint.code, score };
  }
  // Require real evidence beyond English: two stop-words or a couple of
  // accented letters.
  return latinBest.score >= 2 ? latinBest.code : 'en';
}

/**
 * Split text into sentences, keeping punctuation. Handles Bengali danda (।),
 * double danda (॥) and the usual Latin terminators.
 */
export function splitSentences(text) {
  const norm = String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
  if (!norm) return [];
  const out = [];
  let buf = '';
  const terminators = '.!?।॥…;';
  for (let i = 0; i < norm.length; i++) {
    const ch = norm[i];
    buf += ch;
    if (terminators.includes(ch)) {
      // Pull in closing quotes/brackets so they stay with the sentence.
      while (i + 1 < norm.length && '"\')]”’»'.includes(norm[i + 1])) {
        buf += norm[++i];
      }
      if (i + 1 >= norm.length || /\s/.test(norm[i + 1])) {
        const t = buf.trim();
        if (t) out.push(t);
        buf = '';
      }
    } else if (ch === '\n') {
      const t = buf.trim();
      if (t) out.push(t);
      buf = '';
    }
  }
  const t = buf.trim();
  if (t) out.push(t);
  return out;
}

/** Break one long sentence into word-aligned pieces no longer than maxLen. */
function splitLong(sentence, maxLen) {
  const out = [];
  let cur = '';
  for (const word of String(sentence).split(/\s+/).filter(Boolean)) {
    if (!cur) cur = word;
    else if (cur.length + 1 + word.length <= maxLen) cur += ' ' + word;
    else {
      out.push(cur);
      cur = word;
    }
    // A single monster token (e.g. a long URL) still has to fit.
    while (cur.length > maxLen) {
      out.push(cur.slice(0, maxLen));
      cur = cur.slice(maxLen);
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Split text into synthesis chunks (Piper gets one sentence per call).
 * `maxLen` keeps each ONNX run short, which matters on phones.
 */
export function chunkText(text, maxLen = 280) {
  const limit = Math.max(40, Number(maxLen) || 280);
  const chunks = [];
  let buf = '';
  const flush = () => {
    const t = buf.trim();
    if (t) chunks.push(t);
    buf = '';
  };
  for (const sentence of splitSentences(text)) {
    if (sentence.length > limit) {
      flush();
      for (const part of splitLong(sentence, limit)) chunks.push(part);
      continue;
    }
    if (!buf) buf = sentence;
    else if (buf.length + 1 + sentence.length <= limit) buf += ' ' + sentence;
    else {
      flush();
      buf = sentence;
    }
  }
  flush();
  return chunks;
}

/** Speech rate (1 = normal) -> Piper length_scale (higher = slower). */
export function rateToLengthScale(rate) {
  const r = Math.min(2, Math.max(0.5, Number(rate) || 1));
  return Math.round((1 / r) * 1000) / 1000;
}

export function semitonesToFactor(semitones) {
  return Math.pow(2, Number(semitones || 0) / 12);
}

/** Rough reading-time estimate shown next to the character counter. */
export function estimateSeconds(chars, rate = 1) {
  const c = Math.max(0, Number(chars) || 0);
  const r = Math.min(2, Math.max(0.5, Number(rate) || 1));
  return Math.max(c ? 1 : 0, c / (13.5 * r));
}

/** Peak-normalise PCM in place-ish (returns a new Float32Array when needed). */
export function normalizePcm(pcm, peak = 0.92) {
  let max = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = Math.abs(pcm[i]);
    if (v > max) max = v;
  }
  if (!max || max <= peak) return pcm;
  const gain = peak / max;
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] * gain;
  return out;
}

/** Float32 mono samples -> 16-bit PCM WAV ArrayBuffer. */
export function encodeWav(pcm, sampleRate) {
  const sr = Math.max(8000, Math.round(Number(sampleRate) || 22050));
  const len = pcm.length;
  const buffer = new ArrayBuffer(44 + len * 2);
  const view = new DataView(buffer);
  const write = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  write(0, 'RIFF');
  view.setUint32(4, 36 + len * 2, true);
  write(8, 'WAVE');
  write(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sr, true);
  view.setUint32(28, sr * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, 'data');
  view.setUint32(40, len * 2, true);
  let p = 44;
  for (let i = 0; i < len; i++) {
    const s = Math.max(-1, Math.min(1, pcm[i]));
    view.setInt16(p, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    p += 2;
  }
  return buffer;
}

/** Duration of a mono 16-bit PCM WAV (ArrayBuffer or Uint8Array). */
export function wavSeconds(bytes) {
  const view =
    bytes instanceof Uint8Array
      ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : new DataView(bytes);
  const len = view.byteLength;
  if (len < 12) return 0;
  const tag = (offset) => {
    let s = '';
    for (let i = 0; i < 4; i++) s += String.fromCharCode(view.getUint8(offset + i));
    return s;
  };
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return 0;

  // Walk the chunk list: FFmpeg writes LIST/fact chunks before `data`, so the
  // data chunk is not always at byte 36.
  let sampleRate = 0;
  let dataBytes = 0;
  let offset = 12;
  while (offset + 8 <= len) {
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === 'fmt ' && body + 16 <= len) {
      sampleRate = view.getUint32(body + 4, true) || sampleRate;
    } else if (id === 'data') {
      dataBytes = Math.min(size, len - body);
      break;
    }
    if (size > len) break;
    offset = body + size + (size % 2);
  }
  if (!dataBytes) return 0;
  return dataBytes / 2 / (sampleRate || 22050);
}

/** Safe, readable file name based on the first few words. */
export function filenameFor(text, ext = 'wav') {
  const words = String(text || '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .split(/\s+/)
    .slice(0, 6)
    .join(' ')
    .replace(/[\\/:*?"<>|]+/g, '')
    .replace(/[.!?।॥…]+$/g, '')
    .trim();
  const base = words.slice(0, 48) || 'speech';
  return `${base}.${String(ext || 'wav').replace(/^\./, '')}`;
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Best-effort voice list for the picker: native name, then English label. */
export function languageLabel(lang) {
  if (!lang) return '';
  return lang.code === 'en' ? lang.label : `${lang.native} (${lang.label})`;
}
