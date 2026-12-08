/**
 * Speech tab - voice catalogue and HuggingFace model URLs.
 *
 * Pure data + tiny helpers (no DOM, no network) so scripts/test-tts.mjs can
 * validate every entry. Voices are downloaded on first use and cached in the
 * browser (OPFS) - only the phonemizer ships with the app, which keeps the
 * deployment and the hosting bandwidth small.
 *
 * All voice weights come from rhasspy/piper-voices (Piper, MIT runtime).
 * Licences are shown in the UI; NC voices are flagged so they can be swapped
 * if the app ever stops being free/non-commercial.
 */

export const HF_BASE = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/';

/** Hard cap for one synthesis run (long text is split into sentence chunks). */
export const MAX_CHARS = 5000;

/** Sentence gap choices in milliseconds. */
export const PAUSE_OPTIONS = [0, 120, 250, 500];

/** Speed presets offered by the UI. 1.75x is kept for parity with the A/V tab. */
export const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

export const VOICES = [
  // --- English -------------------------------------------------------------
  {
    id: 'en_US-libritts_r-medium',
    label: 'LibriTTS-R library',
    speakers: 904,
    sizeMB: 75,
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    note: '904 different English voices - the closest thing to a voice library.',
  },
  {
    id: 'en_US-ljspeech-medium',
    label: 'LJSpeech (warm female)',
    speakers: 1,
    sizeMB: 60.6,
    license: 'Public domain',
    licenseUrl: 'https://librivox.org/ljspeech/',
    note: 'Classic single-speaker English voice.',
  },
  {
    id: 'en_GB-cori-medium',
    label: 'Cori (British female)',
    speakers: 1,
    sizeMB: 60.3,
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    note: 'Clear British English.',
  },
  {
    id: 'en_GB-vctk-medium',
    label: 'VCTK library (British)',
    speakers: 109,
    sizeMB: 73.4,
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    note: '109 British English speakers.',
  },

  // --- Bengali -------------------------------------------------------------
  {
    id: 'bn_BD-google-medium',
    label: 'বাংলা (16 voices)',
    speakers: 16,
    sizeMB: 73.2,
    license: 'CC BY-SA 4.0 (dataset)',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    note: 'Bangla for Bangladesh and West Bengal, with 16 speaker identities.',
  },

  // --- Hindi ---------------------------------------------------------------
  {
    id: 'hi_IN-pratham-medium',
    label: 'Pratham (male)',
    speakers: 1,
    sizeMB: 60.6,
    license: 'CC BY-NC-SA 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    noncommercial: true,
    note: 'Non-commercial dataset licence.',
  },
  {
    id: 'hi_IN-priyamvada-medium',
    label: 'Priyamvada (female)',
    speakers: 1,
    sizeMB: 60.6,
    license: 'CC BY-NC-SA 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    noncommercial: true,
    note: 'Non-commercial dataset licence.',
  },
  {
    id: 'hi_IN-rohan-medium',
    label: 'Rohan (male)',
    speakers: 1,
    sizeMB: 60.3,
    license: 'IITM IndicTTS',
    licenseUrl: 'https://www.iitm.ac.in/donlab/indictts/downloads/license.pdf',
    note: 'Review the IndicTTS terms before commercial use.',
  },

  // --- Spanish -------------------------------------------------------------
  {
    id: 'es_ES-davefx-medium',
    label: 'DaveFX (Spain male)',
    speakers: 1,
    sizeMB: 60.3,
    license: 'CC0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    note: 'Public-domain Spanish voice.',
  },
  {
    id: 'es_MX-ald-medium',
    label: 'ALD (Mexico male)',
    speakers: 1,
    sizeMB: 60.3,
    license: 'Unlicense',
    licenseUrl: 'https://unlicense.org/',
    note: 'Latin-American Spanish.',
  },
  {
    id: 'es_ES-sharvard-medium',
    label: 'Sharvard (2 voices)',
    speakers: 2,
    sizeMB: 73.2,
    license: 'CC BY 3.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/3.0/',
    note: 'One male and one female Spanish speaker.',
  },

  // --- Other languages -----------------------------------------------------
  {
    id: 'fr_FR-siwis-medium',
    label: 'Siwis (female)',
    speakers: 1,
    sizeMB: 60.3,
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  },
  {
    id: 'de_DE-thorsten-medium',
    label: 'Thorsten (male)',
    speakers: 1,
    sizeMB: 60.3,
    license: 'CC0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
  },
  {
    id: 'pt_BR-faber-medium',
    label: 'Faber (Brazil male)',
    speakers: 1,
    sizeMB: 60.3,
    license: 'CC0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
  },
  {
    id: 'ru_RU-denis-medium',
    label: 'Denis (male)',
    speakers: 1,
    sizeMB: 60.3,
    license: 'CC0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
  },
  {
    id: 'pl_PL-gosia-medium',
    label: 'Gosia (female)',
    speakers: 1,
    sizeMB: 60.3,
    license: 'CC0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
  },
  {
    id: 'sv_SE-nst-medium',
    label: 'NST (male)',
    speakers: 1,
    sizeMB: 60.2,
    license: 'CC0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
  },
  {
    id: 'nl_NL-mls-medium',
    label: 'MLS library (52 voices)',
    speakers: 52,
    sizeMB: 73,
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  },
  {
    id: 'ne_NP-google-medium',
    label: 'नेपाली (18 voices)',
    speakers: 18,
    sizeMB: 73.2,
    license: 'CC BY-SA 4.0 (dataset)',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
  },
];

/**
 * Language registry, ordered for the picker. `sample` is inserted by the
 * Sample button; `defaultVoice` must exist in VOICES.
 */
export const LANGUAGES = [
  {
    code: 'en',
    label: 'English',
    native: 'English',
    defaultVoice: 'en_US-libritts_r-medium',
    sample:
      'Hello! This is FileForgeX. Type any text you like, pick a voice, and download the audio - everything runs on your device.',
  },
  {
    code: 'bn',
    label: 'Bengali',
    native: 'বাংলা',
    defaultVoice: 'bn_BD-google-medium',
    sample:
      'নমস্কার! আমি ফাইলফোর্জএক্স। আপনি যা লিখবেন, আমি সেটি বাংলায় পড়ে শোনাব। কোনো লেখা বা ভয়েস ইন্টারনেটে আপলোড হয় না।',
  },
  {
    code: 'hi',
    label: 'Hindi',
    native: 'हिन्दी',
    defaultVoice: 'hi_IN-pratham-medium',
    sample:
      'नमस्ते! मैं फाइलफोर्ज़एक्स हूँ। आप जो लिखेंगे, मैं उसे हिंदी में पढ़कर सुनाऊँगा। सब कुछ आपके डिवाइस पर चलता है।',
  },
  {
    code: 'es',
    label: 'Spanish',
    native: 'Español',
    defaultVoice: 'es_ES-davefx-medium',
    sample:
      '¡Hola! Soy FileForgeX. Escribe el texto que quieras y descarga el audio. Todo se ejecuta en tu dispositivo, sin subir nada.',
  },
  {
    code: 'fr',
    label: 'French',
    native: 'Français',
    defaultVoice: 'fr_FR-siwis-medium',
    sample:
      "Bonjour ! Je suis FileForgeX. Écrivez votre texte et téléchargez l'audio. Tout se passe sur votre appareil.",
  },
  {
    code: 'de',
    label: 'German',
    native: 'Deutsch',
    defaultVoice: 'de_DE-thorsten-medium',
    sample:
      'Hallo! Ich bin FileForgeX. Schreibe einen Text und lade die Audiodatei herunter. Alles läuft auf deinem Gerät.',
  },
  {
    code: 'pt',
    label: 'Portuguese',
    native: 'Português',
    defaultVoice: 'pt_BR-faber-medium',
    sample:
      'Olá! Eu sou o FileForgeX. Escreva o texto e baixe o áudio. Tudo acontece no seu dispositivo.',
  },
  {
    code: 'ru',
    label: 'Russian',
    native: 'Русский',
    defaultVoice: 'ru_RU-denis-medium',
    sample:
      'Привет! Я FileForgeX. Введите текст и скачайте аудио. Всё работает на вашем устройстве.',
  },
  {
    code: 'pl',
    label: 'Polish',
    native: 'Polski',
    defaultVoice: 'pl_PL-gosia-medium',
    sample:
      'Cześć! Jestem FileForgeX. Wpisz tekst i pobierz audio. Wszystko działa na Twoim urządzeniu.',
  },
  {
    code: 'sv',
    label: 'Swedish',
    native: 'Svenska',
    defaultVoice: 'sv_SE-nst-medium',
    sample:
      'Hej! Jag är FileForgeX. Skriv en text och ladda ner ljudet. Allt körs på din enhet.',
  },
  {
    code: 'nl',
    label: 'Dutch',
    native: 'Nederlands',
    defaultVoice: 'nl_NL-mls-medium',
    sample:
      'Hallo! Ik ben FileForgeX. Typ een tekst en download de audio. Alles draait op je apparaat.',
  },
  {
    code: 'ne',
    label: 'Nepali',
    native: 'नेपाली',
    defaultVoice: 'ne_NP-google-medium',
    sample:
      'नमस्ते! म FileForgeX हुँ। तपाईंले लेखेको पाठ मैले पढेर सुनाउँछु। सबै काम तपाईंको यन्त्रभित्रै हुन्छ।',
  },
];

/** Locale prefix of a voice id: `en_US-...` -> `en`. */
export function languageOf(voiceId) {
  return String(voiceId || '').split('_')[0];
}

export function getVoice(voiceId) {
  return VOICES.find((v) => v.id === voiceId) || null;
}

export function getLanguage(code) {
  return LANGUAGES.find((l) => l.code === code) || null;
}

export function voicesFor(code) {
  return VOICES.filter((v) => languageOf(v.id) === code);
}

/** Default voice for a language, falling back to the first voice we have. */
export function defaultVoice(code) {
  const lang = getLanguage(code);
  if (lang && getVoice(lang.defaultVoice) && getVoice(lang.defaultVoice).id.startsWith(code + '_')) {
    return lang.defaultVoice;
  }
  const first = voicesFor(code)[0];
  return first ? first.id : VOICES[0].id;
}

/**
 * Voice id -> model path inside rhasspy/piper-voices.
 * `en_GB-southern_english_female-low` ->
 * `en/en_GB/southern_english_female/low/en_GB-southern_english_female-low`
 */
export function voicePath(voiceId) {
  const parts = String(voiceId || '').split('-');
  if (parts.length < 3) return '';
  const locale = parts[0];
  const quality = parts.pop();
  const name = parts.slice(1).join('-');
  const family = locale.split('_')[0];
  return `${family}/${locale}/${name}/${quality}/${voiceId}`;
}

export function voiceUrls(voiceId) {
  const path = voicePath(voiceId);
  if (!path) return null;
  return {
    model: HF_BASE + path + '.onnx',
    config: HF_BASE + path + '.onnx.json',
  };
}

/** Human label for a speaker index. */
export function speakerLabel(voice, index) {
  const n = Number(index) + 1;
  return `Voice ${n} / ${voice && voice.speakers ? voice.speakers : 1}`;
}

/** File names used in the OPFS cache. */
export function modelFileName(voiceId) {
  return `${voiceId}.onnx`;
}

export function configFileName(voiceId) {
  return `${voiceId}.json`;
}

export function formatMB(mb) {
  const n = Number(mb) || 0;
  const text = Number.isInteger(n) ? String(n) : n.toFixed(1);
  return `${text} MB`;
}
