/**
 * Node checks for the Daily tools pure logic (src/daily/daily.js).
 * Timers/clocks tick in the browser - covered by headless E2E.
 * Run: node scripts/test-daily.mjs
 */

import {
  formatHMS, monthGrid, MONTHS, worldClock, WORLD_CITIES, CLOCK_CITIES,
  validTimeZone, localZone, prettyZone, canonicalZone, zoneMeta,
  listZones, formatOffset, zoneOffset, zoneClock, searchZones,
  distanceKm, nearestZone, mapPoint, lonLatFromMap, subsolarPoint, nightPath,
  clampMapView, zoomMapView, panMapView,
  wmoText, geoUrl, forecastUrl, createCalc,
  CURRENCIES, ratesUrl, getRatesCached, convertMoney,
  RATE_SOURCES, normalizeRates, rateSourceLabel,
} from '../src/daily/daily.js';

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

console.log(`${pass} checks passed, ${fails.length} failed`);
if (fails.length) {
  console.log('FAILURES:\n- ' + fails.join('\n- '));
  process.exit(1);
}
