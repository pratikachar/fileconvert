/**
 * Node checks for the Speech tab pure logic (catalog.js + text.js + style.js).
 * Run: node scripts/test-tts.mjs
 */

import {
  HF_BASE, LANGUAGES, MAX_CHARS, PAUSE_OPTIONS, SPEED_OPTIONS, VOICES,
  defaultVoice, formatMB, getLanguage, getVoice, languageOf, modelFileName,
  configFileName, speakerLabel, voicePath, voiceUrls, voicesFor,
} from '../src/tts/catalog.js';
import {
  chunkText, detectLanguage, encodeWav, escapeHtml, estimateSeconds,
  filenameFor, languageLabel, normalizePcm, rateToLengthScale, semitonesToFactor,
  splitSentences, wavSeconds,
} from '../src/tts/text.js';
import {
  STYLE_PRESETS, analyzePcm, describeStyle, estimatePitch, estimateSyllableRate,
  getPreset, matchStyle, styleChain,
} from '../src/tts/style.js';

let pass = 0;
const fails = [];
function check(name, cond, extra = '') {
  if (cond) pass++;
  else fails.push(`${name}${extra ? ' :: ' + extra : ''}`);
}

// --- catalogue integrity ---------------------------------------------------
check('voice ids unique', new Set(VOICES.map((v) => v.id)).size === VOICES.length);
check('every voice has a licence', VOICES.every((v) => v.license && v.licenseUrl.startsWith('https://')));
check('every voice has a sane size', VOICES.every((v) => v.sizeMB > 10 && v.sizeMB < 200));
check('every voice has speakers', VOICES.every((v) => Number.isInteger(v.speakers) && v.speakers >= 1));
check('HF base is https', HF_BASE.startsWith('https://huggingface.co/'));
check('MAX_CHARS reasonable', MAX_CHARS >= 1000 && MAX_CHARS <= 20000);
check('speed presets include 1x', SPEED_OPTIONS.includes(1) && SPEED_OPTIONS.includes(1.75));
check('pause presets include 120', PAUSE_OPTIONS.includes(120));

for (const v of VOICES) {
  const path = voicePath(v.id);
  const urls = voiceUrls(v.id);
  check(`voicePath ${v.id}`, path.split('/').length === 5 && path.endsWith(v.id), path);
  check(`voiceUrls ${v.id}`, !!urls && urls.model.endsWith('.onnx') && urls.config.endsWith('.onnx.json'));
}

check('unknown voice path empty', voicePath('nope') === '');
check('unknown voice urls null', voiceUrls('nope') === null);
check('modelFileName', modelFileName('bn_BD-google-medium') === 'bn_BD-google-medium.onnx');
check('configFileName', configFileName('bn_BD-google-medium') === 'bn_BD-google-medium.json');
check('languageOf', languageOf('en_GB-cori-medium') === 'en' && languageOf('') === '');
check('getVoice', getVoice('bn_BD-google-medium').speakers === 16);
check('getVoice missing', getVoice('xx') === null);
check('getLanguage bn', getLanguage('bn').native === 'বাংলা');

// Every advertised language resolves to a real voice and sample text.
for (const lang of LANGUAGES) {
  const list = voicesFor(lang.code);
  check(`lang ${lang.code} has voices`, list.length > 0);
  check(`lang ${lang.code} default is in list`, list.some((v) => v.id === lang.defaultVoice), lang.defaultVoice);
  check(`lang ${lang.code} has sample`, typeof lang.sample === 'string' && lang.sample.length > 10);
  check(`lang ${lang.code} native label`, typeof lang.native === 'string' && lang.native.length > 0);
  check(`lang ${lang.code} defaultVoice()`, defaultVoice(lang.code) === lang.defaultVoice);
}
check('required languages present', ['en', 'bn', 'hi', 'es'].every((c) => voicesFor(c).length));
check('formatMB', formatMB(73.2) === '73.2 MB' && formatMB(60.6) === '60.6 MB' && formatMB(75) === '75 MB');
check('speakerLabel', speakerLabel({ speakers: 16 }, 2) === 'Voice 3 / 16');
check('languageLabel native', languageLabel(getLanguage('hi')).includes('हिन्दी'));
check('languageLabel english plain', languageLabel(getLanguage('en')) === 'English');

// --- language detection ----------------------------------------------------
check('detect english', detectLanguage('Hello, this is a simple test of the speech engine.') === 'en');
check('detect bengali', detectLanguage('নমস্কার! আমি বাংলায় কথা বলি।') === 'bn');
check('detect hindi', detectLanguage('नमस्ते! मैं हिंदी में बोलता हूँ।') === 'hi');
check('detect spanish', detectLanguage('Hola, ¿cómo estás? Necesito el texto para el audio.') === 'es');
check('detect french', detectLanguage("Bonjour, c'est un texte pour l'audio avec des mots français.") === 'fr');
check('detect german', detectLanguage('Hallo, das ist ein Text für die Audiodatei und mehr.') === 'de');
check('detect russian', detectLanguage('Привет! Это простой текст для проверки.') === 'ru');
check('detect empty stays english', detectLanguage('') === 'en' && detectLanguage('12345 !!!') === 'en');
check('detect short latin stays english', detectLanguage('ok') === 'en');
check('detect english with shared words', detectLanguage('This is an English sentence typed while the Spanish voice is selected.') === 'en');
check('detect dutch', detectLanguage('Hallo! Ik ben FileForgeX. Typ een tekst en download de audio. Alles draait op je apparaat.') === 'nl');
check('detect swedish', detectLanguage('Hej! Jag är FileForgeX. Skriv en text och ladda ner ljudet.') === 'sv');
check('detect polish', detectLanguage('Cześć! Jestem FileForgeX. Wpisz tekst i pobierz audio.') === 'pl');
check('detect portuguese', detectLanguage('Olá! Eu sou o FileForgeX. Escreva o texto e baixe o áudio.') === 'pt');

// --- sentence + chunk splitting -------------------------------------------
{
  const s = splitSentences('One. Two! Three? Four');
  check('split four sentences', s.length === 4 && s[3] === 'Four', JSON.stringify(s));
}
{
  const s = splitSentences('আমি বাংলায় লিখি। তুমি কী করো? ভালো।');
  check('split bengali danda', s.length === 3 && s[0].endsWith('।'), JSON.stringify(s));
}
{
  const s = splitSentences('He said, "Stop." Then left.');
  check('split keeps closing quote', s[0] === 'He said, "Stop."', JSON.stringify(s));
}
{
  const s = splitSentences('Line one\nLine two\r\nLine three');
  check('split on newlines', s.length === 3, JSON.stringify(s));
}
check('split empty', splitSentences('   ').length === 0);

{
  const long = 'word '.repeat(200).trim();
  const chunks = chunkText(long, 100);
  check('chunks not empty', chunks.length > 1);
  check('chunks respect limit', chunks.every((c) => c.length <= 100), String(Math.max(...chunks.map((c) => c.length))));
  check('chunks preserve words', chunks.join(' ') === long);
}
{
  const monster = 'a'.repeat(500);
  const chunks = chunkText(monster, 120);
  check('monster token split', chunks.every((c) => c.length <= 120) && chunks.join('') === monster);
}
{
  const text = 'Short one. Short two. ' + 'Long sentence '.repeat(30) + 'end.';
  const chunks = chunkText(text, 120);
  check('mixed chunks under limit', chunks.every((c) => c.length <= 120));
  check('mixed text fully covered', chunks.join(' ').replace(/\s+/g, ' ').trim() === text.replace(/\s+/g, ' ').trim());
}
check('chunk empty text', chunkText('', 100).length === 0);
check('chunk min limit floor', chunkText('a b c', 10).every((c) => c.length <= 40));

// --- rate / maths ----------------------------------------------------------
check('rate normal -> 1', rateToLengthScale(1) === 1);
check('rate 2 -> 0.5', rateToLengthScale(2) === 0.5);
check('rate 0.5 -> 2', rateToLengthScale(0.5) === 2);
check('rate clamps low', rateToLengthScale(0.1) === 2);
check('rate clamps high', rateToLengthScale(9) === 0.5);
check('rate garbage -> 1', rateToLengthScale('x') === 1);
check('semitone octave', Math.abs(semitonesToFactor(12) - 2) < 1e-9);
check('semitone zero', semitonesToFactor(0) === 1);
check('estimate seconds grows', estimateSeconds(1000, 1) > estimateSeconds(500, 1));
check('estimate seconds speed', estimateSeconds(1000, 2) < estimateSeconds(1000, 1));
check('estimate zero', estimateSeconds(0) === 0);
check('escapeHtml', escapeHtml('<b>"x"&</b>') === '&lt;b&gt;&quot;x&quot;&amp;&lt;/b&gt;');

// --- PCM / WAV -------------------------------------------------------------
{
  const pcm = new Float32Array([0, 0.5, -0.5, 1, -1]);
  const buf = encodeWav(pcm, 22050);
  const view = new DataView(buf);
  const tag = (o, n) => String.fromCharCode(...new Uint8Array(buf, o, n));
  check('wav riff/wave', tag(0, 4) === 'RIFF' && tag(8, 4) === 'WAVE');
  check('wav fmt pcm mono 16-bit', view.getUint16(20, true) === 1 && view.getUint16(22, true) === 1 && view.getUint16(34, true) === 16);
  check('wav sample rate', view.getUint32(24, true) === 22050);
  check('wav byte rate', view.getUint32(28, true) === 22050 * 2);
  check('wav sizes', buf.byteLength === 44 + pcm.length * 2 && view.getUint32(40, true) === pcm.length * 2);
  check('wav clamp', view.getInt16(44 + 6, true) === 32767 && view.getInt16(44 + 8, true) === -32768);
  check('wavSeconds', Math.abs(wavSeconds(buf) - pcm.length / 22050) < 1e-9);
  check('wavSeconds from bytes', Math.abs(wavSeconds(new Uint8Array(buf)) - pcm.length / 22050) < 1e-9);
  check('wavSeconds junk', wavSeconds(new ArrayBuffer(10)) === 0);
}
{
  // FFmpeg inserts LIST/fact chunks before `data`; the duration reader has to
  // walk the chunk list instead of assuming a 44-byte header.
  const pcmBytes = 22050 * 2; // 1 second of 16-bit mono
  const listBody = 12;
  const total = 12 + (8 + listBody) + (8 + 16) + (8 + pcmBytes);
  const buf = new ArrayBuffer(total);
  const view = new DataView(buf);
  const write = (o, s) => {
    for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i));
  };
  write(0, 'RIFF');
  view.setUint32(4, total - 8, true);
  write(8, 'WAVE');
  write(12, 'LIST');
  view.setUint32(16, listBody, true);
  write(20, 'INFOISFT');
  view.setUint32(28, 0, true);
  write(32, 'fmt ');
  view.setUint32(36, 16, true);
  view.setUint16(40, 1, true);
  view.setUint16(42, 1, true);
  view.setUint32(44, 22050, true);
  view.setUint32(48, 44100, true);
  view.setUint16(52, 2, true);
  view.setUint16(54, 16, true);
  write(56, 'data');
  view.setUint32(60, pcmBytes, true);
  check('wavSeconds walks chunks', Math.abs(wavSeconds(buf) - 1) < 1e-9, String(wavSeconds(buf)));
}
{
  const quiet = new Float32Array([0.1, -0.1, 0.05]);
  check('normalize leaves quiet audio', normalizePcm(quiet) === quiet);
  const loud = new Float32Array([0.5, -2, 1]);
  const out = normalizePcm(loud);
  const peak = Math.max(...out.map(Math.abs));
  check('normalize caps peak', Math.abs(peak - 0.92) < 1e-6, String(peak));
  check('normalize keeps shape', out[0] > 0 && out[1] < 0 && out[2] > 0);
  check('normalize silence', normalizePcm(new Float32Array(4)).length === 4);
}
check('filename basic', filenameFor('Hello world this is a test of names!', 'wav') === 'Hello world this is a test.wav');
check('filename strips illegal', !/[\\/:*?"<>|]/.test(filenameFor('a/b:c*d?e"f<g>h|i', 'mp3')));
check('filename empty', filenameFor('!!!', 'wav') === 'speech.wav');
check('filename ext cleaned', filenameFor('hi', '.mp3') === 'hi.mp3');
check('filename caps length', filenameFor('x'.repeat(200), 'wav').length <= 53);

// --- style analysis --------------------------------------------------------
check('presets unique', new Set(STYLE_PRESETS.map((p) => p.id)).size === STYLE_PRESETS.length);
check('presets have labels', STYLE_PRESETS.every((p) => p.label && Number(p.rate) > 0.5 && Number(p.rate) <= 2));
check('preset fallback', getPreset('nope').id === 'natural');
check('preset lookup', getPreset('deep').pitch === -3);

function sine(hz, seconds, sr = 22050, amp = 0.5) {
  const out = new Float32Array(Math.round(seconds * sr));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / sr);
  return out;
}

{
  const p150 = estimatePitch(sine(150, 1), 22050);
  check('pitch 150 Hz', Math.abs(p150 - 150) <= 5, String(p150));
  const p220 = estimatePitch(sine(220, 1), 22050);
  check('pitch 220 Hz', Math.abs(p220 - 220) <= 6, String(p220));
  check('pitch silence', estimatePitch(new Float32Array(44100), 22050) === 0);
  check('pitch tiny buffer', estimatePitch(new Float32Array(10), 22050) === 0);
}
{
  const sr = 16000;
  const pcm = new Float32Array(sr);
  for (let b = 0; b < 5; b++) {
    const start = Math.round((b * 0.18 + 0.02) * sr);
    const len = Math.round(0.08 * sr);
    for (let i = 0; i < len; i++) pcm[start + i] = 0.6 * Math.sin((2 * Math.PI * 140 * i) / sr);
  }
  const rate = estimateSyllableRate(pcm, sr);
  check('syllable rate positive', rate > 0, String(rate));
  check('syllable rate sane', rate < 20, String(rate));
  check('syllable rate silence', estimateSyllableRate(new Float32Array(sr), sr) === 0);
  const a = analyzePcm(pcm, sr);
  check('analyze shape', a.seconds === 1 && a.pitchHz > 0 && a.syllableRate > 0);
}
{
  const match = matchStyle({ pitchHz: 200, syllableRate: 4 }, { pitchHz: 100, syllableRate: 4 });
  check('match octave up', match.pitch === 5, String(match.pitch));
  check('match rate neutral', match.rate === 1);
  const clamped = matchStyle({ pitchHz: 1000, syllableRate: 100 }, { pitchHz: 50, syllableRate: 1 });
  check('match clamps pitch', clamped.pitch === 5 && clamped.rate === 1.35, JSON.stringify(clamped));
  const none = matchStyle({}, {});
  check('match defaults', none.pitch === 0 && none.rate === 1);
  const faster = matchStyle({ pitchHz: 120, syllableRate: 5 }, { pitchHz: 120, syllableRate: 4 });
  check('match pace faster', faster.rate === 1.25, String(faster.rate));
}
{
  check('style chain empty', styleChain({}) === '');
  check('style chain natural', styleChain({ pitch: 0, bass: 0, treble: 0 }) === '');
  const up = styleChain({ pitch: 2 }, 22050);
  check('style chain pitch has asetrate', up.includes('asetrate=22050*') && up.includes('aresample=22050') && up.includes('atempo='));
  const eq = styleChain({ bass: 2, treble: -1.5 }, 22050);
  check('style chain eq', eq.includes('equalizer=f=250') && eq.includes('equalizer=f=3500') && !eq.includes('asetrate'));
  const clampedChain = styleChain({ pitch: 40 }, 22050);
  check('style chain clamps pitch', clampedChain.includes('asetrate=22050*1.68179'), clampedChain);
  check('describe natural', describeStyle({}) === 'Natural');
  check('describe mix', describeStyle({ pitch: 2, bass: 1 }).includes('+2 st') && describeStyle({ pitch: 2, bass: 1 }).includes('+1 dB bass'));
  check('describe negative', describeStyle({ pitch: -1, treble: -2 }).includes('-1 st'));
}

// --- summary ---------------------------------------------------------------
if (fails.length) {
  console.error(`\n${fails.length} FAILED:`);
  for (const f of fails) console.error('  ✗ ' + f);
}
console.log(`\nTTS tests: ${pass} passed, ${fails.length} failed`);
process.exit(fails.length ? 1 : 0);
