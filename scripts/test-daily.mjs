/**
 * Node checks for the Daily tools pure logic (src/daily/daily.js).
 * Timers/clocks tick in the browser - covered by headless E2E.
 * Run: node scripts/test-daily.mjs
 */

import {
  formatHMS, monthGrid, MONTHS, worldClock, WORLD_CITIES, CLOCK_CITIES,
  dateFacts, isoWeek, clampDateYear, WEEKDAYS,
  validTimeZone, localZone, prettyZone, canonicalZone, zoneMeta,
  listZones, formatOffset, zoneOffset, zoneClock, searchZones,
  distanceKm, nearestZone, mapPoint, lonLatFromMap, subsolarPoint, nightPath,
  clampMapView, zoomMapView, panMapView,
  wmoText, geoUrl, forecastUrl, createCalc,
  evalExpression, formatCalcNumber, parseStatsInput, statsSummary, linearRegression, everydaySummary,
  ALARM_DAY_LABELS, parseAlarmTime, alarmDaySummary, nextAlarmAt, alarmDueKey,
  CURRENCIES, ratesUrl, getRatesCached, convertMoney,
  RATE_SOURCES, normalizeRates, rateSourceLabel,
} from '../src/daily/daily.js';
import {
  WORD_LENGTH, MAX_GUESSES, normalizeGuess, buildWordSet, scoreGuess, isWinningScore,
  mergeKeyStates, letterStatesFromGuesses, gameStatus, dayKeyOf, dayNumberFromKey,
  dailyWordIndex, pickPuzzleAnswer, emptyStats, sanitizeStats, updateStats,
  buildShareText, hintPosition, hintMask, KEY_ROWS,
} from '../src/daily/wordGame.js';
import { WORD_GAME_WORDS, ANSWER_WORDS } from '../src/daily/wordData.js';

let pass = 0;
const fails = [];
function check(name, cond, extra = '') {
  if (cond) pass++;
  else fails.push(`${name}${extra ? ' :: ' + extra : ''}`);
}

{
  check('format: stopwatch style', formatHMS(61500) === '1:01.5', formatHMS(61500));
  check('format: zero', formatHMS(0) === '0:00.0');
  check('format: hour style', formatHMS(3723000) === '1:02:03', formatHMS(3723000));
  check('format: negative clamps', formatHMS(-500) === '0:00.0');
}

{
  // Feb 2024: leap year, 29 days, starts Thursday -> Monday-start offset 3
  const feb = monthGrid(2024, 1);
  check('calendar: leap feb has 29 days', feb.weeks.flat().filter(Boolean).length === 29);
  check('calendar: starts with 3 blanks (Thu)', JSON.stringify(feb.weeks[0].slice(0, 3)) === '[null,null,null]' && feb.weeks[0][3] === 1);
  check('calendar: 7 columns every row', feb.weeks.every((w) => w.length === 7));
  // Jan 2026: 31 days, starts Thursday as well
  const jan = monthGrid(2026, 0);
  check('calendar: jan26 has 31 days', jan.weeks.flat().filter(Boolean).length === 31);
  // June 2026: starts Monday -> no leading blanks
  const jun = monthGrid(2026, 5);
  check('calendar: monday-start month has no blanks first', jun.weeks[0][0] === 1, JSON.stringify(jun.weeks[0]));
  check('months: 12 names', MONTHS.length === 12 && MONTHS[0] === 'January');
}

{
  const rows = worldClock(new Date('2026-06-15T12:00:00Z'));
  check('clock: local + 6 cities', rows.length === WORLD_CITIES.length && rows[0].city === 'Local');
  const london = rows.find((r) => r.city === 'London');
  check('clock: london shows BST hour', /1:00/.test(london.time), london.time);
  const tokyo = rows.find((r) => r.city === 'Tokyo');
  check('clock: tokyo is +9', /9:00/.test(tokyo.time), tokyo.time);
}

{
  // interactive world clock: zones, offsets, search, map maths
  const jun = new Date('2026-06-15T12:00:00Z');
  const jan = new Date('2026-01-15T12:00:00Z');

  check('zone: valid IANA accepted', validTimeZone('Asia/Kolkata') && validTimeZone('America/New_York'));
  check('zone: bogus rejected', !validTimeZone('Mars/Olympus') && !validTimeZone(''));
  check('zone: local zone resolves', validTimeZone(localZone()));

  check('offset: format zero', formatOffset(0) === 'UTC');
  check('offset: format half hour', formatOffset(345) === 'UTC+05:45', formatOffset(345));
  check('offset: format negative', formatOffset(-240) === 'UTC-04:00', formatOffset(-240));

  const kolkata = zoneClock('Asia/Kolkata', jun);
  check('zone: kolkata +05:30', kolkata.offsetMinutes === 330 && kolkata.offsetLabel === 'UTC+05:30', kolkata.offsetLabel);
  check('zone: kolkata time', /5:30:00/.test(kolkata.time), kolkata.time);
  check('zone: india city label', kolkata.city === 'New Delhi' && kolkata.country === 'India', `${kolkata.city}, ${kolkata.country}`);
  check('zone: no day shift on same date', kolkata.dayDiff === 0, String(kolkata.dayDiff));

  const kathmandu = zoneOffset('Asia/Kathmandu', jun);
  check('zone: kathmandu +05:45', kathmandu.minutes === 345 && kathmandu.label === 'UTC+05:45', kathmandu.label);

  check('zone: new york winter is -05:00', zoneOffset('America/New_York', jan).label === 'UTC-05:00');
  check('zone: new york summer is -04:00', zoneOffset('America/New_York', jun).label === 'UTC-04:00');
  check('zone: sydney summer in june is +10:00', zoneOffset('Australia/Sydney', jun).label === 'UTC+10:00', zoneOffset('Australia/Sydney', jun).label);
  check('zone: sydney daylight saving in jan', zoneOffset('Australia/Sydney', jan).label === 'UTC+11:00', zoneOffset('Australia/Sydney', jan).label);

  check('zone: alias canonicalised', canonicalZone('Asia/Calcutta') === 'Asia/Kolkata' && zoneMeta('Asia/Calcutta').country === 'India');
  check('zone: unknown label prettified', prettyZone('America/Argentina/Buenos_Aires') === 'Buenos Aires');

  const zones = listZones();
  check('zone: full IANA list loaded', zones.length > 200 && zones.includes('Asia/Kolkata'));
  check('zone: city list substantial', CLOCK_CITIES.length > 100 && CLOCK_CITIES.every((c) => c.city && c.tz && Number.isFinite(c.lat) && Number.isFinite(c.lon)));

  const tokyo = searchZones('tokyo');
  check('search: tokyo first', tokyo.length > 0 && tokyo[0].city === 'Tokyo' && tokyo[0].tz === 'Asia/Tokyo');
  check('search: mumbai found', searchZones('mumbai')[0].city === 'Mumbai');
  check('search: country search works', searchZones('india').some((r) => r.country === 'India'));
  check('search: multi-term query', searchZones('india kolkata')[0].city === 'Kolkata');
  check('search: IANA id works', searchZones('asia/kath')[0].tz === 'Asia/Kathmandu', JSON.stringify(searchZones('asia/kath')[0]));
  check('search: limit honoured', searchZones('a', 3).length <= 3);
  check('search: blank query empty', searchZones('   ').length === 0);
  check('search: nonsense empty', searchZones('zzzzzzzz').length === 0);

  check('geo: distance zero', distanceKm(0, 0, 0, 0) === 0);
  const londonParis = distanceKm(51.51, -0.13, 48.86, 2.35);
  check('geo: london-paris ~343 km', londonParis > 300 && londonParis < 380, londonParis.toFixed(1));

  const mumbai = nearestZone(72.88, 19.08);
  check('geo: map click snaps to mumbai', mumbai.city === 'Mumbai' && mumbai.tz === 'Asia/Kolkata' && mumbai.distanceKm < 5, `${mumbai.city} ${mumbai.distanceKm}`);
  const paris = nearestZone(2.35, 48.86);
  check('geo: map click snaps to paris', paris.city === 'Paris' && paris.tz === 'Europe/Paris');

  const p1 = mapPoint(-180, 90);
  const p2 = mapPoint(180, -90);
  const p3 = mapPoint(0, 0);
  check('map: corners project', p1.x === 0 && p1.y === 0 && p2.x === 1000 && p2.y === 500 && p3.x === 500 && p3.y === 250);
  const round = lonLatFromMap(p3.x, p3.y, 1000, 500);
  check('map: inverse projection', Math.abs(round.lon) < 1e-9 && Math.abs(round.lat) < 1e-9);

  const baseView = { x: 0, y: 0, w: 1000, h: 500 };
  const z2 = zoomMapView(baseView, 2, 500, 250);
  check('zoom: 2x centred', z2.w === 500 && z2.h === 250 && z2.x === 250 && z2.y === 125, JSON.stringify(z2));
  const zCorner = zoomMapView(baseView, 4, 0, 0);
  check('zoom: corner stays clamped', zCorner.w === 250 && zCorner.h === 125 && zCorner.x === 0 && zCorner.y === 0, JSON.stringify(zCorner));
  const zPoint = zoomMapView(baseView, 2, 300, 200);
  check('zoom: cursor point stays put', Math.abs((300 - zPoint.x) / zPoint.w - 0.3) < 1e-9 && Math.abs((200 - zPoint.y) / zPoint.h - 0.4) < 1e-9, JSON.stringify(zPoint));
  const zMax = zoomMapView(baseView, 100, 500, 250);
  check('zoom: caps at 8x', zMax.w === 125 && zMax.h === 62.5, JSON.stringify(zMax));
  const zMin = zoomMapView(zMax, 0.001, 500, 250);
  check('zoom: cannot go below 1x', zMin.w === 1000 && zMin.h === 500 && zMin.x === 0 && zMin.y === 0);
  check('zoom: aspect ratio preserved', z2.w / z2.h === 2 && zCorner.w / zCorner.h === 2);

  const panned = panMapView(z2, -100, -50);
  check('pan: moves view with drag', panned.x === 350 && panned.y === 175 && panned.w === 500, JSON.stringify(panned));
  const panClamp = panMapView(z2, 9999, 9999);
  check('pan: clamps at top-left', panClamp.x === 0 && panClamp.y === 0);
  const panR = panMapView(z2, -9999, -9999);
  check('pan: clamps at bottom-right', panR.x === 500 && panR.y === 250, JSON.stringify(panR));
  const zero = clampMapView({ x: -5, y: 9999, w: 0 });
  check('view: bad size and coords clamped', zero.w === 125 && zero.h === 62.5 && zero.x === 0 && zero.y === 437.5, JSON.stringify(zero));

  const sunJun = subsolarPoint(new Date('2026-06-21T12:00:00Z'));
  check('sun: june solstice north', Math.abs(sunJun.lat - 23.44) < 1 && Math.abs(sunJun.lon) < 2, `${sunJun.lat.toFixed(2)} ${sunJun.lon.toFixed(2)}`);
  const sunDec = subsolarPoint(new Date('2026-12-21T00:00:00Z'));
  check('sun: december solstice south', sunDec.lat < -22 && Math.abs(Math.abs(sunDec.lon) - 180) < 2, `${sunDec.lat.toFixed(2)} ${sunDec.lon.toFixed(2)}`);

  const nightJun = nightPath(new Date('2026-06-21T12:00:00Z'), 1000, 500);
  check('night: path is closed svg', nightJun.startsWith('M') && nightJun.endsWith('Z') && nightJun.includes('L'));
  check('night: june closes over south pole', nightJun.includes('1000 500') && nightJun.includes('0 500'));
  const nightDec = nightPath(new Date('2026-12-21T12:00:00Z'), 1000, 500);
  check('night: december closes over north pole', nightDec.includes('1000 0') && nightDec.includes('0 0'));
  const nightEq = nightPath(new Date('2026-03-20T12:00:00Z'), 1000, 500);
  const eqYs = [...nightEq.matchAll(/[ML](-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[2]));
  check('night: equinox fills half the map', eqYs.some((y) => y < 5) && eqYs.some((y) => y > 495), `${Math.min(...eqYs)}..${Math.max(...eqYs)}`);
}

{
  // calculator state machine
  const t = (keys) => {
    const c = createCalc();
    for (const k of keys) {
      if (/^[0-9]$/.test(k)) c.digit(k);
      else if (k === '.') c.dot();
      else if ('+-*/'.includes(k)) c.setOp(k);
      else if (k === '=') c.equals();
      else if (k === 'C') c.clear();
      else if (k === 'B') c.back();
      else if (k === 'N') c.negate();
      else if (k === '%') c.percent();
    }
    return c.display();
  };
  check('calc: 12+34=46', t(['1', '2', '+', '3', '4', '=']) === '46');
  check('calc: immediate execution 2+3*4=20', t(['2', '+', '3', '*', '4', '=']) === '20');
  check('calc: division by zero errors, then recovers', t(['5', '/', '0', '=']) === 'Error' && (() => { const c = createCalc(); c.digit('5'); c.setOp('/'); c.digit('0'); c.equals(); c.digit('7'); return c.display(); })() === '7');
  check('calc: repeated = repeats', t(['2', '+', '3', '=', '=']) === '8');
  check('calc: percent', t(['5', '0', '%']) === '0.5');
  check('calc: negate', t(['9', 'N']) === '-9');
  check('calc: backspace', t(['1', '2', '3', 'B']) === '12');
  check('calc: single dot', t(['1', '.', '.', '5']) === '1.5');
  check('calc: leading dot', t(['.', '5']) === '0.5');
  check('calc: operator replace', t(['9', '+', '-', '1', '=']) === '8');
  check('calc: clear resets all', t(['9', '+', 'C', '5', '=']) === '5');
  check('calc: float dust trimmed', t(['1', '/', '3', '=']) === '0.3333333333');
}

{
  // currency
  check('fx: majors listed incl INR', CURRENCIES.includes('USD') && CURRENCIES.includes('INR') && CURRENCIES.includes('EUR'));
  check('fx: gulf currencies listed', CURRENCIES.includes('AED') && CURRENCIES.includes('SAR'));
  const u = ratesUrl('USD & co');
  check('fx: primary url is the live .dev host', u.startsWith('https://api.frankfurter.dev/v1/latest') && u.includes('base=USD%20%26%20co'));
  check('fx: no deprecated .app host anywhere', !JSON.stringify(RATE_SOURCES.map((s) => s.url('USD'))).includes('frankfurter.app'));
  check('fx: provider chain has 3 backups', RATE_SOURCES.length === 3 && RATE_SOURCES.every((s) => s.id && s.label && s.url('USD')));
  check('fx: every provider url is https', RATE_SOURCES.every((s) => s.url('INR').startsWith('https://')));

  const table = { base: 'USD', date: '2026-01-01', rates: { INR: 83.5, EUR: 0.92 } };
  check('fx: 100 USD = 8350 INR', convertMoney(100, 'USD', 'INR', table).out === 8350);
  check('fx: same currency is identity', convertMoney(7, 'USD', 'USD', table).out === 7);
  check('fx: lowercase input still matches', convertMoney(10, 'usd', 'inr', table).out === 835);
  check('fx: missing rate refused', !convertMoney(1, 'USD', 'XYZ', table).ok);
  check('fx: stale-base table refused', !convertMoney(1, 'EUR', 'INR', table).ok);
  check('fx: bad amount refused', !convertMoney('lots', 'USD', 'INR', table).ok);
  check('fx: no table refused', !convertMoney(1, 'USD', 'INR', null).ok);

  // provider normalisation
  const ecb = normalizeRates({ base: 'usd', date: '2026-10-26', rates: { inr: 95.18, EUR: '0.89', junk: 'x', zero: 0 }, source: 'ecb' });
  check('fx: codes upper-cased + junk dropped', ecb.base === 'USD' && ecb.rates.INR === 95.18 && ecb.rates.EUR === 0.89 && !('JUNK' in ecb.rates) && !('ZERO' in ecb.rates));
  check('fx: unusable table rejected', normalizeRates({ rates: {} }) === null && normalizeRates(null) === null && normalizeRates({}) === null);
  check('fx: source label resolved', rateSourceLabel(ecb) === 'European Central Bank' && rateSourceLabel({ source: 'erapi' }) === 'ExchangeRate-API' && rateSourceLabel(null) === 'free FX feed');

  // er-api -> normalised shape (what the chain stores)
  const er = RATE_SOURCES[1].parse({ result: 'success', base_code: 'AED', time_last_update_unix: 1793059351, rates: { INR: 24.1 } }, 'AED');
  check('fx: er-api parsed + dated', er.base === 'AED' && er.rates.INR === 24.1 && /^\d{4}-\d{2}-\d{2}$/.test(er.date), JSON.stringify(er));
  check('fx: er-api date matches its unix stamp', er.date === new Date(1793059351 * 1000).toISOString().slice(0, 10), er.date);
  check('fx: er-api error payload rejected', RATE_SOURCES[1].parse({ result: 'error' }, 'AED') === null);
  const cdn = RATE_SOURCES[2].parse({ date: '2026-10-27', usd: { inr: 95.5, eur: 0.9 } }, 'USD');
  check('fx: cdn table parsed + upper-cased', cdn.base === 'USD' && cdn.rates.INR === 95.5 && cdn.rates.EUR === 0.9);
}
{
  check('wmo: clear + storm known', wmoText(0) === 'Clear sky' && wmoText(95) === 'Thunderstorm');
  check('wmo: unknown degrades gracefully', wmoText(999) === 'Code 999');
  const g = geoUrl('New York');
  check('geo url: encodes city', g.includes('name=New%20York') && g.includes('geocoding-api.open-meteo.com'));
  const f = forecastUrl(51.5, -0.12);
  check('forecast url: coords + fields', f.includes('latitude=51.5') && f.includes('weather_code') && f.includes('api.open-meteo.com'));
}

{
  // Calendar facts: any year/month/day gets a weekday, ISO week and year offset.
  const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

  const xmas = dateFacts(2026, 11, 25, new Date(2026, 11, 10));
  check('calendar facts: christmas 2026 is a Friday', xmas.weekday === 'Friday');
  check('calendar facts: christmas day of year', xmas.dayOfYear === 359 && xmas.daysInYear === 365, `${xmas.dayOfYear}/${xmas.daysInYear}`);
  check('calendar facts: christmas ISO week', xmas.isoWeek === 52 && xmas.isoWeekYear === 2026, `${xmas.isoWeek}/${xmas.isoWeekYear}`);
  check('calendar facts: days from today', xmas.dayDiff === 15, String(xmas.dayDiff));

  const neg = dateFacts(2026, 11, 1, new Date(2026, 11, 10));
  check('calendar facts: past date is negative', neg.dayDiff === -9, String(neg.dayDiff));

  const leap = dateFacts(2024, 1, 29);
  check('calendar facts: 2024 leap february', leap.daysInMonth === 29 && leap.leap === true && leap.dayOfYear === 60, JSON.stringify(leap));
  const century = dateFacts(1900, 1, 28);
  check('calendar facts: 1900 is not a leap year', century.daysInMonth === 28 && century.leap === false);
  const y2k = dateFacts(2000, 1, 29);
  check('calendar facts: 2000 is a leap year', y2k.daysInMonth === 29 && y2k.leap === true);
  check('calendar facts: day clamps to month length', dateFacts(2024, 1, 31).day === 29);

  check('iso: 2027 jan 1 belongs to week 53 of 2026', isoWeek(2027, 0, 1).week === 53 && isoWeek(2027, 0, 1).year === 2026);
  check('iso: 2021 jan 1 belongs to week 53 of 2020', isoWeek(2021, 0, 1).week === 53 && isoWeek(2021, 0, 1).year === 2020);
  check('iso: 2019 dec 30 starts week 1 of 2020', isoWeek(2019, 11, 30).week === 1 && isoWeek(2019, 11, 30).year === 2020);
  check('iso: 2026 jan 1 is week 1', isoWeek(2026, 0, 1).week === 1 && isoWeek(2026, 0, 1).year === 2026);

  check('calendar: weekday table starts Sunday', WEEKDAYS.length === 7 && WEEKDAYS[0] === 'Sunday' && WEEKDAYS[6] === 'Saturday');
  check('calendar: year clamped low', clampDateYear(0) === 100 && clampDateYear(-50) === 100);
  check('calendar: year clamped high', clampDateYear(12000) === 9999);
  check('calendar: bad year falls back to this year', clampDateYear('abc') === new Date().getFullYear());
}

{
  // Scientific calculator: expression parser, functions, errors.
  const val = (src, opts) => {
    const r = evalExpression(src, opts);
    return r.ok ? r.value : NaN;
  };
  const err = (src, opts) => {
    const r = evalExpression(src, opts);
    return r.ok ? '' : r.error;
  };
  const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

  check('sci: precedence', val('2+3*4') === 14);
  check('sci: brackets', val('(2+3)*4') === 20);
  check('sci: unary minus before power', val('-2^2') === -4);
  check('sci: power is right associative', val('2^3^2') === 512);
  check('sci: negative exponent', val('2^-2') === 0.25);
  check('sci: factorial', val('5!') === 120 && val('0!') === 1);
  check('sci: percent postfix', val('50%') === 0.5 && val('200*10%') === 20);
  check('sci: constants', near(val('pi'), Math.PI) && near(val('e'), Math.E) && near(val('tau'), Math.PI * 2));
  check('sci: implicit multiplication', near(val('2pi'), Math.PI * 2) && val('3(4+5)') === 27 && val('(1+2)(3+4)') === 21);
  check('sci: implicit function multiplication', near(val('2sin(30)'), 1));
  check('sci: degrees by default', near(val('sin(30)'), 0.5) && near(val('cos(60)'), 0.5) && near(val('tan(45)'), 1));
  check('sci: radians opt-in', near(val('sin(pi/2)', { angle: 'rad' }), 1));
  check('sci: inverse trig returns degrees', near(val('asin(0.5)'), 30) && near(val('atan2(1,1)'), 45));
  check('sci: roots and logs', val('sqrt(81)') === 9 && near(val('log(1000)'), 3) && near(val('ln(e)'), 1) && near(val('log2(8)'), 3));
  check('sci: cbrt and abs', val('cbrt(27)') === 3 && val('abs(-7)') === 7);
  check('sci: rounding helpers', val('round(2.6)') === 3 && val('floor(2.6)') === 2 && val('ceil(2.1)') === 3);
  check('sci: min max mod', val('max(3,8,2)') === 8 && val('min(3,8,2)') === 2 && val('mod(17,5)') === 2);
  check('sci: exponential notation', val('2e3') === 2000 && val('1.5e-2') === 0.015);
  check('sci: unicode operators', val('2×3') === 6 && val('6÷2') === 3 && val('5−2') === 3);
  check('sci: divide by zero is an error', /Divide by zero/.test(err('1/0')));
  check('sci: sqrt of negative is an error', /negative/.test(err('sqrt(-1)')));
  check('sci: log domain is an error', /positive/.test(err('ln(0)')) && /positive/.test(err('log(-2)')));
  check('sci: unknown name is an error', /Unknown/.test(err('foo(2)')));
  check('sci: missing bracket is an error', /Missing \)/.test(err('2(3+4')));
  check('sci: incomplete expression is an error', /Incomplete|Unexpected/.test(err('2+')) && /Empty/.test(err('')));
  check('sci: fractional factorial rejected', /whole number/.test(err('3.5!')));
  check('sci: huge factorial rejected', /too large/.test(err('200!')));
  check('sci: arity checked', /expects/.test(err('sin(1,2)')) && /expects/.test(err('mod(1)')));
  check('sci: stray characters rejected', /Unexpected/.test(err('2 & 3')));
  check('sci: format plain and exponential', formatCalcNumber(0.1 + 0.2) === '0.3' && /e\+?13/.test(formatCalcNumber(1e13)) && formatCalcNumber(NaN) === 'Error');
}

{
  // Statistics: parsing, summary, quartiles, modes and regression.
  const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

  const parsed = parseStatsInput('12, 15 9\n22; 30');
  check('stats parse: mixed separators', JSON.stringify(parsed.numbers) === '[12,15,9,22,30]' && parsed.pairs === null);
  check('stats parse: junk collected', JSON.stringify(parseStatsInput('1 2 apples\n3 4').rejected) === '["apples"]');
  const pairParsed = parseStatsInput('1 2\n3 4\n5 6');
  check('stats parse: two-column rows become pairs', pairParsed.pairs.length === 3 && pairParsed.pairs[2][1] === 6);
  check('stats parse: single pair is not enough', parseStatsInput('1 2').pairs === null);
  check('stats parse: ragged rows stay values', parseStatsInput('1 2 3\n4 5 6').pairs === null);

  const s = statsSummary([1, 2, 3, 4]);
  check('stats: count and sum', s.n === 4 && s.sum === 10);
  check('stats: mean and median', s.mean === 2.5 && s.median === 2.5);
  check('stats: quartiles interpolated', s.q1 === 1.75 && s.q3 === 3.25 && s.iqr === 1.5);
  check('stats: population spread', near(s.variance, 1.25) && near(s.sd, Math.sqrt(1.25)));
  check('stats: sample spread', near(s.sampleVariance, 5 / 3) && near(s.sampleSd, Math.sqrt(5 / 3)));
  check('stats: range', s.min === 1 && s.max === 4 && s.range === 3);
  check('stats: no mode when all unique', s.modes.length === 0);
  const bimodal = statsSummary([1, 1, 2, 2, 3]);
  check('stats: tied modes listed', JSON.stringify(bimodal.modes) === '[1,2]', JSON.stringify(bimodal.modes));
  const one = statsSummary([7]);
  check('stats: single value', one.n === 1 && one.mean === 7 && one.sampleVariance === null && one.sd === 0);
  check('stats: empty input', statsSummary([]) === null && statsSummary(null) === null);
  check('stats: sum of squares', statsSummary([1, 2, 3]).sumSquares === 14);

  const line = linearRegression([[1, 2], [2, 4], [3, 6]]);
  check('regression: perfect positive line', near(line.slope, 2) && near(line.intercept, 0) && near(line.r, 1) && near(line.r2, 1));
  const down = linearRegression([[1, 6], [2, 4], [3, 2]]);
  check('regression: negative slope', near(down.slope, -2) && near(down.r, -1));
  const noisy = linearRegression([[1, 2.1], [2, 4.3], [3, 6.2], [4, 7.9], [5, 10.4], [6, 12.1]]);
  check('regression: noisy fit stays high', noisy.slope > 1.9 && noisy.slope < 2.1 && noisy.r > 0.99, JSON.stringify(noisy));
  check('regression: needs two points', linearRegression([[1, 2]]) === null && linearRegression([]) === null);
  check('regression: vertical data rejected', linearRegression([[2, 1], [2, 5]]) === null);
  check('regression: flat y gives r=0', near(linearRegression([[1, 3], [2, 3], [3, 3]]).r, 0));
}

{
  // Alarms: parsing, day summaries, next occurrence, one-shot dedupe.
  check('alarm: time parsed', JSON.stringify(parseAlarmTime('07:30')) === '{"h":7,"m":30,"minutes":450}');
  check('alarm: short hour parsed', parseAlarmTime('7:05').minutes === 425);
  check('alarm: invalid times rejected', parseAlarmTime('24:00') === null && parseAlarmTime('7:5') === null && parseAlarmTime('') === null && parseAlarmTime(null) === null);

  check('alarm: day summary defaults to once', alarmDaySummary([]) === 'Once');
  check('alarm: every day', alarmDaySummary([0, 1, 2, 3, 4, 5, 6]) === 'Every day');
  check('alarm: weekdays', alarmDaySummary([1, 2, 3, 4, 5]) === 'Weekdays');
  check('alarm: weekends', alarmDaySummary([0, 6]) === 'Weekends');
  check('alarm: named days', alarmDaySummary([5, 1, 3, 1]) === 'Mon, Wed, Fri', alarmDaySummary([5, 1, 3, 1]));
  check('alarm: bad day values filtered', alarmDaySummary([9, -1, 2, 'x']) === 'Tue');
  check('alarm: day label table', ALARM_DAY_LABELS.length === 7 && ALARM_DAY_LABELS[1] === 'Mon');

  // 11 Dec 2026 is a Friday.
  const friMorning = new Date(2026, 11, 11, 6, 0, 0);
  const friAfter = new Date(2026, 11, 11, 8, 0, 0);
  const once = { time: '07:30', days: [] };
  const todayNext = nextAlarmAt(once, friMorning);
  check('alarm: next is today when still ahead', todayNext.getDate() === 11 && todayNext.getHours() === 7 && todayNext.getMinutes() === 30, String(todayNext));
  const tomorrowNext = nextAlarmAt(once, friAfter);
  check('alarm: once rolls to tomorrow', tomorrowNext.getDate() === 12 && tomorrowNext.getDay() === 6, String(tomorrowNext));
  const weekday = { time: '07:30', days: [1, 2, 3, 4, 5] };
  const mondayNext = nextAlarmAt(weekday, friAfter);
  check('alarm: weekdays skip the weekend', mondayNext.getDate() === 14 && mondayNext.getDay() === 1, String(mondayNext));
  const sunday = { time: '09:15', days: [0] };
  const sundayNext = nextAlarmAt(sunday, friAfter);
  check('alarm: single day lands on Sunday', sundayNext.getDay() === 0 && sundayNext.getDate() === 13 && sundayNext.getMinutes() === 15, String(sundayNext));
  const exactly = nextAlarmAt(once, new Date(2026, 11, 11, 7, 30, 0));
  check('alarm: exactly now moves to next occurrence', exactly.getDate() === 12, String(exactly));
  check('alarm: malformed alarm has no next run', nextAlarmAt({ time: '99:99' }) === null && nextAlarmAt(null) === null);

  const at730 = new Date(2026, 11, 11, 7, 30, 20);
  const live = { time: '07:30', days: [], enabled: true, lastFired: null };
  check('alarm: due key at the right minute', alarmDueKey(live, at730) === '2026-12-11-07:30', String(alarmDueKey(live, at730)));
  check('alarm: not due a minute later', alarmDueKey(live, new Date(2026, 11, 11, 7, 31)) === null);
  check('alarm: fired key cannot ring twice', alarmDueKey({ ...live, lastFired: '2026-12-11-07:30' }, at730) === null);
  check('alarm: disabled never due', alarmDueKey({ ...live, enabled: false }, at730) === null);
  check('alarm: wrong weekday not due', alarmDueKey({ ...live, days: [1] }, at730) === null);
  check('alarm: matching weekday due', alarmDueKey({ ...live, days: [5] }, at730) === '2026-12-11-07:30');
  check('alarm: invalid time never due', alarmDueKey({ ...live, time: '25:00' }, at730) === null);
}

{
  // Everyday calculators: percentage, age, discount, tip, tax, BMI, loan, rent.
  const p = (v) => everydaySummary('percentage', v);
  check('everyday: percent of', p({ mode: 'of', a: 20, b: 75 }).primary === '15', JSON.stringify(p({ mode: 'of', a: 20, b: 75 })));
  check('everyday: is what percent', p({ mode: 'is', a: 25, b: 200 }).primary === '12.5%');
  check('everyday: percent change up', p({ mode: 'change', a: 80, b: 100 }).primary === '+25%');
  check('everyday: percent change down', p({ mode: 'change', a: 100, b: 80 }).primary === '-20%');
  check('everyday: percent divide by zero rejected', p({ mode: 'is', a: 5, b: 0 }).ok === false);
  check('everyday: percent change from zero rejected', p({ mode: 'change', a: 0, b: 5 }).ok === false);

  const age = everydaySummary('age', { dob: '2000-01-31', asOf: '2026-03-01' });
  check('everyday: age clamps month ends', age.ok && age.primary === '26 years, 1 month, 1 day', JSON.stringify(age));
  const leap = everydaySummary('age', { dob: '2000-02-29', asOf: '2026-02-28' });
  check('everyday: leap-day birthday by end of February', leap.ok && leap.primary === '26 years, 0 months, 0 days', JSON.stringify(leap));
  check('everyday: age rejects impossible date', everydaySummary('age', { dob: '2026-02-31', asOf: '2026-03-01' }).ok === false);
  check('everyday: age rejects reversed dates', everydaySummary('age', { dob: '2026-03-02', asOf: '2026-03-01' }).ok === false);
  check('everyday: age total days', age.rows.find((r) => r.label === 'Total days').value === '9,526');

  const disc = everydaySummary('discount', { price: 100, pct: 20 });
  check('everyday: discount final and saved', disc.ok && disc.primary === '80.00' && disc.rows[0].value === '20.00', JSON.stringify(disc));
  check('everyday: discount >100% rejected', everydaySummary('discount', { price: 100, pct: 120 }).ok === false);

  const tip = everydaySummary('tip', { bill: 50, pct: 15, people: 2 });
  check('everyday: tip split', tip.ok && tip.primary === '28.75' && tip.rows[1].value === '57.50', JSON.stringify(tip));
  check('everyday: tip zero people rejected', everydaySummary('tip', { bill: 50, pct: 15, people: 0 }).ok === false);
  const tbt = everydaySummary('tipbeforetax', { subtotal: 100, taxPct: 8, tipPct: 15, people: 2 });
  check('everyday: tip before tax uses subtotal', tbt.ok && tbt.rows[0].value === '15.00' && tbt.rows[2].value === '123.00' && tbt.primary === '61.50', JSON.stringify(tbt));

  const bmi = everydaySummary('bmi', { units: 'metric', weight: 70, height: 175 });
  check('everyday: BMI metric', bmi.ok && bmi.primary === '22.9' && bmi.rows[0].value === 'Healthy range', JSON.stringify(bmi));
  const bmiImp = everydaySummary('bmi', { units: 'imperial', weight: 154, height: 69 });
  check('everyday: BMI imperial', bmiImp.ok && bmiImp.primary === '22.7', JSON.stringify(bmiImp));
  check('everyday: BMI zero height rejected', everydaySummary('bmi', { units: 'metric', weight: 70, height: 0 }).ok === false);

  const loan = everydaySummary('loan', { principal: 10000, rate: 5, years: 5 });
  check('everyday: loan payment and interest', loan.ok && loan.primary === '188.71' && loan.rows[2].value === '1,322.74', JSON.stringify(loan));
  const zeroLoan = everydaySummary('loan', { principal: 1200, rate: 0, years: 1 });
  check('everyday: zero-interest loan', zeroLoan.ok && zeroLoan.primary === '100.00' && zeroLoan.rows[2].value === '0.00', JSON.stringify(zeroLoan));
  check('everyday: loan negative rate rejected', everydaySummary('loan', { principal: 100, rate: -1, years: 1 }).ok === false);

  const rent = everydaySummary('rent', { rent: 1500, used: 10, period: 30 });
  check('everyday: prorated rent 30-day', rent.ok && rent.primary === '500.00' && rent.rows[0].value === '50.00', JSON.stringify(rent));
  const rent31 = everydaySummary('rent', { rent: 1550, used: 10, period: 31 });
  check('everyday: prorated rent calendar month', rent31.ok && rent31.primary === '500.00', JSON.stringify(rent31));
  check('everyday: rent days over period rejected', everydaySummary('rent', { rent: 1500, used: 31, period: 30 }).ok === false);
  check('everyday: blank input rejected', everydaySummary('tip', { bill: '', pct: 10, people: 1 }).ok === false);
}

{
  // Word game pure logic + bundled word lists.
  check('word: constants', WORD_LENGTH === 5 && MAX_GUESSES === 6 && KEY_ROWS.length === 3);
  check('word: normalizeGuess strips junk and caps length', normalizeGuess(' Cranes!! ').slice(0, 5) === 'crane' && normalizeGuess('abcdefg') === 'abcde' && normalizeGuess(null) === '');
  check('word: guess set parsing', (() => { const s = buildWordSet('crane\n slate\twrong! CRANE abc'); return s.size === 2 && s.has('crane') && s.has('slate'); })());

  check('word: all green win', isWinningScore(scoreGuess('crane', 'crane')));
  const apple = scoreGuess('apple', 'ample');
  check('word: duplicate p green then absent', JSON.stringify(apple) === JSON.stringify(['correct', 'absent', 'correct', 'correct', 'correct']), JSON.stringify(apple));
  const geese = scoreGuess('geese', 'eerie');
  check('word: greens claimed before yellows', JSON.stringify(geese) === JSON.stringify(['absent', 'correct', 'present', 'absent', 'correct']), JSON.stringify(geese));
  const babes = scoreGuess('babes', 'abbey');
  check('word: repeated letter yellow + green', JSON.stringify(babes) === JSON.stringify(['present', 'present', 'correct', 'correct', 'absent']), JSON.stringify(babes));
  check('word: bad lengths score absent', scoreGuess('abc', 'abcde').every((s) => s === 'absent') && scoreGuess('crane', 'cran').every((s) => s === 'absent'));

  let keys = mergeKeyStates({ e: 'absent', a: 'present' }, 'geese', geese);
  check('word: keyboard state upgrades only upward', keys.e === 'correct' && keys.a === 'present' && keys.g === 'absent' && keys.s === 'absent', JSON.stringify(keys));
  const kept = mergeKeyStates({ a: 'correct', b: 'absent' }, 'apple', ['absent', 'absent', 'present', 'correct', 'absent']);
  check('word: keyboard state keeps stronger old state', kept.a === 'correct' && kept.b === 'absent' && kept.p === 'present' && kept.l === 'correct', JSON.stringify(kept));
  const fullKeys = letterStatesFromGuesses(['crane', 'apple'], 'ample');
  check('word: letter states across guesses', fullKeys.a === 'correct' && fullKeys.p === 'correct' && fullKeys.r === 'absent', JSON.stringify(fullKeys));

  check('word: status playing', gameStatus([], 'crane') === 'playing' && gameStatus(['abcde'], 'crane') === 'playing');
  check('word: status won', gameStatus(['crane'], 'crane') === 'won');
  check('word: status lost after 6', gameStatus(['abide', 'abide', 'abide', 'abide', 'abide', 'abide'], 'crane') === 'lost');
  check('word: day key uses UTC', dayKeyOf(new Date(Date.UTC(2026, 11, 17, 23, 59))) === '2026-12-17');
  check('word: day number parsing', dayNumberFromKey('1970-01-01') === 0 && dayNumberFromKey('2026-12-17') === dayNumberFromKey('2026-12-17') && dayNumberFromKey('1970-01-02') === 1);
  check('word: invalid day keys rejected', dayNumberFromKey('2026-02-31') === null && dayNumberFromKey('nope') === null && dayNumberFromKey('2026-13-01') === null);

  const i1 = dailyWordIndex('2026-12-17', 606), i2 = dailyWordIndex('2026-12-17', 606);
  check('word: daily index deterministic and bounded', i1 === i2 && i1 >= 0 && i1 < 606);
  const keysSet = new Set(); for (let d = 1; d <= 60; d++) keysSet.add(dailyWordIndex(`2026-01-${String(d).padStart(2, '0')}`, 606));
  check('word: daily index varies across days', keysSet.size >= 25, String(keysSet.size));

  const list = ['crane', 'slate', 'apple', 'zebra'];
  check('word: daily answer follows index', pickPuzzleAnswer({ mode: 'daily', dayKey: '2026-12-17', answers: list }) === list[dailyWordIndex('2026-12-17', list.length)]);
  check('word: unlimited avoids repeating previous', pickPuzzleAnswer({ mode: 'unlimited', answers: list, previous: 'crane', rng: () => 0 }) === 'slate');
  check('word: unlimited rng upper edge safe', pickPuzzleAnswer({ mode: 'unlimited', answers: list, rng: () => 1 }) === 'zebra');
  check('word: empty answer pool is safe', pickPuzzleAnswer({ mode: 'daily', dayKey: '2026-12-17', answers: [] }) === '');

  let stats = emptyStats();
  stats = updateStats(stats, { won: true, guessCount: 3 });
  stats = updateStats(stats, { won: true, guessCount: 5 });
  check('word: stats wins and streak', stats.played === 2 && stats.wins === 2 && stats.currentStreak === 2 && stats.maxStreak === 2 && stats.distribution[3] === 1 && stats.distribution[5] === 1, JSON.stringify(stats));
  stats = updateStats(stats, { won: false, guessCount: 6 });
  check('word: stats loss resets streak', stats.played === 3 && stats.wins === 2 && stats.currentStreak === 0 && stats.maxStreak === 2);
  stats = updateStats(stats, { won: true, guessCount: 1 });
  check('word: stats streak rebuilds below max', stats.currentStreak === 1 && stats.maxStreak === 2 && stats.distribution[1] === 1);
  check('word: stats sanitize junk', (() => { const s = sanitizeStats({ played: 3, wins: 9, currentStreak: -2, maxStreak: 'x', distribution: { 2: 2, 9: 5 } }); return s.played === 3 && s.wins === 3 && s.currentStreak === 0 && s.maxStreak === 0 && s.distribution[2] === 2 && s.distribution[6] === 0; })(), JSON.stringify(sanitizeStats({ played: 3, wins: 9, currentStreak: -2, maxStreak: 'x', distribution: { 2: 2, 9: 5 } })));

  check('word: hint picks first unrevealed position', hintPosition('crane', []) === 0 && hintPosition('crane', ['crane']) === null);
  check('word: hint skips green positions', hintPosition('crane', ['catty']) === 1, String(hintPosition('crane', ['catty'])));
  check('word: hint mask', hintMask('crane', 1) === '_ R _ _ _');

  const share = buildShareText({ dayKey: '2026-12-17', guesses: ['crane', 'slate'], answer: 'slate' });
  check('word: share text header + rows', share.split('\n').length === 3 && share.split('\n')[0].includes('2026-12-17') && share.split('\n')[0].includes('2/6'));
  check('word: share text leaks no letters', !/[a-zA-Z]/.test(share.split('\n').slice(1).join('')) && share.includes('🟩') && share.includes('🟨') === false);
  const shareLost = buildShareText({ guesses: ['crane'], answer: 'slate', hint: true });
  check('word: share text lost + hint', shareLost.split('\n')[0].includes('Practice') && shareLost.split('\n')[0].includes('X/6') && shareLost.split('\n')[0].includes('hint'));

  const dict = buildWordSet(WORD_GAME_WORDS);
  const answers = ANSWER_WORDS.split(/\s+/).filter(Boolean);
  check('word: bundled dictionary size', dict.size > 15000 && dict.size < 17000, String(dict.size));
  check('word: answer pool size', answers.length > 500 && new Set(answers).size === answers.length, String(answers.length));
  check('word: every answer is a valid guess', answers.every((w) => dict.has(w)));
  check('word: every answer is clean 5 letters', answers.every((w) => /^[a-z]{5}$/.test(w)));
}

console.log(`${pass} checks passed, ${fails.length} failed`);
if (fails.length) {
  console.log('FAILURES:\n- ' + fails.join('\n- '));
  process.exit(1);
}
