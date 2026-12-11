/**
 * Content for the footer user guide. Pure data so it can be validated in Node
 * (scripts/test-guide.mjs) and rendered by src/guide/guide.js.
 *
 * Every section maps to a nav tab id (see main.js `order`). `demos` are
 * interactive: guide.js switches to the tab, opens the right tool and prefills
 * the example, so people can try a feature without hunting for it.
 */

export const GUIDE_TABS = Object.freeze([
  'converter', 'icon', 'qr', 'editor', 'ai', 'audio', 'speech', 'text', 'pdf', 'daily',
]);

export const GUIDE = Object.freeze([
  {
    id: 'converter',
    tab: 'converter',
    icon: '🔁',
    title: 'File Converter',
    summary: 'Convert images, audio, video and documents to another format, with quality and size controls, entirely on your device.',
    features: [
      'Drop a file or paste it with Ctrl+V - it never leaves your browser.',
      'Pick an output format (PNG, JPG, WEBP, MP3, WAV, MP4 and more, depending on the file).',
      'Quality / bitrate / resolution controls appear for formats that support them.',
      'Recent files are remembered locally so you can re-download quickly.',
    ],
    howto: [
      'Drop a file into the converter zone (or click to browse).',
      'Choose the target format and adjust quality if you want.',
      'Press Convert, then download the result from the output card.',
    ],
    fixes: [
      'A format is greyed out when the source type cannot be converted to it.',
      'Very large videos use more memory - close other heavy tabs if conversion stalls.',
      'If a download is blocked, allow multiple downloads for this site.',
    ],
    demos: [],
  },
  {
    id: 'icon',
    tab: 'icon',
    icon: '🎨',
    title: 'Icon Generator',
    summary: 'Turn one image into a full set of app, favicon and PWA icons - including maskable icons and ready-to-paste HTML.',
    features: [
      'Generates every common size from 16×16 favicons up to 512×512 app icons.',
      'Maskable PWA icons with safe-zone padding.',
      'Copy the generated <link> / manifest snippets or download everything as a ZIP.',
      'Live preview on light and dark backgrounds.',
    ],
    howto: [
      'Upload a square image (at least 512×512 works best).',
      'Tick the sizes and variants you need.',
      'Download the ZIP, or copy the HTML/manifest snippets.',
    ],
    fixes: [
      'Use a square source - non-square images are padded and may look smaller.',
      'Transparent PNG sources keep transparency; JPG sources get a solid background.',
    ],
    demos: [],
  },
  {
    id: 'qr',
    tab: 'qr',
    icon: '🔳',
    title: 'QR Code Maker',
    summary: 'Create QR codes for links, text, Wi-Fi and more, then download them as crisp SVG or PNG.',
    features: [
      'Text, URL, Wi-Fi and contact-style payloads.',
      'Error-correction level and size controls.',
      'Download vector SVG (perfect at any size) or PNG.',
      'Everything is generated locally - no redirect or tracking link.',
    ],
    howto: [
      'Choose the payload type and fill in the fields.',
      'Adjust size / error correction if needed.',
      'Download SVG for print or PNG for quick sharing.',
    ],
    fixes: [
      'More error correction makes the code denser - keep payloads short for tiny prints.',
      'If a scanner struggles, increase the PNG size or use the SVG and scale it up.',
    ],
    demos: [],
  },
  {
    id: 'editor',
    tab: 'editor',
    icon: '🖼️',
    title: 'Image Editor',
    summary: 'Crop, resize, rotate, filter and clean up photos, with built-in OCR and background removal.',
    features: [
      'Crop, rotate, flip, resize and adjust brightness / contrast / saturation.',
      'OCR: pull selectable text out of a photo or screenshot (English plus Hindi, Bengali and Spanish).',
      'Magic background removal for product shots and portraits.',
      'AI upscale for small or blurry images.',
      'Export as PNG, JPG or WEBP with a quality slider.',
    ],
    howto: [
      'Open the editor and upload or paste an image.',
      'Pick a tool from the rail, apply your edit, then export.',
      'For text in an image, run OCR and copy the result.',
    ],
    fixes: [
      'OCR needs clear, reasonably large printed text - handwriting will disappoint.',
      'The first OCR run downloads the engine once; later runs are instant.',
      'Background removal works best with a clear subject and simple background.',
    ],
    demos: [],
  },
  {
    id: 'ai',
    tab: 'ai',
    icon: '🕵️',
    title: 'AI Metadata Remover',
    summary: 'Inspect and strip metadata that AI tools and cameras embed, such as EXIF, XMP and C2PA provenance data.',
    features: [
      'Shows what metadata a file contains before you change anything.',
      'Removes EXIF, GPS, XMP and C2PA/AI provenance blocks from supported images.',
      'Re-checks the cleaned file so you can confirm the data is gone.',
      'Runs fully offline - the file is never uploaded.',
    ],
    howto: [
      'Upload an image and review the detected metadata.',
      'Press Remove / Clean and download the cleaned copy.',
      'Optionally re-open the result to verify it is clean.',
    ],
    fixes: [
      'Some formats have no standard metadata container - the checker will say so.',
      'Removing metadata may change file size; image pixels stay the same.',
    ],
    demos: [],
  },
  {
    id: 'audio',
    tab: 'audio',
    icon: '🎵',
    title: 'Audio Tools',
    summary: 'Trim, join, convert, normalise and extract audio, with a waveform and format controls, all in the browser.',
    features: [
      'Cut clips with start/end times or the waveform selection.',
      'Convert between MP3, WAV, OGG and more.',
      'Normalise volume, change speed, or merge several files.',
      'Extract the audio track from a video.',
    ],
    howto: [
      'Add one or more audio/video files.',
      'Open a tool such as Trim or Convert and set the options.',
      'Run it, preview the result, then download.',
    ],
    fixes: [
      'Long files need more memory - try splitting them into parts.',
      'MP3 encoding adds a small amount of silence/padding at the ends; use WAV for exact cuts.',
    ],
    demos: [],
  },
  {
    id: 'speech',
    tab: 'speech',
    icon: '🗣️',
    title: 'Text to Speech & Talking Photo',
    summary: 'Natural offline voices in 12 languages, plus Talking Photo: turn one portrait and a voice clip into a downloadable lip-synced MP4.',
    features: [
      'Voice mode: 12 Piper languages, multiple speakers, speed, pitch, pauses and WAV/MP3 export.',
      'Auto-detect language from the text.',
      'Talking Photo · Fast puppet: audio-driven jaw, blink and sway - instant, no model download, up to 30 s.',
      'Talking Photo · Neural (Wav2Lip): real lip-sync in the browser, first run downloads a 145 MB research model (cached, deletable), up to 10 s.',
      'Every generated voice clip has a 🎬 button that opens Talking Photo with that clip selected.',
    ],
    howto: [
      'For speech: paste text, pick a language and voice, press Generate, then download WAV or MP3.',
      'For a talking photo: switch to Talking Photo, upload a front-facing photo and a voice clip (or use a generated clip).',
      'Pick Fast puppet for instant results or Neural for realistic lips, acknowledge the research licence, then Generate.',
      'Download the MP4 when the preview appears.',
    ],
    fixes: [
      'A voice downloads once per language/quality - the first run is slower.',
      'Neural mode is capped at 10 s; trim the audio or use the puppet for longer clips.',
      'No face found? Use a clearer, front-facing, well-lit photo where the whole face is visible.',
      'If neural generation seems slow, the model may still be downloading - watch the progress bar.',
      'Models are stored in the browser and can be deleted from the model status card.',
    ],
    demos: [
      { id: 'tts-sample', label: 'Load a sample sentence', hint: 'Opens Voice with text ready to generate.' },
    ],
  },
  {
    id: 'text',
    tab: 'text',
    icon: '🧰',
    title: 'Text & Dev Tools',
    summary: 'A toolbox of instant utilities: JSON, Base64, JWT, passwords, word count, translation, diffs, Markdown, barcodes, units, timestamps, regex and colours.',
    features: [
      'JSON format / minify, Base64 and URL encode/decode, JWT decode.',
      'Password generator, word count, line diff and Markdown preview.',
      'Translate: local OPUS-MT translation across 16 languages, including Hindi, Bengali, Spanish, French, German, Arabic, Chinese, Japanese, Tamil, Telugu, Marathi, Gujarati and Urdu. From is set to Auto-detect by default: the source language is recognised from its script and common words, and the target switches to English (or Hindi) if both sides match.',
      'Barcodes (CODE128 / EAN-13), unit conversion, timestamp conversion, regex tester and colour converter.',
      'Translations can be sent straight to Voice with "Speak this".',
    ],
    howto: [
      'Pick a tool from the rail.',
      'Paste or type your input - most tools update instantly.',
      'Use Copy, Download or the Speak this button when available.',
    ],
    fixes: [
      'Translation models download once per language pair (≈110 MB) and stay cached.',
      'Non-English pairs pivot through English, so they download two models and take longer.',
      'If translation fails on first use, check the connection - the model download needs it once.',
      'JWT decoding never verifies the signature; it is a reader, not a validator.',
    ],
    demos: [
      { id: 'json', label: 'Format a JSON sample', hint: 'Opens JSON and formats it for you.' },
      { id: 'b64', label: 'Encode Base64', hint: 'Opens Base64 and encodes “Hello, world!”.' },
      { id: 'translate', label: 'Translate English → Hindi', hint: 'Prefills a sentence; press Translate to download the model once.' },
    ],
  },
  {
    id: 'pdf',
    tab: 'pdf',
    icon: '📄',
    title: 'PDF Tools',
    summary: 'Merge, split, rotate, watermark and convert PDFs to text - with OCR for scanned pages. Everything stays on this device.',
    features: [
      'Merge several PDFs, split or extract pages, and rotate pages.',
      'Build a PDF from photos (PNG/JPG/WEBP).',
      'Watermark every page with text or a logo, positioned anywhere.',
      'PDF → Text: reads digital text layers directly and OCRs scanned pages, then copies or downloads the text.',
      'Text output can also be sent to Voice with "Speak this".',
    ],
    howto: [
      'Drop one or more PDFs (or images) into the upload zone.',
      'Pick a tool from the rail.',
      'For text extraction, choose the PDF, tick OCR for scans, pick the OCR language, then Extract text.',
    ],
    fixes: [
      'Scanned PDFs have no text layer - keep OCR enabled, it is slower but works.',
      'Wrong OCR language gives garbled text; switch the OCR language and retry.',
      'Encrypted/password-protected PDFs cannot be opened without the password.',
      'Multi-column layouts may interleave lines; the text is still complete.',
    ],
    demos: [
      { id: 'pdf-text', label: 'Open PDF → Text', hint: 'Upload any PDF, then run Extract text.' },
    ],
  },
  {
    id: 'daily',
    tab: 'daily',
    icon: '📅',
    title: 'Daily Tools',
    summary: 'Everyday utilities: world clock, stopwatch, countdown timer, alarms, calendar, weather, calculator and currency.',
    features: [
      'Interactive world clock: tap the map, search any city or country, or browse every IANA time zone. Scroll, pinch or use +/- to zoom, then drag to pan.',
      'Pin as many clocks as you like - each one shows the real local time, date and DST offset, and stays in your browser.',
      'Stopwatch and countdown timer, plus multiple alarms with repeat days, labels, snooze and optional system notifications.',
      'A calendar that jumps by month or year and shows the ISO week, day of the year and weekday for any date you pick.',
      'Weather lookup, and a calculator with Basic, Scientific (brackets, powers, trig, logs, constants, factorial) and Statistics (mean, spread, quartiles, correlation, regression) modes.',
      'Currency conversion with editable rates.',
    ],
    howto: [
      'Pick a tool from the rail.',
      'In Clock, search a place or tap the map, then press Pin clock to keep it in My clocks.',
      'In Alarms, set a time, tap the days to repeat (or leave them empty for once), then press Add alarm. Enable notifications if you want a system alert.',
      'In Calendar, use the year box or « » to reach any year; scroll to a day and tap it to see its ISO week and day of the year.',
      'In Calculator, switch Basic / Scientific / Statistics with the tabs above the keypad.',
      'Change cities, dates or values directly in the panel.',
      'Alarms keep checking while you use other tools; the stopwatch and countdown timer stop and reset when you leave Daily, so they never show a wrong time.',
    ],
    fixes: [
      'Weather needs a connection for the forecast; other tools work offline.',
      'Currency rates are indicative - set your own rate when precision matters.',
      'Alarms ring while FileForgeX is open. Browsers pause background web apps, so a browser alarm cannot wake a locked phone; install the app on Android for the best notification support. iOS web apps have limited notification support.',
    ],
    demos: [],
  },
]);

export const GUIDE_DEMO_IDS = Object.freeze(
  GUIDE.flatMap((s) => (s.demos || []).map((d) => d.id))
);
