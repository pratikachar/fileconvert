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
    title: 'File Converter & Image Studio',
    summary: 'Convert images, audio, video and documents to another format - including AVIF, HEIC/HEIF and JFIF images - and use the built-in Image Studio for batch compression to a target KB, resizing, print sheets and passport photos.',
    features: [
      'Drop a file or paste it with Ctrl+V - it never leaves your browser.',
      'Pick an output format (PNG, JPG, WEBP, AVIF, HEIC/HEIF, JFIF, MP3, WAV, MP4 and more, depending on the file).',
      'Quality / bitrate / resolution controls appear for formats that support them.',
      'Recent files are remembered locally so you can re-download quickly.',
      'Image Studio tab: batch-compress photos to a target size (1 KB = 1,000 bytes), with optional downscaling and per-file results + ZIP download.',
      'Image Studio presets: resize to Shopify-style 2048×2048 WebP, 3000×3000 JPG or custom dimensions with contain / cover / stretch fit and white, black or transparent padding.',
      'Image Studio print tools: tile 2, 4 or 6 copies of your photos onto a 4×6 inch (1800×1200 at 300 DPI) sheet with cut guides, or crop one portrait manually with zoom/pan for a 600×600 passport-style JPG and 4×6 sheet.',
      'Image Studio "Meet Minimum KB": pads a high-quality JPG with valid comment segments until it reaches an upload minimum (it adds no detail or quality).',
      'Completion alerts: the 🔔 Notify me button in the header turns on desktop notifications for finished long tasks - conversions, Image Studio batches, audio/video tools, speech, PDF tools, OCR, upscaling, background removal and translation. Finished notified tasks show a ● counter in the tab/window title, and installed PWAs also get a small badge dot on the taskbar icon, until you return or click.',
    ],
    howto: [
      'Drop a file into the converter zone (or click to browse).',
      'Choose the target format and adjust quality if you want.',
      'Press Convert, then download the result from the output card.',
      'For batch image jobs, switch to the Image Studio button at the top of the Convert tab, pick a mode (Target KB, Resize, Photo Sheet, Passport Photo or Meet Minimum KB), add images and press Process files.',
      'Download results one by one or use Download ZIP for everything in the queue.',
    ],
    fixes: [
      'A format is greyed out when the source type cannot be converted to it.',
      'Very large videos use more memory - close other heavy tabs if conversion stalls.',
      'If a download is blocked, allow multiple downloads for this site.',
      'Completion alerts fire without asking permission when you start a task while the tab is in the background, or automatically when a task runs for more than 5 seconds; grant notification permission once with the header 🔔 button. Browsers without notification support still get the in-app result and the ● tab-title/taskbar badge.',
      'HEIC/HEIF photos are decoded locally; the first HEIC file downloads a small on-device decoder once and very large photos are capped at 4096 px on the long side.',
      'Target-KB compression lowers quality first and then dimensions; if a file still cannot fit it is marked "over target" and left unticked as a success.',
      'If the browser cannot decode AVIF, use a current Chrome, Edge, Firefox or Safari. Meet-Minimum-KB padding does not improve quality and strict portals may still reject padded files.',
      'Passport Photo is a crop-and-print helper, not an official compliance check; rules about background, expression and recency are up to you.',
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
      'OCR: pull selectable text out of a photo or screenshot (English, Hindi, Bengali, Spanish, Portuguese and Arabic).',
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
      'Normalise volume, change speed, or merge audio tracks.',
      'Merge videos too: join several videos end to end into one MP4/MOV/MKV - each clip is letterboxed onto a shared canvas at 30 fps (H.264/AAC), and clips without sound get a silent track.',
      'Extract the audio track from a video.',
      'Click the waveform to jump, drag the white playhead to scrub, or drag to select a region.',
      'Video files show a built-in video preview player above the waveform.',
      'Video and image results can be previewed right in the Results card.',
      'Video Trim cuts exactly to the Start–End range (for example, keeping the last 5 s of an 11 s video produces a 5 s clip) and can copy the selected streams without re-encoding.',
      'Long audio/video jobs notify you when they finish - enable the header 🔔 button, and the tab/window title shows a ● dot plus a PWA taskbar badge until you return.',
      'Clear all loaded files or results in one tap (click twice to confirm).',
    ],
    howto: [
      'Add one or more audio/video files.',
      'Open a tool such as Trim or Convert and set the options.',
      'Run it, preview the result, then download.',
    ],
    fixes: [
      'Long files need more memory - try splitting them into parts.',
      'MP3 encoding adds a small amount of silence/padding at the ends; use WAV for exact cuts.',
      'Video merge re-encodes each clip once onto a shared canvas (largest clip sets the size, capped at 1920 px), so mixed sizes, orientations and codecs join cleanly; clips with no audio get a silent track automatically.',
    ],
    demos: [],
  },
  {
    id: 'speech',
    tab: 'speech',
    icon: '🗣️',
    title: 'Text to Speech',
    summary: 'Natural offline voices in 12 languages with speed, pitch, style presets and WAV/MP3 downloads - everything runs on your device.',
    features: [
      'Voice mode: 12 Piper languages, multiple speakers, speed, pitch, pauses and WAV/MP3 export.',
      'Voice studio: style presets shape pitch and pace, plus a sentence gap and volume normalisation.',
      'Auto-detect language from the text.',
      'Match my voice style: record a short sample locally to pick matching pitch and pace settings - it never leaves your device.',
      'Generated clips stay in the Clips list for the tab session, with WAV/MP3 downloads.',
      'Speech generation notifies you on the desktop when it finishes; the tab/window title gets a ● dot and your PWA icon a badge until you return.',
    ],
    howto: [
      'Type or paste text, pick a language and voice, then choose a style or adjust speed and pitch.',
      'Press Speak or Ctrl/Cmd + Enter, then download the active clip as WAV or MP3.',
      'The first use downloads the selected voice once; later runs work offline.',
    ],
    fixes: [
      'A voice downloads once per language/quality - the first run is slower.',
      'Voices are stored in the browser and can be deleted from the Voices & storage card.',
      'If speech fails, read the error under the progress bar, or reload and try shorter text.',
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
    summary: 'Merge, split, rotate, watermark and optimize PDFs, or convert PDFs to text - with OCR for scanned pages. Everything stays on this device.',
    features: [
      'Merge several PDFs, split or extract pages, and rotate pages.',
      'Build a PDF from photos (PNG/JPG/WEBP).',
      'Watermark every page with text or a logo, positioned anywhere.',
      'Watermarked PDFs are flattened to page images by default (uncheck "Flatten pages" to keep selectable text) - so LinkedIn, Canva and other PDF converters cannot drop the watermark from a carousel.',
      'PDF preview: click 👁 on any loaded PDF or PDF result to view it inside the tab with Prev/Next page controls.',
      'Optimize PDF: re-saves a PDF with compressed object streams and only offers the new copy when it is actually smaller - it does not re-encode images or fonts.',
      'PDF → Text: reads digital text layers directly and OCRs scanned pages, then copies or downloads the text.',
      'Text output can also be sent to Voice with "Speak this".',
      'Deleting a loaded file, deleting one result or pressing Clear all asks for a second click to confirm (click elsewhere or wait 5 seconds to cancel), so files are not lost by accident.',
      'Results ZIP: tick one or more result checkboxes and press ZIP selected, or leave none ticked and press ZIP all to download every result as a single ZIP (duplicate names are kept with numbered suffixes).',
    ],

    howto: [
      'Drop one or more PDFs (or images) into the upload zone.',
      'Pick a tool from the rail.',
      'For text extraction, choose the PDF, tick OCR for scans, pick the OCR language, then Extract text.',
      'For Optimize PDF, pick the PDF and press Optimize structure; if the re-saved copy is not smaller the original is kept and nothing is added to Results.',
    ],
    fixes: [
      'Scanned PDFs have no text layer - keep OCR enabled, it is slower but works.',
      'Wrong OCR language gives garbled text; switch the OCR language and retry.',
      'Optimize PDF cannot shrink files that are already compact or mostly scanned images; it only reduces uncompressed PDF structure overhead.',
      'Watermark missing after uploading to LinkedIn? Keep "Flatten pages to images (LinkedIn / social-safe)" ticked - it bakes the watermark into each page image like Print-to-PDF does. Unchecking it keeps a vector watermark for smaller files and selectable text.',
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
    summary: 'Everyday utilities: world clock, stopwatch, countdown timer, alarms, calendar, weather, calculator with eight everyday modes, currency and an offline word game.',
    features: [
      'Interactive world clock: tap the map, search any city or country, or browse every IANA time zone. Scroll, pinch or use +/- to zoom, then drag to pan.',
      'Pin as many clocks as you like - each one shows the real local time, date and DST offset, and stays in your browser.',
      'Stopwatch and countdown timer, plus multiple alarms with repeat days, labels, snooze and optional system notifications.',
      'A calendar that jumps by month or year and shows the ISO week, day of the year and weekday for any date you pick.',
      'Weather lookup, and a calculator with Basic, Scientific (brackets, powers, trig, logs, constants, factorial), Statistics (mean, spread, quartiles, correlation, regression) and Everyday modes.',
      'Everyday calculator: Percentage (A% of B, A is what % of B, change from A to B), Age, Discount, Tip split, Tip before tax, BMI, Loan payment and Prorated Rent - no currency symbol, so amounts work in any currency.',
      'Currency conversion with editable rates.',
      'Word Game: an original offline 5-letter guessing game in the Daily rail, with a deterministic Daily puzzle (UTC date), unlimited practice words, one hint per game, a spoiler-free share grid, on-screen + physical keyboard input, and local statistics.',
    ],
    howto: [
      'Pick a tool from the rail.',
      'In Clock, search a place or tap the map, then press Pin clock to keep it in My clocks.',
      'In Alarms, set a time, tap the days to repeat (or leave them empty for once), then press Add alarm. Enable notifications if you want a system alert.',
      'In Calendar, use the year box or « » to reach any year; scroll to a day and tap it to see its ISO week and day of the year.',
      'In Calculator, switch Basic / Scientific / Statistics / Everyday with the tabs above the keypad; in Everyday pick a utility tab and fill in the fields - results update as you type.',
      'Change cities, dates or values directly in the panel.',
      'In Word Game, type a 5-letter word and press Enter (or use the on-screen keys), choose Daily or Unlimited, use Hint once if stuck, then Copy result after finishing.',
      'Alarms keep checking while you use other tools; the stopwatch, countdown timer and Word Game keyboard shortcuts stop when you leave Daily, so nothing ticks or intercepts keys in the background.',
    ],
    fixes: [
      'Weather needs a connection for the forecast; other tools (including Word Game and Everyday calculators) work offline.',
      'Currency rates are indicative - set your own rate when precision matters.',
      'Alarms ring while FileForgeX is open. Browsers pause background web apps, so a browser alarm cannot wake a locked phone; install the app on Android for the best notification support. iOS web apps have limited notification support.',
      'Word Game results and statistics are saved only in this browser. The Daily answer rolls over at midnight UTC; unlimited words never repeat the previous answer.',
      'BMI is a rough screening number, not medical advice. Loan results cover principal and interest only (no fees or insurance); prorated rent uses the period length you enter.',
    ],
    demos: [],
  },
]);

export const GUIDE_DEMO_IDS = Object.freeze(
  GUIDE.flatMap((s) => (s.demos || []).map((d) => d.id))
);
