/**
 * Translator routing / chunking tests (src/texttools/translator.js).
 * Run: node scripts/test-translator.mjs
 */
import {
  TRANSLATOR_LANGS,
  DIRECT_MODELS,
  EN_MUL_MODEL,
  MUL_EN_MODEL,
  planTranslation,
  planModelCount,
  describePlan,
  splitChunks,
  splitParagraphs,
  splitSentencePieces,
  langName,
  detectSourceLanguage,
} from '../src/texttools/translator.js';
import { TEXT_TOOLS } from '../src/texttools/textTab.js';

let pass = 0;
const fails = [];
function check(name, cond, extra = '') {
  if (cond) pass++;
  else fails.push(`${name}${extra ? ' :: ' + extra : ''}`);
}

const single = (p) => (p && p.length === 1 ? p[0] : null);

{
  check('langs: unique codes', new Set(TRANSLATOR_LANGS.map((l) => l.code)).size === TRANSLATOR_LANGS.length);
  check('langs: English is present', TRANSLATOR_LANGS.some((l) => l.code === 'en'));
  check('langs: name lookup', langName('hi') === 'Hindi');
}

{
  const hi = single(planTranslation('en', 'hi'));
  check('route: en->hi uses the dedicated model', hi && hi.model === DIRECT_MODELS['en-hi'], JSON.stringify(hi));
  const hiBack = single(planTranslation('hi', 'en'));
  check('route: hi->en uses the dedicated model', hiBack && hiBack.model === DIRECT_MODELS['hi-en']);
  const es = single(planTranslation('en', 'es'));
  check('route: en->es dedicated', es && es.model === DIRECT_MODELS['en-es']);
  const ja = single(planTranslation('en', 'ja'));
  check('route: en->ja uses the jap checkpoint', ja && ja.model === DIRECT_MODELS['en-ja']);
}

{
  const bn = single(planTranslation('en', 'bn'));
  check('route: en->bn goes through the multilingual model', bn && bn.model === EN_MUL_MODEL, JSON.stringify(bn));
  check('route: en->bn prefixes the target token', bn && bn.token === '>>ben<<', bn && bn.token);
  for (const code of ['ta', 'te', 'mr', 'gu', 'ur']) {
    const s = single(planTranslation('en', code));
    check(`route: en->${code} has a target token`, s && s.model === EN_MUL_MODEL && /^>>[a-z]+<<$/.test(s.token || ''), JSON.stringify(s));
  }
}

{
  const back = single(planTranslation('bn', 'en'));
  check('route: bn->en uses mul-en', back && back.model === MUL_EN_MODEL);
  check('route: mul-en needs no token', back && back.token === null);
}

{
  const pivot = planTranslation('hi', 'es');
  check('route: hi->es pivots through English', pivot && pivot.length === 2, JSON.stringify(pivot));
  check('route: pivot stage 1 is hi->en', pivot && pivot[0].model === DIRECT_MODELS['hi-en']);
  check('route: pivot stage 2 is en->es', pivot && pivot[1].model === DIRECT_MODELS['en-es']);
  check('route: pivot description says so', /Pivots through English/.test(describePlan(pivot, 'hi', 'es')));
  check('route: pivot model count is 2', planModelCount(pivot) === 2);
}

{
  const bnToTa = planTranslation('bn', 'ta');
  check('route: bn->ta pivots (bn->en, then en->ta)', bnToTa && bnToTa.length === 2 && bnToTa[0].model === MUL_EN_MODEL && bnToTa[1].model === EN_MUL_MODEL);
}

{
  check('route: same language is an empty plan', Array.isArray(planTranslation('hi', 'hi')) && planTranslation('hi', 'hi').length === 0);
  check('route: unknown language returns null', planTranslation('xx', 'en') === null);
  check('route: unknown target returns null', planTranslation('en', 'xx') === null);
  check('route: describePlan handles null', /not available/.test(describePlan(null, 'xx', 'en')));
}

{
  // Every catalog language can reach and leave English.
  for (const l of TRANSLATOR_LANGS) {
    check(`route: en->${l.code} exists`, !!planTranslation('en', l.code));
    check(`route: ${l.code}->en exists`, !!planTranslation(l.code, 'en'));
  }
  // And every non-English pair resolves through a pivot.
  for (const a of TRANSLATOR_LANGS.filter((l) => l.code !== 'en')) {
    for (const b of TRANSLATOR_LANGS.filter((l) => l.code !== 'en' && l.code !== a.code)) {
      check(`route: ${a.code}->${b.code} resolves`, !!planTranslation(a.code, b.code));
    }
  }
}

{
  const p = 'This is a sentence. And another one! Is this a question? ' + 'word '.repeat(140).trim();
  const chunks = splitChunks(p, 200);
  check('chunk: splits long text', chunks.length > 1);
  check('chunk: never exceeds the limit', chunks.every((c) => c.length <= 200), chunks.map((c) => c.length).join(','));
  check('chunk: preserves all words', chunks.join(' ').split(/\s+/).length === p.split(/\s+/).length);
  check('chunk: empty input', splitChunks('', 100).length === 0);
  const one = splitChunks('Short text.', 100);
  check('chunk: short text is untouched', one.length === 1 && one[0] === 'Short text.');
  const hard = splitChunks('abcdefghijklmnopqrstuvwxyz', 10);
  check('chunk: hard-splits a monster word', hard.join('') === 'abcdefghijklmnopqrstuvwxyz' && hard.every((c) => c.length <= 10));
  const deva = splitChunks('यह एक वाक्य है। दूसरा वाक्य है। तीसरा वाक्य है।', 24);
  check('chunk: respects Devanagari danda', deva.length > 1 && deva.every((c) => c.length <= 24), JSON.stringify(deva));
}

{
  const paras = splitParagraphs('One\r\n\r\nTwo\n\n\n\nThree');
  check('paragraphs: split on blank lines', JSON.stringify(paras) === JSON.stringify(['One', 'Two', 'Three']), JSON.stringify(paras));
  check('paragraphs: single line', splitParagraphs('only').length === 1);
  check('paragraphs: whitespace only', splitParagraphs(' \n\n ').length === 0);
}

{
  const two = splitSentencePieces('Hi, buddy, how are you? I want to translate this text.');
  check('sentences: multilingual pieces split per sentence', two.length === 2, JSON.stringify(two));
  check('sentences: keeps the question mark', two[0] === 'Hi, buddy, how are you?');
  check('sentences: single sentence untouched', splitSentencePieces('Only one sentence.').length === 1);
  const deva = splitSentencePieces('पहला वाक्य। दूसरा वाक्य।');
  check('sentences: Devanagari danda', deva.length === 2, JSON.stringify(deva));
  const long = splitSentencePieces('word '.repeat(120));
  check('sentences: long sentence still chunked', long.length > 1 && long.every((c) => c.length <= 420));
}

{
  const cases = [
    ['', null],
    ['12345 !!!', null],
    ['Hello, how are you today?', 'en'],
    ['Hola, ¿cómo estás?', 'es'],
    ['Hola amigo', 'es'],
    ['Quiero traducir este texto al bengalí', 'es'],
    ['No entiendo nada', 'es'],
    ['Me gusta mucho este lugar', 'es'],
    ['Buenas tardes, señor García', 'es'],
    ['I love the warm sun', 'en'],
    ['No problem', 'en'],
    ['Bonjour, comment allez-vous ?', 'fr'],
    ['Guten Tag, wie geht es dir?', 'de'],
    ['Ciao, come stai?', 'it'],
    ['नमस्ते, आप कैसे हैं?', 'hi'],
    ['नमस्कार, तुम्ही कसे आहात?', 'mr'],
    ['مرحبا، كيف حالك؟', 'ar'],
    ['اردو زبان میں خوش آمدید', 'ur'],
    ['আপনি কেমন আছেন?', 'bn'],
    ['வணக்கம், எப்படி இருக்கிறீர்கள்?', 'ta'],
    ['నమస్కారం, మీరు ఎలా ఉన్నారు?', 'te'],
    ['નમસ્તે, તમે કેમ છો?', 'gu'],
    ['Привет, как дела?', 'ru'],
    ['你好，你今天怎么样？', 'zh'],
    ['こんにちは、お元気ですか？', 'ja'],
  ];
  const known = new Set(TRANSLATOR_LANGS.map((l) => l.code));
  for (const [text, expected] of cases) {
    const got = detectSourceLanguage(text);
    check(`detect: ${expected || 'none'} <- ${text.slice(0, 18)}`, got === expected, `got ${got}`);
  }
  check('detect: every result is routable', cases.every(([, code]) => code === null || known.has(code)));
  check('detect: accented English stays English', detectSourceLanguage('A café in the city.') === 'en');
}

{
  check('text tab: translate tool is registered', TEXT_TOOLS.some((t) => t.id === 'translate'));
  check('text tab: every tool has a label', TEXT_TOOLS.every((t) => t.label && t.id));
}

console.log(`Translator tests: ${pass} passed, ${fails.length} failed`);
if (fails.length) {
  for (const f of fails) console.error('  FAIL ' + f);
  process.exit(1);
}
