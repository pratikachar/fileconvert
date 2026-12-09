/**
 * User guide content tests (src/guide/guideData.js).
 * Run: node scripts/test-guide.mjs
 */
import { GUIDE, GUIDE_TABS, GUIDE_DEMO_IDS } from '../src/guide/guideData.js';

let pass = 0;
const fails = [];
function check(name, cond, extra = '') {
  if (cond) pass++;
  else fails.push(`${name}${extra ? ' :: ' + extra : ''}`);
}

const KNOWN_DEMOS = new Set(['tts-sample', 'json', 'b64', 'translate', 'pdf-text']);

check('guide: one section per tab', GUIDE.length === GUIDE_TABS.length);
check('guide: tabs are unique', new Set(GUIDE_TABS).size === GUIDE_TABS.length);
check('guide: sections follow the nav order', GUIDE.map((s) => s.id).join(',') === GUIDE_TABS.join(','));

for (const s of GUIDE) {
  check(`guide: ${s.id} has a tab id`, s.tab === s.id, s.tab);
  check(`guide: ${s.id} has a title`, !!s.title && !!s.icon);
  check(`guide: ${s.id} summary is useful`, typeof s.summary === 'string' && s.summary.length > 40);
  check(`guide: ${s.id} lists features`, Array.isArray(s.features) && s.features.length >= 3);
  check(`guide: ${s.id} explains how to use it`, Array.isArray(s.howto) && s.howto.length >= 2);
  check(`guide: ${s.id} has troubleshooting`, Array.isArray(s.fixes) && s.fixes.length >= 1);
  check(`guide: ${s.id} demos are wired`, (s.demos || []).every((d) => KNOWN_DEMOS.has(d.id)));
}

check('guide: demo ids are unique', new Set(GUIDE_DEMO_IDS).size === GUIDE_DEMO_IDS.length);
check('guide: key features are documented', ['OCR', 'Talking Photo', 'Translate', 'PDF → Text'].every((needle) =>
  JSON.stringify(GUIDE).includes(needle)
));

console.log(`Guide tests: ${pass} passed, ${fails.length} failed`);
if (fails.length) {
  for (const f of fails) console.error('  FAIL ' + f);
  process.exit(1);
}
