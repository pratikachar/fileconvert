/**
 * Daily tools - pure logic (no DOM), Node-testable. Clock, stopwatch/timer
 * formatting, calendar grids, and the free Open-Meteo weather calls
 * (no API key, CORS-open; needs network, so failures stay honest).
 */

/* ---------------- formatting ---------------- */

/** ms -> "M:SS.d" (stopwatch) or "H:MM:SS" when over an hour. */
export function formatHMS(ms) {
  const t = Math.max(0, ms);
  const d = Math.floor((t % 1000) / 100);
  const s = Math.floor(t / 1000) % 60;
  const m = Math.floor(t / 60000) % 60;
  const h = Math.floor(t / 3600000);
  const pad = (n) => String(n).padStart(2, '0');
  if (h > 0) return `${h}:${pad(m)}:${pad(s)}`;
  return `${m}:${pad(s)}.${d}`;
}

/* ---------------- calendar (Monday-start grids) ---------------- */

export const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/**
 * Month grid, weeks start Monday. Returns
 * { year, month, weeks: [[day|null x 7], ...] }.
 */
export function monthGrid(year, month) {
  const first = new Date(year, month, 1);
  const offset = (first.getDay() + 6) % 7; // Monday = 0
  const days = new Date(year, month + 1, 0).getDate();
  const weeks = [];
  let day = 1 - offset;
  while (day <= days) {
    const week = [];
    for (let i = 0; i < 7; i++, day++) week.push(day >= 1 && day <= days ? day : null);
    weeks.push(week);
  }
  return { year, month, weeks };
}

/* Weekday names in JS getDay() order (0 = Sunday). */
export const WEEKDAYS = [
  'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday',
];

export const CALENDAR_MIN_YEAR = 100;
export const CALENDAR_MAX_YEAR = 9999;

/** Keep a year inside the range Date can handle without 1900-wrapping. */
export function clampDateYear(year) {
  const n = Math.trunc(Number(year));
  if (!Number.isFinite(n)) return new Date().getFullYear();
  return Math.min(CALENDAR_MAX_YEAR, Math.max(CALENDAR_MIN_YEAR, n));
}

/** ISO-8601 week number and its week-year (weeks start Monday). */
export function isoWeek(year, month, day) {
  const d = new Date(Date.UTC(year, month, day));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const weekYear = d.getUTCFullYear();
  const yearStart = Date.UTC(weekYear, 0, 1);
  return {
    week: Math.ceil(((d.getTime() - yearStart) / 86400000 + 1) / 7),
    year: weekYear,
  };
}

/**
 * Everything the calendar shows about one day: weekday, ISO week, position in
 * the year, month length, leap status and the distance from today. Pure (the
 * only input that defaults to "now" is `today`), so the UI and tests agree.
 */
export function dateFacts(year, month, day, today = new Date()) {
  const y = clampDateYear(year);
  const m = Math.min(11, Math.max(0, Math.trunc(Number(month)) || 0));
  const monthDays = new Date(y, m + 1, 0).getDate();
  const d = Math.min(monthDays, Math.max(1, Math.trunc(Number(day)) || 1));
  const leap = new Date(y, 2, 0).getDate() === 29;
  const daysInYear = leap ? 366 : 365;
  const dayOfYear = Math.round((Date.UTC(y, m, d) - Date.UTC(y, 0, 1)) / 86400000) + 1;
  const iso = isoWeek(y, m, d);
  const wd = new Date(y, m, d).getDay();
  const dayDiff = Math.round(
    (Date.UTC(y, m, d) - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / 86400000
  );
  return {
    year: y, month: m, day: d,
    weekday: WEEKDAYS[wd],
    weekdayShort: WEEKDAYS[wd].slice(0, 3),
    isoWeek: iso.week,
    isoWeekYear: iso.year,
    dayOfYear,
    daysInYear,
    daysInMonth: monthDays,
    leap,
    dayDiff,
  };
}

/* ---------------- alarms (pure scheduling) ---------------- */

export const ALARM_DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "07:30" -> { h: 7, m: 30, minutes: 450 }; null when malformed. */
export function parseAlarmTime(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value == null ? '' : value).trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h > 23 || m > 59) return null;
  return { h, m, minutes: h * 60 + m };
}

function alarmDays(days) {
  return [...new Set((Array.isArray(days) ? days : [])
    .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b);
}

/** "Once", "Every day", "Weekdays", "Weekends" or "Mon, Wed, Fri". */
export function alarmDaySummary(days) {
  const set = alarmDays(days);
  if (!set.length) return 'Once';
  if (set.length === 7) return 'Every day';
  if (set.length === 5 && set.every((d) => d >= 1 && d <= 5)) return 'Weekdays';
  if (set.length === 2 && set[0] === 0 && set[1] === 6) return 'Weekends';
  return set.map((d) => ALARM_DAY_LABELS[d]).join(', ');
}

/** Next local Date this alarm should ring, or null. */
export function nextAlarmAt(alarm, from = new Date()) {
  const t = parseAlarmTime(alarm && alarm.time);
  if (!t) return null;
  const days = alarmDays(alarm.days);
  for (let i = 0; i <= 7; i++) {
    const cand = new Date(
      from.getFullYear(), from.getMonth(), from.getDate() + i,
      t.h, t.m, 0, 0,
    );
    if (cand.getTime() <= from.getTime()) continue;
    if (!days.length || days.includes(cand.getDay())) return cand;
  }
  return null;
}

/**
 * Key for the exact minute the alarm is due, or null. The key is stored as
 * `lastFired`, which is what stops the 5-second scheduler from ringing twice
 * in the same minute.
 */
export function alarmDueKey(alarm, now = new Date()) {
  if (!alarm || alarm.enabled === false) return null;
  const t = parseAlarmTime(alarm.time);
  if (!t) return null;
  if (now.getHours() !== t.h || now.getMinutes() !== t.m) return null;
  const days = alarmDays(alarm.days);
  if (days.length && !days.includes(now.getDay())) return null;
  const pad = (n) => String(n).padStart(2, '0');
  const key = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(t.h)}:${pad(t.m)}`;
  return key === alarm.lastFired ? null : key;
}

/* ---------------- world clock (built-in Intl + bundled city list) ---------------- */

/* [city, country, IANA zone, lat, lon] - major cities only; clicking the map
 * snaps to the nearest one, and the IANA list still covers every zone. */
const CITY_ROWS = [
  ['Honolulu', 'United States', 'Pacific/Honolulu', 21.31, -157.86],
  ['Anchorage', 'United States', 'America/Anchorage', 61.22, -149.90],
  ['Vancouver', 'Canada', 'America/Vancouver', 49.28, -123.12],
  ['Seattle', 'United States', 'America/Los_Angeles', 47.61, -122.33],
  ['San Francisco', 'United States', 'America/Los_Angeles', 37.77, -122.42],
  ['Los Angeles', 'United States', 'America/Los_Angeles', 34.05, -118.24],
  ['Las Vegas', 'United States', 'America/Los_Angeles', 36.17, -115.14],
  ['Phoenix', 'United States', 'America/Phoenix', 33.45, -112.07],
  ['Denver', 'United States', 'America/Denver', 39.74, -104.99],
  ['Edmonton', 'Canada', 'America/Edmonton', 53.55, -113.49],
  ['Winnipeg', 'Canada', 'America/Winnipeg', 49.90, -97.14],
  ['Dallas', 'United States', 'America/Chicago', 32.78, -96.80],
  ['Houston', 'United States', 'America/Chicago', 29.76, -95.37],
  ['Chicago', 'United States', 'America/Chicago', 41.88, -87.63],
  ['Mexico City', 'Mexico', 'America/Mexico_City', 19.43, -99.13],
  ['Guatemala City', 'Guatemala', 'America/Guatemala', 14.63, -90.51],
  ['Cancun', 'Mexico', 'America/Cancun', 21.16, -86.85],
  ['Atlanta', 'United States', 'America/New_York', 33.75, -84.39],
  ['Miami', 'United States', 'America/New_York', 25.76, -80.19],
  ['Toronto', 'Canada', 'America/Toronto', 43.65, -79.38],
  ['Montreal', 'Canada', 'America/Toronto', 45.50, -73.57],
  ['Boston', 'United States', 'America/New_York', 42.36, -71.06],
  ['New York', 'United States', 'America/New_York', 40.71, -74.01],
  ['Washington', 'United States', 'America/New_York', 38.91, -77.04],
  ['Havana', 'Cuba', 'America/Havana', 23.11, -82.37],
  ['Panama City', 'Panama', 'America/Panama', 8.98, -79.52],
  ['Lima', 'Peru', 'America/Lima', -12.05, -77.04],
  ['Bogota', 'Colombia', 'America/Bogota', 4.71, -74.07],
  ['Quito', 'Ecuador', 'America/Guayaquil', -0.18, -78.47],
  ['San Jose', 'Costa Rica', 'America/Costa_Rica', 9.93, -84.08],
  ['Caracas', 'Venezuela', 'America/Caracas', 10.48, -66.90],
  ['Santiago', 'Chile', 'America/Santiago', -33.45, -70.67],
  ['Buenos Aires', 'Argentina', 'America/Argentina/Buenos_Aires', -34.60, -58.38],
  ['Montevideo', 'Uruguay', 'America/Montevideo', -34.90, -56.16],
  ['Asuncion', 'Paraguay', 'America/Asuncion', -25.26, -57.58],
  ['La Paz', 'Bolivia', 'America/La_Paz', -16.50, -68.15],
  ['Sao Paulo', 'Brazil', 'America/Sao_Paulo', -23.55, -46.63],
  ['Rio de Janeiro', 'Brazil', 'America/Sao_Paulo', -22.91, -43.17],
  ['St. Johns', 'Canada', 'America/St_Johns', 47.56, -52.71],
  ['Nuuk', 'Greenland', 'America/Nuuk', 64.18, -51.72],
  ['Reykjavik', 'Iceland', 'Atlantic/Reykjavik', 64.15, -21.94],
  ['Dublin', 'Ireland', 'Europe/Dublin', 53.35, -6.26],
  ['Lisbon', 'Portugal', 'Europe/Lisbon', 38.72, -9.14],
  ['London', 'United Kingdom', 'Europe/London', 51.51, -0.13],
  ['Madrid', 'Spain', 'Europe/Madrid', 40.42, -3.70],
  ['Barcelona', 'Spain', 'Europe/Madrid', 41.39, 2.17],
  ['Paris', 'France', 'Europe/Paris', 48.86, 2.35],
  ['Brussels', 'Belgium', 'Europe/Brussels', 50.85, 4.35],
  ['Amsterdam', 'Netherlands', 'Europe/Amsterdam', 52.37, 4.90],
  ['Zurich', 'Switzerland', 'Europe/Zurich', 47.38, 8.54],
  ['Milan', 'Italy', 'Europe/Rome', 45.46, 9.19],
  ['Rome', 'Italy', 'Europe/Rome', 41.90, 12.50],
  ['Berlin', 'Germany', 'Europe/Berlin', 52.52, 13.41],
  ['Munich', 'Germany', 'Europe/Berlin', 48.14, 11.58],
  ['Prague', 'Czechia', 'Europe/Prague', 50.08, 14.44],
  ['Vienna', 'Austria', 'Europe/Vienna', 48.21, 16.37],
  ['Zagreb', 'Croatia', 'Europe/Zagreb', 45.81, 15.98],
  ['Budapest', 'Hungary', 'Europe/Budapest', 47.50, 19.04],
  ['Warsaw', 'Poland', 'Europe/Warsaw', 52.23, 21.01],
  ['Copenhagen', 'Denmark', 'Europe/Copenhagen', 55.68, 12.57],
  ['Oslo', 'Norway', 'Europe/Oslo', 59.91, 10.75],
  ['Stockholm', 'Sweden', 'Europe/Stockholm', 59.33, 18.07],
  ['Helsinki', 'Finland', 'Europe/Helsinki', 60.17, 24.94],
  ['Tallinn', 'Estonia', 'Europe/Tallinn', 59.44, 24.75],
  ['Riga', 'Latvia', 'Europe/Riga', 56.95, 24.11],
  ['Vilnius', 'Lithuania', 'Europe/Vilnius', 54.69, 25.28],
  ['Kyiv', 'Ukraine', 'Europe/Kyiv', 50.45, 30.52],
  ['Bucharest', 'Romania', 'Europe/Bucharest', 44.43, 26.10],
  ['Sofia', 'Bulgaria', 'Europe/Sofia', 42.70, 23.32],
  ['Belgrade', 'Serbia', 'Europe/Belgrade', 44.79, 20.45],
  ['Athens', 'Greece', 'Europe/Athens', 37.98, 23.73],
  ['Istanbul', 'Turkey', 'Europe/Istanbul', 41.01, 28.98],
  ['Minsk', 'Belarus', 'Europe/Minsk', 53.90, 27.57],
  ['Moscow', 'Russia', 'Europe/Moscow', 55.76, 37.62],
  ['Chisinau', 'Moldova', 'Europe/Chisinau', 47.01, 28.86],
  ['Tbilisi', 'Georgia', 'Asia/Tbilisi', 41.72, 44.79],
  ['Yerevan', 'Armenia', 'Asia/Yerevan', 40.18, 44.51],
  ['Baku', 'Azerbaijan', 'Asia/Baku', 40.41, 49.87],
  ['Jerusalem', 'Israel', 'Asia/Jerusalem', 31.77, 35.21],
  ['Tel Aviv', 'Israel', 'Asia/Jerusalem', 32.09, 34.78],
  ['Beirut', 'Lebanon', 'Asia/Beirut', 33.89, 35.50],
  ['Amman', 'Jordan', 'Asia/Amman', 31.95, 35.93],
  ['Damascus', 'Syria', 'Asia/Damascus', 33.51, 36.29],
  ['Baghdad', 'Iraq', 'Asia/Baghdad', 33.31, 44.37],
  ['Kuwait City', 'Kuwait', 'Asia/Kuwait', 29.38, 47.99],
  ['Riyadh', 'Saudi Arabia', 'Asia/Riyadh', 24.71, 46.68],
  ['Jeddah', 'Saudi Arabia', 'Asia/Riyadh', 21.49, 39.19],
  ['Doha', 'Qatar', 'Asia/Qatar', 25.29, 51.53],
  ['Dubai', 'United Arab Emirates', 'Asia/Dubai', 25.20, 55.27],
  ['Abu Dhabi', 'United Arab Emirates', 'Asia/Dubai', 24.45, 54.38],
  ['Muscat', 'Oman', 'Asia/Muscat', 23.59, 58.41],
  ['Tehran', 'Iran', 'Asia/Tehran', 35.69, 51.39],
  ['Kabul', 'Afghanistan', 'Asia/Kabul', 34.56, 69.21],
  ['Karachi', 'Pakistan', 'Asia/Karachi', 24.86, 67.01],
  ['Lahore', 'Pakistan', 'Asia/Karachi', 31.55, 74.34],
  ['Islamabad', 'Pakistan', 'Asia/Karachi', 33.69, 73.06],
  ['Ahmedabad', 'India', 'Asia/Kolkata', 23.02, 72.57],
  ['Mumbai', 'India', 'Asia/Kolkata', 19.08, 72.88],
  ['Pune', 'India', 'Asia/Kolkata', 18.52, 73.86],
  ['New Delhi', 'India', 'Asia/Kolkata', 28.61, 77.21],
  ['Jaipur', 'India', 'Asia/Kolkata', 26.91, 75.79],
  ['Hyderabad', 'India', 'Asia/Kolkata', 17.39, 78.49],
  ['Bengaluru', 'India', 'Asia/Kolkata', 12.97, 77.59],
  ['Chennai', 'India', 'Asia/Kolkata', 13.08, 80.27],
  ['Kolkata', 'India', 'Asia/Kolkata', 22.57, 88.36],
  ['Kathmandu', 'Nepal', 'Asia/Kathmandu', 27.72, 85.32],
  ['Thimphu', 'Bhutan', 'Asia/Thimphu', 27.47, 89.64],
  ['Dhaka', 'Bangladesh', 'Asia/Dhaka', 23.81, 90.41],
  ['Colombo', 'Sri Lanka', 'Asia/Colombo', 6.93, 79.86],
  ['Yangon', 'Myanmar', 'Asia/Yangon', 16.87, 96.20],
  ['Bangkok', 'Thailand', 'Asia/Bangkok', 13.76, 100.50],
  ['Hanoi', 'Vietnam', 'Asia/Ho_Chi_Minh', 21.03, 105.85],
  ['Ho Chi Minh City', 'Vietnam', 'Asia/Ho_Chi_Minh', 10.82, 106.63],
  ['Phnom Penh', 'Cambodia', 'Asia/Phnom_Penh', 11.56, 104.92],
  ['Vientiane', 'Laos', 'Asia/Vientiane', 17.98, 102.63],
  ['Kuala Lumpur', 'Malaysia', 'Asia/Kuala_Lumpur', 3.14, 101.69],
  ['Singapore', 'Singapore', 'Asia/Singapore', 1.35, 103.82],
  ['Jakarta', 'Indonesia', 'Asia/Jakarta', -6.21, 106.85],
  ['Denpasar', 'Indonesia', 'Asia/Makassar', -8.65, 115.22],
  ['Manila', 'Philippines', 'Asia/Manila', 14.60, 120.98],
  ['Hong Kong', 'Hong Kong', 'Asia/Hong_Kong', 22.32, 114.17],
  ['Macau', 'Macau', 'Asia/Macau', 22.20, 113.54],
  ['Taipei', 'Taiwan', 'Asia/Taipei', 25.03, 121.57],
  ['Shenzhen', 'China', 'Asia/Shanghai', 22.54, 114.06],
  ['Guangzhou', 'China', 'Asia/Shanghai', 23.13, 113.26],
  ['Shanghai', 'China', 'Asia/Shanghai', 31.23, 121.47],
  ['Beijing', 'China', 'Asia/Shanghai', 39.90, 116.41],
  ['Chengdu', 'China', 'Asia/Shanghai', 30.57, 104.07],
  ['Urumqi', 'China', 'Asia/Urumqi', 43.83, 87.62],
  ['Seoul', 'South Korea', 'Asia/Seoul', 37.57, 126.98],
  ['Busan', 'South Korea', 'Asia/Seoul', 35.18, 129.08],
  ['Osaka', 'Japan', 'Asia/Tokyo', 34.69, 135.50],
  ['Tokyo', 'Japan', 'Asia/Tokyo', 35.68, 139.69],
  ['Sapporo', 'Japan', 'Asia/Tokyo', 43.06, 141.35],
  ['Ulaanbaatar', 'Mongolia', 'Asia/Ulaanbaatar', 47.89, 106.91],
  ['Almaty', 'Kazakhstan', 'Asia/Almaty', 43.24, 76.89],
  ['Astana', 'Kazakhstan', 'Asia/Almaty', 51.17, 71.45],
  ['Bishkek', 'Kyrgyzstan', 'Asia/Bishkek', 42.87, 74.59],
  ['Tashkent', 'Uzbekistan', 'Asia/Tashkent', 41.30, 69.24],
  ['Dushanbe', 'Tajikistan', 'Asia/Dushanbe', 38.56, 68.77],
  ['Ashgabat', 'Turkmenistan', 'Asia/Ashgabat', 37.96, 58.33],
  ['Yekaterinburg', 'Russia', 'Asia/Yekaterinburg', 56.84, 60.61],
  ['Novosibirsk', 'Russia', 'Asia/Novosibirsk', 55.01, 82.93],
  ['Irkutsk', 'Russia', 'Asia/Irkutsk', 52.29, 104.28],
  ['Yakutsk', 'Russia', 'Asia/Yakutsk', 62.03, 129.68],
  ['Vladivostok', 'Russia', 'Asia/Vladivostok', 43.12, 131.89],
  ['Magadan', 'Russia', 'Asia/Magadan', 59.56, 150.80],
  ['Petropavlovsk', 'Russia', 'Asia/Kamchatka', 53.02, 158.65],
  ['Cairo', 'Egypt', 'Africa/Cairo', 30.04, 31.24],
  ['Casablanca', 'Morocco', 'Africa/Casablanca', 33.57, -7.59],
  ['Marrakesh', 'Morocco', 'Africa/Casablanca', 31.63, -7.99],
  ['Algiers', 'Algeria', 'Africa/Algiers', 36.75, 3.06],
  ['Tunis', 'Tunisia', 'Africa/Tunis', 36.81, 10.18],
  ['Tripoli', 'Libya', 'Africa/Tripoli', 32.89, 13.19],
  ['Dakar', 'Senegal', 'Africa/Dakar', 14.72, -17.47],
  ['Accra', 'Ghana', 'Africa/Accra', 5.60, -0.19],
  ['Lagos', 'Nigeria', 'Africa/Lagos', 6.52, 3.38],
  ['Abuja', 'Nigeria', 'Africa/Lagos', 9.06, 7.49],
  ['Kinshasa', 'DR Congo', 'Africa/Kinshasa', -4.44, 15.27],
  ['Luanda', 'Angola', 'Africa/Luanda', -8.84, 13.23],
  ['Khartoum', 'Sudan', 'Africa/Khartoum', 15.50, 32.56],
  ['Addis Ababa', 'Ethiopia', 'Africa/Addis_Ababa', 9.03, 38.74],
  ['Kampala', 'Uganda', 'Africa/Kampala', 0.35, 32.58],
  ['Nairobi', 'Kenya', 'Africa/Nairobi', -1.29, 36.82],
  ['Kigali', 'Rwanda', 'Africa/Kigali', -1.94, 30.06],
  ['Dar es Salaam', 'Tanzania', 'Africa/Dar_es_Salaam', -6.79, 39.21],
  ['Harare', 'Zimbabwe', 'Africa/Harare', -17.83, 31.05],
  ['Lusaka', 'Zambia', 'Africa/Lusaka', -15.39, 28.32],
  ['Maputo', 'Mozambique', 'Africa/Maputo', -25.97, 32.57],
  ['Johannesburg', 'South Africa', 'Africa/Johannesburg', -26.20, 28.05],
  ['Durban', 'South Africa', 'Africa/Johannesburg', -29.86, 31.02],
  ['Cape Town', 'South Africa', 'Africa/Johannesburg', -33.92, 18.42],
  ['Antananarivo', 'Madagascar', 'Indian/Antananarivo', -18.88, 47.51],
  ['Perth', 'Australia', 'Australia/Perth', -31.95, 115.86],
  ['Darwin', 'Australia', 'Australia/Darwin', -12.46, 130.84],
  ['Adelaide', 'Australia', 'Australia/Adelaide', -34.93, 138.60],
  ['Melbourne', 'Australia', 'Australia/Melbourne', -37.81, 144.96],
  ['Hobart', 'Australia', 'Australia/Hobart', -42.88, 147.33],
  ['Sydney', 'Australia', 'Australia/Sydney', -33.87, 151.21],
  ['Brisbane', 'Australia', 'Australia/Brisbane', -27.47, 153.03],
  ['Port Moresby', 'Papua New Guinea', 'Pacific/Port_Moresby', -9.44, 147.18],
  ['Noumea', 'New Caledonia', 'Pacific/Noumea', -22.28, 166.46],
  ['Auckland', 'New Zealand', 'Pacific/Auckland', -36.85, 174.76],
  ['Wellington', 'New Zealand', 'Pacific/Auckland', -41.29, 174.78],
  ['Christchurch', 'New Zealand', 'Pacific/Auckland', -43.53, 172.64],
  ['Suva', 'Fiji', 'Pacific/Fiji', -18.14, 178.44],
  ['Hagatna', 'Guam', 'Pacific/Guam', 13.48, 144.75],
  ['Papeete', 'French Polynesia', 'Pacific/Tahiti', -17.54, -149.57],
  ['Apia', 'Samoa', 'Pacific/Apia', -13.83, -171.76],
  ['Nukualofa', 'Tonga', 'Pacific/Tongatapu', -21.14, -175.20],
];

export const CLOCK_CITIES = Object.freeze(CITY_ROWS.map(([city, country, tz, lat, lon]) =>
  Object.freeze({ city, country, tz, lat, lon })));

/* Kept for the classic list view and older tests. */
export const WORLD_CITIES = [
  { city: 'Local', tz: null },
  { city: 'New York', tz: 'America/New_York' },
  { city: 'London', tz: 'Europe/London' },
  { city: 'Dubai', tz: 'Asia/Dubai' },
  { city: 'Mumbai', tz: 'Asia/Kolkata' },
  { city: 'Singapore', tz: 'Asia/Singapore' },
  { city: 'Tokyo', tz: 'Asia/Tokyo' },
];

const zoneMetaByTz = new Map();
for (const c of CLOCK_CITIES) if (!zoneMetaByTz.has(c.tz)) zoneMetaByTz.set(c.tz, c);

/* The first listed city is not always the best label for a zone (Milan before
 * Rome, Shenzhen before Shanghai); pin the major city explicitly. */
const PRIMARY_ZONE_CITY = {
  'Asia/Kolkata': 'New Delhi',
  'America/New_York': 'New York',
  'America/Chicago': 'Chicago',
  'America/Los_Angeles': 'Los Angeles',
  'Asia/Shanghai': 'Shanghai',
  'Asia/Tokyo': 'Tokyo',
  'Europe/Rome': 'Rome',
};
for (const [tz, city] of Object.entries(PRIMARY_ZONE_CITY)) {
  const hit = CLOCK_CITIES.find((c) => c.tz === tz && c.city === city);
  if (hit) zoneMetaByTz.set(tz, hit);
}

const VALID_ZONE_CACHE = new Map();

/** True when Intl accepts this IANA zone id. */
export function validTimeZone(tz) {
  if (!tz) return false;
  if (VALID_ZONE_CACHE.has(tz)) return VALID_ZONE_CACHE.get(tz);
  let ok = true;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); } catch { ok = false; }
  VALID_ZONE_CACHE.set(tz, ok);
  return ok;
}

/** The browser's own IANA zone (falls back to UTC). */
export function localZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

/** "America/Argentina/Buenos_Aires" -> "Buenos Aires". */
export function prettyZone(tz) {
  const parts = String(tz || '').split('/');
  return (parts[parts.length - 1] || String(tz || '')).replace(/_/g, ' ');
}

/** Friendly city/country for a zone, from the bundled list when possible. */
/* Old IANA spellings engines still report (e.g. Asia/Calcutta on Windows). */
const ZONE_ALIASES = {
  'Asia/Calcutta': 'Asia/Kolkata',
  'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Asia/Rangoon': 'Asia/Yangon',
  'Asia/Katmandu': 'Asia/Kathmandu',
  'Asia/Thimbu': 'Asia/Thimphu',
  'Asia/Dacca': 'Asia/Dhaka',
  'Asia/Macao': 'Asia/Macau',
  'Asia/Chongqing': 'Asia/Shanghai',
  'Asia/Harbin': 'Asia/Shanghai',
  'Asia/Ulan_Bator': 'Asia/Ulaanbaatar',
  'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
  'America/Godthab': 'America/Nuuk',
  'America/Atka': 'America/Adak',
  'Europe/Kiev': 'Europe/Kyiv',
  'Atlantic/Faeroe': 'Atlantic/Faroe',
};

/** Map obsolete IANA ids onto the spelling used by the bundled city list. */
export function canonicalZone(tz) {
  return ZONE_ALIASES[tz] || tz;
}

/** Friendly city/country for a zone, from the bundled list when possible. */
export function zoneMeta(tz) {
  const canonical = canonicalZone(tz);
  const hit = zoneMetaByTz.get(canonical);
  if (hit) return { tz, city: hit.city, country: hit.country, lat: hit.lat, lon: hit.lon };
  return { tz, city: prettyZone(tz), country: '', lat: null, lon: null };
}

let zoneListCache = null;

/** Every IANA zone the engine knows, plus the bundled city zones. */
export function listZones() {
  if (zoneListCache) return zoneListCache;
  const set = new Set();
  try {
    if (typeof Intl.supportedValuesOf === 'function') {
      for (const z of Intl.supportedValuesOf('timeZone')) set.add(z);
    }
  } catch { /* older engine - city zones below still work */ }
  for (const c of CLOCK_CITIES) set.add(c.tz);
  set.add(localZone());
  zoneListCache = [...set].sort((a, b) => a.localeCompare(b));
  return zoneListCache;
}

/** "UTC+05:30", "UTC-04:00", "UTC". */
export function formatOffset(minutes) {
  const m = Math.round(Number(minutes) || 0);
  if (!m) return 'UTC';
  const sign = m < 0 ? '-' : '+';
  const abs = Math.abs(m);
  return `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

/* Slow but exact: format the wall clock in `tz`, read it back as UTC. */
function offsetFromParts(tz, now) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(now);
    const p = {};
    for (const part of parts) p[part.type] = part.value;
    const hour = Number(p.hour) % 24;
    const wall = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), hour, Number(p.minute), Number(p.second));
    return Math.round((wall - Math.floor(now.getTime() / 1000) * 1000) / 60000);
  } catch {
    return 0;
  }
}

/** Current UTC offset of a zone (DST aware), with a fixed label. */
export function zoneOffset(tz, now = new Date()) {
  let minutes = null;
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(now);
    const name = (parts.find((p) => p.type === 'timeZoneName') || {}).value || '';
    const hit = /^GMT(?:([+-])(\d{1,2})(?::(\d{2}))?)?$/.exec(name);
    if (hit) {
      const sign = hit[1] === '-' ? -1 : 1;
      minutes = hit[2] ? sign * (Number(hit[2]) * 60 + Number(hit[3] || 0)) : 0;
    }
  } catch { /* fall through */ }
  if (!Number.isFinite(minutes)) minutes = offsetFromParts(tz, now);
  return { minutes, label: formatOffset(minutes) };
}

function isoDate(tz, now) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(now);
  } catch {
    return '1970-01-01';
  }
}

/**
 * Live time in one IANA zone. dayDiff is +1 tomorrow / -1 yesterday
 * compared with the device's own calendar day.
 */
export function zoneClock(tz, now = new Date(), hour12 = true) {
  const zone = tz || localZone();
  const opts = { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12, timeZone: zone };
  const dateOpts = { weekday: 'short', day: 'numeric', month: 'short', timeZone: zone };
  const time = new Intl.DateTimeFormat('en-US', opts).format(now);
  const date = new Intl.DateTimeFormat('en-US', dateOpts).format(now);
  const off = zoneOffset(zone, now);
  const meta = zoneMeta(zone);
  const dayDiff = Math.round((Date.parse(`${isoDate(zone, now)}T00:00:00Z`) - Date.parse(`${isoDate(localZone(), now)}T00:00:00Z`)) / 86400000);
  return {
    tz: zone, city: meta.city, country: meta.country,
    time, date, offsetMinutes: off.minutes, offsetLabel: off.label, dayDiff,
  };
}

/** Classic list used by the guide/tests: local row + the fixed cities. */
export function worldClock(now = new Date()) {
  return WORLD_CITIES.map(({ city, tz }) => {
    if (!tz) return { ...zoneClock(localZone(), now), city: 'Local' };
    return { ...zoneClock(tz, now), city };
  });
}

let searchIndexCache = null;

function searchIndex() {
  if (searchIndexCache) return searchIndexCache;
  const items = [];
  for (const c of CLOCK_CITIES) {
    items.push({
      tz: c.tz, city: c.city, country: c.country, lat: c.lat, lon: c.lon,
      hay: `${c.city} ${c.country} ${c.tz} ${prettyZone(c.tz)}`.toLowerCase(),
    });
  }
  for (const tz of listZones()) {
    if (zoneMetaByTz.has(tz)) continue;
    items.push({
      tz, city: prettyZone(tz), country: '', lat: null, lon: null,
      hay: `${tz} ${prettyZone(tz)}`.toLowerCase(),
    });
  }
  searchIndexCache = items;
  return items;
}

/**
 * Offline city / country / IANA search. Every whitespace-separated term must
 * appear somewhere, so "new york" and "india kolkata" both work.
 */
export function searchZones(query, limit = 8) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const terms = q.split(/[\s,]+/).filter(Boolean);
  const out = [];
  for (const item of searchIndex()) {
    const cityLower = item.city.toLowerCase();
    const countryLower = String(item.country || '').toLowerCase();
    const tzLower = item.tz.toLowerCase();
    let score = 0;
    let ok = true;
    for (const term of terms) {
      const ci = cityLower.indexOf(term);
      const ki = countryLower.indexOf(term);
      const ti = tzLower.indexOf(term);
      const hi = item.hay.indexOf(term);
      if (ci < 0 && ki < 0 && ti < 0 && hi < 0) { ok = false; break; }
      if (ci === 0) score += 10;
      else if (ci > 0) score += 5;
      if (countryLower === term) score += 40;
      else if (ki === 0) score += 14;
      else if (ki > 0) score += 6;
      if (tzLower.endsWith(`/${term}`) || tzLower === term) score += 8;
      else if (ti >= 0) score += 3;
      if (hi === 0) score += 2;
    }
    if (!ok) continue;
    if (cityLower === q) score += 25;
    else if (cityLower.startsWith(q)) score += 12;
    out.push({ ...item, score });
  }
  out.sort((a, b) => b.score - a.score || a.city.localeCompare(b.city));
  return out.slice(0, limit);
}

/* Great-circle helpers (km) - used to snap map clicks to the nearest city. */
function toRad(d) { return (d * Math.PI) / 180; }

export function distanceKm(lat1, lon1, lat2, lon2) {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(((lon2 - lon1 + 540) % 360) - 180);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Nearest bundled city for a map point; also returns the click coordinates. */
export function nearestZone(lon, lat) {
  let best = null;
  for (const c of CLOCK_CITIES) {
    const d = distanceKm(lat, lon, c.lat, c.lon);
    if (!best || d < best.distance) best = { ...c, distance: d };
  }
  return { ...best, lon, lat, distanceKm: best ? best.distance : Infinity };
}

/** Equirectangular map projection helpers (0..width, 0..height). */
export function mapPoint(lon, lat, width = 1000, height = 500) {
  return {
    x: ((Number(lon) + 180) / 360) * width,
    y: ((90 - Number(lat)) / 180) * height,
  };
}

export function lonLatFromMap(x, y, width = 1000, height = 500) {
  return {
    lon: (Number(x) / width) * 360 - 180,
    lat: 90 - (Number(y) / height) * 180,
  };
}

/**
 * Clamp a map viewport to the base map. The aspect ratio always matches the
 * world map, and the view can never leave the 0..width / 0..height box.
 */
export function clampMapView(view, width = 1000, height = 500, maxZoom = 8) {
  const minW = width / Math.max(1, maxZoom);
  const rawW = Number(view.w);
  const w = Math.min(width, Math.max(minW, Number.isFinite(rawW) ? rawW : width));
  const h = (w / width) * height;
  const maxX = Math.max(0, width - w);
  const maxY = Math.max(0, height - h);
  const rawX = Number(view.x);
  const rawY = Number(view.y);
  return {
    w, h,
    x: Math.min(maxX, Math.max(0, Number.isFinite(rawX) ? rawX : 0)),
    y: Math.min(maxY, Math.max(0, Number.isFinite(rawY) ? rawY : 0)),
  };
}

/** Zoom around a base-map point; factor > 1 zooms in. */
export function zoomMapView(view, factor, px, py, width = 1000, height = 500, maxZoom = 8) {
  const f = Number(factor);
  if (!Number.isFinite(f) || f <= 0) return clampMapView(view, width, height, maxZoom);
  const base = clampMapView(view, width, height, maxZoom);
  const minW = width / Math.max(1, maxZoom);
  const w = Math.min(width, Math.max(minW, base.w / f));
  const h = (w / width) * height;
  const rx = (Number(px) - base.x) / base.w;
  const ry = (Number(py) - base.y) / base.h;
  return clampMapView({ w, x: Number(px) - rx * w, y: Number(py) - ry * h }, width, height, maxZoom);
}

/** Pan by a pointer delta in base-map units (drag right -> view moves left). */
export function panMapView(view, dx, dy, width = 1000, height = 500, maxZoom = 8) {
  const base = clampMapView(view, width, height, maxZoom);
  return clampMapView({
    ...base,
    x: base.x - (Number(dx) || 0),
    y: base.y - (Number(dy) || 0),
  }, width, height, maxZoom);
}

/** Approximate subsolar point (declination + longitude) for the day/night map. */
export function subsolarPoint(now = new Date()) {
  const start = Date.UTC(now.getUTCFullYear(), 0, 1);
  const dayOfYear = Math.floor((now.getTime() - start) / 86400000) + 1;
  const declination = -23.44 * Math.cos((2 * Math.PI * (dayOfYear + 10)) / 365.24);
  const hours = now.getUTCHours() + now.getUTCMinutes() / 60 + now.getUTCSeconds() / 3600;
  let lon = -(hours - 12) * 15;
  while (lon > 180) lon -= 360;
  while (lon < -180) lon += 360;
  return { lat: declination, lon };
}

/**
 * SVG path for the night half of an equirectangular map. Built from the
 * standard terminator equation, then closed over the dark pole.
 */
export function nightPath(now = new Date(), width = 1000, height = 500, step = 2) {
  const { lat: decl, lon: sunLon } = subsolarPoint(now);
  /* At the equinox the terminator is two meridians; a tiny declination keeps
   * the curve finite and fills the correct anti-solar half instead of nothing. */
  const safeDecl = Math.abs(decl) < 0.05 ? (decl >= 0 ? 0.05 : -0.05) : decl;
  const tanDecl = Math.tan(toRad(safeDecl));
  const pts = [];
  const r = (n) => Math.round(n * 10) / 10;
  for (let lon = -180; lon <= 180; lon += step) {
    const lat = (Math.atan(-Math.cos(toRad(lon - sunLon)) / tanDecl) * 180) / Math.PI;
    const p = mapPoint(lon, lat, width, height);
    pts.push(`${r(p.x)} ${r(p.y)}`);
  }
  const nightNorth = safeDecl < 0;
  const corners = nightNorth ? [`${width} 0`, `0 0`] : [`${width} ${height}`, `0 ${height}`];
  return `M${pts.join('L')}L${corners.join('L')}Z`;
}

/* ---------------- calculator (immediate-execution, like a pocket calc) ---------------- */

/**
 * Tiny calculator state machine - pure, so every key path is unit-tested.
 * Immediate execution: 2 + 3 x 4 = 20 (no precedence, like hardware calcs).
 */
export function createCalc() {
  let cur = '0';
  let acc = null;
  let op = null;
  let fresh = true;
  let lastOp = null;
  let lastVal = null;
  let err = null;

  const num = () => parseFloat(cur);
  const compute = (a, o, b) => {
    if (o === '+') return a + b;
    if (o === '-') return a - b;
    if (o === '*') return a * b;
    if (o === '/') return b === 0 ? NaN : a / b;
    return b;
  };
  const fmt = (v) => {
    if (!Number.isFinite(v)) return 'Error';
    if (v !== 0 && (Math.abs(v) >= 1e12 || Math.abs(v) < 1e-9)) return v.toExponential(6);
    return String(Math.round(v * 1e10) / 1e10);
  };
  const fail = () => {
    err = 'Error';
    acc = null; op = null; lastOp = null; fresh = true;
  };
  const clearErr = () => {
    if (!err) return false;
    err = null; cur = '0'; acc = null; op = null; fresh = true;
    return true;
  };

  return {
    display() { return err || cur; },
    digit(d) {
      if (clearErr()) { /* fall through with fresh entry */ }
      if (!/^[0-9]$/.test(d)) return;
      if (fresh) { cur = d; fresh = false; }
      else if (cur.replace(/[-.]/g, '').length < 12) cur = cur === '0' ? d : cur === '-0' ? '-' + d : cur + d;
    },
    dot() {
      if (clearErr()) { cur = '0.'; fresh = false; return; }
      if (fresh) { cur = '0.'; fresh = false; }
      else if (!cur.includes('.')) cur += '.';
    },
    setOp(o) {
      if (err || !['+', '-', '*', '/'].includes(o)) return;
      if (op && !fresh) {
        const r = compute(acc, op, num());
        if (!Number.isFinite(r)) { fail(); return; }
        acc = r;
        cur = fmt(r);
      } else if (!op) {
        acc = num();
      }
      op = o;
      lastOp = null;
      fresh = true;
    },
    equals() {
      if (err) return;
      let r;
      if (op) {
        r = compute(acc, op, num());
        lastOp = op;
        lastVal = num();
        op = null;
      } else if (lastOp) {
        r = compute(num(), lastOp, lastVal);
      } else {
        return;
      }
      if (!Number.isFinite(r)) { fail(); return; }
      acc = null;
      cur = fmt(r);
      fresh = true;
    },
    clear() {
      err = null; cur = '0'; acc = null; op = null; lastOp = null; fresh = true;
    },
    back() {
      if (clearErr()) return;
      if (fresh) return;
      cur = cur.length > 1 ? cur.slice(0, -1) : '0';
      if (cur === '-' || cur === '') cur = '0';
    },
    negate() {
      if (err) return;
      cur = fmt(-num());
    },
    percent() {
      if (err) return;
      cur = fmt(num() / 100);
    },
  };
}

/* ---------------- scientific calculator (expression evaluator) ---------------- */

class CalcError extends Error {}

const CALC_DEG = Math.PI / 180;
const calcToRad = (x, deg) => (deg ? x * CALC_DEG : x);
const calcFromRad = (x, deg) => (deg ? x / CALC_DEG : x);

function factorialOf(x) {
  if (!Number.isInteger(x) || x < 0) throw new CalcError('Factorial needs a whole number 0-170');
  if (x > 170) throw new CalcError('Factorial is too large');
  let r = 1;
  for (let k = 2; k <= x; k++) r *= k;
  return r;
}

const CALC_FUNCTIONS = {
  sin: (a, deg) => Math.sin(calcToRad(a[0], deg)),
  cos: (a, deg) => Math.cos(calcToRad(a[0], deg)),
  tan: (a, deg) => Math.tan(calcToRad(a[0], deg)),
  asin: (a, deg) => calcFromRad(Math.asin(a[0]), deg),
  acos: (a, deg) => calcFromRad(Math.acos(a[0]), deg),
  atan: (a, deg) => calcFromRad(Math.atan(a[0]), deg),
  atan2: (a, deg) => calcFromRad(Math.atan2(a[0], a[1]), deg),
  sinh: (a) => Math.sinh(a[0]),
  cosh: (a) => Math.cosh(a[0]),
  tanh: (a) => Math.tanh(a[0]),
  ln: (a) => {
    if (a[0] <= 0) throw new CalcError('ln needs a positive number');
    return Math.log(a[0]);
  },
  log: (a) => {
    if (a[0] <= 0) throw new CalcError('log needs a positive number');
    return Math.log10(a[0]);
  },
  log2: (a) => {
    if (a[0] <= 0) throw new CalcError('log2 needs a positive number');
    return Math.log2(a[0]);
  },
  sqrt: (a) => {
    if (a[0] < 0) throw new CalcError('sqrt of a negative number');
    return Math.sqrt(a[0]);
  },
  cbrt: (a) => Math.cbrt(a[0]),
  abs: (a) => Math.abs(a[0]),
  exp: (a) => Math.exp(a[0]),
  round: (a) => Math.round(a[0]),
  floor: (a) => Math.floor(a[0]),
  ceil: (a) => Math.ceil(a[0]),
  sign: (a) => Math.sign(a[0]),
  mod: (a) => {
    if (a[1] === 0) throw new CalcError('mod by zero');
    return a[0] % a[1];
  },
  pow: (a) => Math.pow(a[0], a[1]),
  min: (a) => Math.min(...a),
  max: (a) => Math.max(...a),
  fact: (a) => factorialOf(a[0]),
};

const CALC_CONSTANTS = { pi: Math.PI, 'π': Math.PI, e: Math.E, tau: Math.PI * 2 };
const CALC_ARITY = { atan2: [2, 2], mod: [2, 2], pow: [2, 2], min: [1, Infinity], max: [1, Infinity] };

function tokenizeCalc(input) {
  const s = String(input)
    .replace(/[×✕]/g, '*')
    .replace(/[÷]/g, '/')
    .replace(/[−–—]/g, '-')
    .replace(/\*\*/g, '^');
  const tokens = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) {
      const start = i;
      let dots = 0;
      while (i < s.length && /[0-9.]/.test(s[i])) {
        if (s[i] === '.' && ++dots > 1) break;
        i++;
      }
      if (s[i] === 'e' || s[i] === 'E') {
        let j = i + 1;
        if (s[j] === '+' || s[j] === '-') j++;
        if (/[0-9]/.test(s[j] || '')) {
          i = j;
          while (i < s.length && /[0-9]/.test(s[i])) i++;
        }
      }
      const value = Number(s.slice(start, i));
      if (!Number.isFinite(value)) throw new CalcError(`"${s.slice(start, i)}" is not a number`);
      tokens.push({ t: 'num', v: value });
      continue;
    }
    if (/[a-zA-Zπ]/.test(c)) {
      const start = i;
      while (i < s.length && /[a-zA-Z0-9π]/.test(s[i])) i++;
      tokens.push({ t: 'id', v: s.slice(start, i).toLowerCase() });
      continue;
    }
    if ('()%!,'.includes(c)) {
      tokens.push({ t: c });
      i++;
      continue;
    }
    if ('+-*/^'.includes(c)) {
      tokens.push({ t: c });
      i++;
      continue;
    }
    throw new CalcError(`Unexpected "${c}"`);
  }
  return tokens;
}

/* Allow 2pi, 3(4+5), (1+2)(3+4), 2sin(30) without typing x. */
function withImplicitMultiply(tokens) {
  const endsValue = (t) =>
    t.t === 'num' || t.t === ')' || t.t === '!' || t.t === '%'
    || (t.t === 'id' && t.v in CALC_CONSTANTS);
  const startsValue = (t) => t.t === 'num' || t.t === '(' || t.t === 'id';
  const out = [];
  for (const tk of tokens) {
    const prev = out[out.length - 1];
    if (prev && endsValue(prev) && startsValue(tk)) out.push({ t: '*' });
    out.push(tk);
  }
  return out;
}

function parseCalcTokens(tokens, angleDeg) {
  let i = 0;
  const peek = () => tokens[i];
  const is = (t) => !!peek() && peek().t === t;
  const eat = (t) => {
    if (!is(t)) return false;
    i++;
    return true;
  };

  function primary() {
    const tk = peek();
    if (!tk) throw new CalcError('Incomplete expression');
    if (tk.t === 'num') { i++; return tk.v; }
    if (tk.t === '(') {
      i++;
      const v = expr();
      if (!eat(')')) throw new CalcError('Missing )');
      return v;
    }
    if (tk.t === 'id') {
      i++;
      if (tk.v in CALC_CONSTANTS) return CALC_CONSTANTS[tk.v];
      const fn = CALC_FUNCTIONS[tk.v];
      if (!fn) throw new CalcError(`Unknown "${tk.v}"`);
      if (!eat('(')) throw new CalcError(`${tk.v} needs brackets`);
      const args = [];
      if (!is(')')) {
        args.push(expr());
        while (eat(',')) args.push(expr());
      }
      if (!eat(')')) throw new CalcError('Missing )');
      const [lo, hi] = CALC_ARITY[tk.v] || [1, 1];
      if (args.length < lo || args.length > hi) {
        const want = lo === hi ? String(lo) : `${lo}+`;
        throw new CalcError(`${tk.v} expects ${want} value${lo === 1 && hi === 1 ? '' : 's'}`);
      }
      return fn(args, angleDeg);
    }
    throw new CalcError('Unexpected token');
  }

  function postfix() {
    let v = primary();
    for (;;) {
      if (eat('!')) v = factorialOf(v);
      else if (eat('%')) v /= 100;
      else return v;
    }
  }

  function power() {
    const base = postfix();
    if (eat('^')) return Math.pow(base, unary());
    return base;
  }

  function unary() {
    if (eat('+')) return unary();
    if (eat('-')) return -unary();
    return power();
  }

  function term() {
    let v = unary();
    for (;;) {
      if (eat('*')) v *= unary();
      else if (eat('/')) {
        const d = unary();
        if (d === 0) throw new CalcError('Divide by zero');
        v /= d;
      } else return v;
    }
  }

  function expr() {
    let v = term();
    for (;;) {
      if (eat('+')) v += term();
      else if (eat('-')) v -= term();
      else return v;
    }
  }

  const value = expr();
  if (i < tokens.length) throw new CalcError('Unexpected input');
  return value;
}

/**
 * Evaluate a scientific expression. Degrees by default; pass
 * `{ angle: 'rad' }` for radians. Returns `{ ok, value }` or
 * `{ ok: false, error }` - never throws, so the UI can show the message.
 */
export function evalExpression(src, opts = {}) {
  const angleDeg = opts.angle !== 'rad';
  try {
    const text = String(src == null ? '' : src).trim();
    if (!text) return { ok: false, error: 'Empty' };
    const tokens = withImplicitMultiply(tokenizeCalc(text));
    if (!tokens.length) return { ok: false, error: 'Empty' };
    const value = parseCalcTokens(tokens, angleDeg);
    if (!Number.isFinite(value)) return { ok: false, error: 'Undefined result' };
    return { ok: true, value };
  } catch (e) {
    return { ok: false, error: e instanceof CalcError ? e.message : 'Invalid expression' };
  }
}

/** Shared display formatting for the scientific and statistics modes. */
export function formatCalcNumber(v) {
  if (!Number.isFinite(v)) return 'Error';
  if (v !== 0 && (Math.abs(v) >= 1e12 || Math.abs(v) < 1e-9)) return v.toExponential(6);
  return String(Math.round(v * 1e10) / 1e10);
}

/* ---------------- everyday calculators ---------------- */

function everydayNum(v) {
  if (v === '' || v == null) return NaN;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

function everydayMoney(n) {
  if (!Number.isFinite(n)) return '-';
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function everydayNumText(n, digits = 2) {
  if (!Number.isFinite(n)) return '-';
  const factor = 10 ** digits;
  const rounded = Math.round(n * factor) / factor;
  return rounded.toLocaleString('en-US', { maximumFractionDigits: digits });
}

function parseIsoDay(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return { y, m: mo, d, day: Math.round(dt.getTime() / 86400000) };
}

function addMonthsClamped(base, months) {
  const total = base.y * 12 + (base.m - 1) + months;
  const y = Math.floor(total / 12);
  const m = total - y * 12 + 1;
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { y, m, d: Math.min(base.d, daysInMonth) };
}

function addYearsClamped(base, years) {
  return addMonthsClamped(base, years * 12);
}

function dayNumber(p) {
  return Math.round(Date.UTC(p.y, p.m - 1, p.d) / 86400000);
}

/**
 * Dedicated everyday calculator logic (Daily tab, "Everyday" mode).
 * Pure and deterministic: inputs are a plain object of strings/numbers and the
 * result is `{ ok: true, primary, rows, note? }` or `{ ok: false, error }`.
 * Currency amounts are plain numbers (the UI shows no currency symbol so the
 * same calculator works for any currency).
 */
export function everydaySummary(kind, values = {}) {
  const fail = (error) => ({ ok: false, error });
  const num = (key) => everydayNum(values[key]);

  if (kind === 'percentage') {
    const mode = values.mode || 'of';
    const a = num('a'), b = num('b');
    if (!Number.isFinite(a) || !Number.isFinite(b)) return fail('Enter both numbers.');
    if (mode === 'is') {
      if (b === 0) return fail('The second number cannot be zero.');
      return { ok: true, primary: `${everydayNumText((a / b) * 100)}%`, rows: [{ label: 'Calculation', value: `${everydayNumText(a)} is ${everydayNumText((a / b) * 100)}% of ${everydayNumText(b)}` }] };
    }
    if (mode === 'change') {
      if (a === 0) return fail('The starting value cannot be zero.');
      const pct = ((b - a) / a) * 100;
      const dir = pct > 0 ? 'increase' : pct < 0 ? 'decrease' : 'no change';
      return { ok: true, primary: `${pct > 0 ? '+' : ''}${everydayNumText(pct)}%`, rows: [{ label: 'Change', value: `${everydayNumText(Math.abs(b - a))} (${dir})` }] };
    }
    return {
      ok: true,
      primary: everydayNumText((a * b) / 100),
      rows: [{ label: 'Calculation', value: `${everydayNumText(a)}% × ${everydayNumText(b)}` }],
    };
  }

  if (kind === 'age') {
    const dob = parseIsoDay(values.dob);
    const asOf = parseIsoDay(values.asOf);
    if (!dob) return fail('Enter a valid date of birth.');
    if (!asOf) return fail('Enter a valid "as of" date.');
    if (asOf.day < dob.day) return fail('The "as of" date must be on or after the date of birth.');
    let years = asOf.y - dob.y;
    if (dayNumber(addYearsClamped(dob, years)) > asOf.day) years--;
    const afterYears = addYearsClamped(dob, years);
    let months = 0;
    while (dayNumber(addMonthsClamped(afterYears, months + 1)) <= asOf.day) months++;
    const afterMonths = addMonthsClamped(afterYears, months);
    const days = asOf.day - dayNumber(afterMonths);
    const totalDays = asOf.day - dob.day;
    const bornWeekday = new Date(Date.UTC(dob.y, dob.m - 1, dob.d)).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
    const birthday = addYearsClamped(dob, asOf.y - dob.y);
    let untilBirthday = dayNumber(birthday) - asOf.day;
    if (untilBirthday < 0) untilBirthday = dayNumber(addYearsClamped(dob, asOf.y - dob.y + 1)) - asOf.day;
    return {
      ok: true,
      primary: `${years} ${years === 1 ? 'year' : 'years'}, ${months} ${months === 1 ? 'month' : 'months'}, ${days} ${days === 1 ? 'day' : 'days'}`,
      rows: [
        { label: 'Total days', value: everydayNumText(totalDays, 0) },
        { label: 'Total weeks', value: `${everydayNumText(Math.floor(totalDays / 7), 0)} weeks ${totalDays % 7} days` },
        { label: 'Born on', value: bornWeekday },
        { label: 'Next birthday', value: untilBirthday === 0 ? 'Today' : `in ${untilBirthday} day${untilBirthday === 1 ? '' : 's'}` },
      ],
    };
  }

  if (kind === 'discount') {
    const price = num('price'), pct = num('pct');
    if (!Number.isFinite(price) || !Number.isFinite(pct)) return fail('Enter the price and discount percent.');
    if (price < 0) return fail('Price cannot be negative.');
    if (pct < 0 || pct > 100) return fail('Discount must be between 0 and 100%.');
    const saved = (price * pct) / 100;
    return {
      ok: true,
      primary: everydayMoney(price - saved),
      rows: [
        { label: 'You save', value: everydayMoney(saved) },
        { label: 'Original price', value: everydayMoney(price) },
      ],
    };
  }

  if (kind === 'tip') {
    const bill = num('bill'), pct = num('pct');
    const people = values.people === '' || values.people == null ? 1 : num('people');
    if (!Number.isFinite(bill) || !Number.isFinite(pct) || !Number.isFinite(people)) return fail('Enter bill, tip percent and number of people.');
    if (bill < 0 || pct < 0) return fail('Bill and tip percent cannot be negative.');
    if (!Number.isInteger(people) || people < 1) return fail('Split between at least 1 person (whole number).');
    const tip = (bill * pct) / 100;
    const total = bill + tip;
    return {
      ok: true,
      primary: everydayMoney(total / people),
      rows: [
        { label: 'Tip', value: everydayMoney(tip) },
        { label: 'Total', value: everydayMoney(total) },
        { label: 'Per person', value: everydayMoney(total / people) },
      ],
    };
  }

  if (kind === 'tipbeforetax') {
    const subtotal = num('subtotal'), taxPct = num('taxPct'), tipPct = num('tipPct');
    const people = values.people === '' || values.people == null ? 1 : num('people');
    if (![subtotal, taxPct, tipPct, people].every(Number.isFinite)) return fail('Fill in subtotal, tax, tip and people.');
    if (subtotal < 0 || taxPct < 0 || tipPct < 0) return fail('Amounts and percentages cannot be negative.');
    if (!Number.isInteger(people) || people < 1) return fail('Split between at least 1 person (whole number).');
    const tip = (subtotal * tipPct) / 100;
    const tax = (subtotal * taxPct) / 100;
    const total = subtotal + tax + tip;
    return {
      ok: true,
      primary: everydayMoney(total / people),
      rows: [
        { label: 'Tip (on pre-tax subtotal)', value: everydayMoney(tip) },
        { label: 'Tax', value: everydayMoney(tax) },
        { label: 'Total', value: everydayMoney(total) },
        { label: 'Per person', value: everydayMoney(total / people) },
      ],
      note: 'Tip is calculated from the subtotal before tax.',
    };
  }

  if (kind === 'bmi') {
    const metric = values.units !== 'imperial';
    const weight = num('weight'), height = num('height');
    if (!Number.isFinite(weight) || !Number.isFinite(height)) return fail(metric ? 'Enter weight in kg and height in cm.' : 'Enter weight in lb and height in inches.');
    if (weight <= 0 || height <= 0) return fail('Weight and height must be greater than zero.');
    const kg = metric ? weight : weight * 0.45359237;
    const meters = metric ? height / 100 : height * 0.0254;
    const bmi = kg / (meters * meters);
    if (!Number.isFinite(bmi)) return fail('Those measurements are out of range.');
    const category = bmi < 18.5 ? 'Underweight' : bmi < 25 ? 'Healthy range' : bmi < 30 ? 'Overweight' : 'Obese range';
    return {
      ok: true,
      primary: everydayNumText(bmi, 1),
      rows: [{ label: 'Category', value: category }],
      note: 'BMI is a rough screening number, not medical advice; it can misclassify athletes, children and pregnant people.',
    };
  }

  if (kind === 'loan') {
    const principal = num('principal'), rate = num('rate'), years = num('years');
    if (![principal, rate, years].every(Number.isFinite)) return fail('Enter loan amount, annual rate and term.');
    if (principal <= 0) return fail('Loan amount must be greater than zero.');
    if (rate < 0) return fail('Interest rate cannot be negative.');
    if (years <= 0) return fail('Term must be greater than zero.');
    const n = Math.round(years * 12);
    if (n < 1) return fail('Term must be at least one month.');
    const monthlyRate = rate / 100 / 12;
    const payment = monthlyRate === 0
      ? principal / n
      : (principal * monthlyRate * (1 + monthlyRate) ** n) / ((1 + monthlyRate) ** n - 1);
    if (!Number.isFinite(payment)) return fail('Those loan values are out of range.');
    const total = payment * n;
    return {
      ok: true,
      primary: everydayMoney(payment),
      rows: [
        { label: 'Monthly payments', value: `${n} (${everydayNumText(years)} years)` },
        { label: 'Total repaid', value: everydayMoney(total) },
        { label: 'Total interest', value: everydayMoney(total - principal) },
      ],
      note: 'Principal and interest only; fees, insurance and APR variations are not included.',
    };
  }

  if (kind === 'rent') {
    const rent = num('rent'), used = num('used'), period = num('period');
    if (![rent, used, period].every(Number.isFinite)) return fail('Enter monthly rent, days occupied and days in the billing period.');
    if (rent < 0) return fail('Rent cannot be negative.');
    if (!Number.isInteger(period) || period < 1 || period > 31) return fail('Days in the period must be a whole number from 1 to 31.');
    if (!Number.isInteger(used) || used < 0 || used > period) return fail(`Days occupied must be a whole number from 0 to ${period}.`);
    const daily = rent / period;
    return {
      ok: true,
      primary: everydayMoney(daily * used),
      rows: [
        { label: 'Daily rate', value: everydayMoney(daily) },
        { label: `Occupied ${used} of ${period} days`, value: `${everydayNumText((used / period) * 100, 1)}% of the period` },
        { label: 'Full monthly rent', value: everydayMoney(rent) },
      ],
      note: 'Use the actual days in the billing month, or enter 30 for a 30-day method.',
    };
  }

  return fail('Unknown calculator.');
}

/* ---------------- statistics ---------------- */

/** Linear-interpolated quantile (same method as Excel PERCENTILE.INC). */
function quantile(sorted, p) {
  if (!sorted.length) return NaN;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (pos - lo) * (sorted[hi] - sorted[lo]);
}

/**
 * Parse free-form stats input. One number per token (commas, spaces, tabs,
 * semicolons) or new-line rows. When every row has exactly two numbers the
 * rows are treated as (x, y) pairs for correlation and regression.
 */
export function parseStatsInput(text) {
  const lines = String(text == null ? '' : text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const numbers = [];
  const pairs = [];
  const rejected = [];
  let pairMode = lines.length > 0;
  for (const line of lines) {
    const parts = line.split(/[\s,;]+/).filter(Boolean);
    const row = [];
    for (const part of parts) {
      const v = Number(part);
      if (Number.isFinite(v)) row.push(v);
      else rejected.push(part);
    }
    if (row.length !== 2) pairMode = false;
    else pairs.push(row);
    numbers.push(...row);
  }
  return {
    numbers,
    pairs: pairMode && pairs.length >= 2 ? pairs : null,
    rejected,
  };
}

/** One-variable summary: centre, spread, quartiles and modes. */
export function statsSummary(values) {
  const xs = (values || []).filter((v) => Number.isFinite(v)).map(Number).sort((a, b) => a - b);
  const n = xs.length;
  if (!n) return null;
  const sum = xs.reduce((a, b) => a + b, 0);
  const mean = sum / n;
  const min = xs[0];
  const max = xs[n - 1];
  const median = quantile(xs, 0.5);
  const q1 = quantile(xs, 0.25);
  const q3 = quantile(xs, 0.75);
  const sumSquares = xs.reduce((a, b) => a + b * b, 0);
  const variance = xs.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
  const sampleVariance = n > 1
    ? xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)
    : null;
  const counts = new Map();
  for (const x of xs) counts.set(x, (counts.get(x) || 0) + 1);
  const top = Math.max(...counts.values());
  const modes = top > 1 ? [...counts.entries()].filter(([, c]) => c === top).map(([x]) => x) : [];
  return {
    n, sum, mean, min, max,
    range: max - min,
    median, q1, q3, iqr: q3 - q1,
    variance, sd: Math.sqrt(variance),
    sampleVariance,
    sampleSd: sampleVariance == null ? null : Math.sqrt(sampleVariance),
    sumSquares,
    modes,
  };
}

/** Least-squares line, Pearson r and rÂ² for (x, y) pairs. */
export function linearRegression(pairs) {
  const pts = (pairs || []).filter((p) => Array.isArray(p)
    && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
    .map((p) => [Number(p[0]), Number(p[1])]);
  const n = pts.length;
  if (n < 2) return null;
  const xMean = pts.reduce((a, p) => a + p[0], 0) / n;
  const yMean = pts.reduce((a, p) => a + p[1], 0) / n;
  let sxx = 0, syy = 0, sxy = 0;
  for (const [x, y] of pts) {
    sxx += (x - xMean) ** 2;
    syy += (y - yMean) ** 2;
    sxy += (x - xMean) * (y - yMean);
  }
  if (sxx === 0) return null;
  const slope = sxy / sxx;
  const intercept = yMean - slope * xMean;
  const r = syy === 0 ? 0 : sxy / Math.sqrt(sxx * syy);
  return { n, slope, intercept, r, r2: r * r, xMean, yMean };
}

/* ---------------- currency (ECB rates, with free fallbacks) ---------------- */

export const CURRENCIES = [
  'USD', 'EUR', 'INR', 'GBP', 'JPY', 'AED', 'SAR', 'CAD',
  'AUD', 'SGD', 'CHF', 'CNY', 'KRW', 'BRL', 'ZAR',
];

const FRANKFURTER = 'https://api.frankfurter.dev/v1';

/**
 * Primary rate URL. NOTE: api.frankfurter.app (the host every tutorial still
 * shows) is deprecated - it replies with a `deprecation` header and, in
 * practice, fails in the browser with "Failed to fetch" even when curl gets a
 * clean 200. The .dev host serves the same ECB data.
 */
export function ratesUrl(base) {
  return `${FRANKFURTER}/latest?base=${encodeURIComponent(base)}`;
}

/**
 * Free, keyless, CORS-open rate providers, tried in order.
 *
 * Why a chain: the ECB set covers ~30 currencies and has no AED/SAR, so those
 * pairs need a wider table; and any single free host can be blocked or down.
 * Each provider is normalised to { base, date, rates, source }.
 */
export const RATE_SOURCES = [
  {
    id: 'ecb',
    label: 'European Central Bank',
    url: (base) => ratesUrl(base),
    parse: (d, base) => (d && d.rates ? { base: d.base || base, date: d.date, rates: d.rates } : null),
  },
  {
    id: 'erapi',
    label: 'ExchangeRate-API',
    url: (base) => `https://open.er-api.com/v6/latest/${encodeURIComponent(base)}`,
    parse: (d, base) => {
      if (!d || d.result !== 'success' || !d.rates) return null;
      const unix = Number(d.time_last_update_unix);
      const date = Number.isFinite(unix) && unix > 0
        ? new Date(unix * 1000).toISOString().slice(0, 10)
        : null;
      return { base: d.base_code || base, date, rates: d.rates };
    },
  },
  {
    id: 'cdn',
    label: 'currency-api (CDN)',
    url: (base) => `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/${encodeURIComponent(String(base).toLowerCase())}.json`,
    parse: (d, base) => {
      const table = d && d[String(base).toLowerCase()];
      if (!table) return null;
      const rates = {};
      for (const [code, v] of Object.entries(table)) {
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) rates[code.toUpperCase()] = n;
      }
      return { base, date: d.date, rates };
    },
  },
];

/** Keep only usable numbers and normalise codes. Returns null when unusable. */
export function normalizeRates(raw) {
  if (!raw || !raw.rates || typeof raw.rates !== 'object') return null;
  const rates = {};
  for (const [code, v] of Object.entries(raw.rates)) {
    const n = Number(v);
    if (!code || !Number.isFinite(n) || n <= 0) continue;
    rates[String(code).toUpperCase()] = n;
  }
  if (!Object.keys(rates).length) return null;
  return {
    base: String(raw.base || '').toUpperCase(),
    date: raw.date || null,
    rates,
    source: raw.source || null,
  };
}

const RATES_TTL = 12 * 3600 * 1000;
let ratesCache = { base: null, at: 0, data: null };

/**
 * Exchange table, cached 12h in memory. `need` is the target currency: a table
 * that lacks it (the ECB set has no AED/SAR) is skipped in favour of a wider
 * provider, so picking those still converts instead of failing.
 */
export async function getRatesCached(base, need) {
  const want = String(base || 'USD').toUpperCase();
  const target = need ? String(need).toUpperCase() : null;
  const now = Date.now();
  const cached = ratesCache.base === want && now - ratesCache.at < RATES_TTL ? ratesCache.data : null;
  if (cached && (!target || target === want || cached.rates[target])) return cached;

  const tried = [];
  let partial = null;
  for (const src of RATE_SOURCES) {
    try {
      const raw = await fetchJson(src.url(want));
      const parsed = src.parse(raw, want);
      if (!parsed) throw new Error('unexpected response');
      const table = normalizeRates({ ...parsed, source: src.id });
      if (!table) throw new Error('empty rate table');
      if (table.base && table.base !== want) throw new Error(`table is for ${table.base}`);
      if (!partial) partial = table;
      if (target && target !== want && !table.rates[target]) {
        tried.push(`${src.label} (no ${target})`);
        continue;
      }
      ratesCache = { base: want, at: now, data: table };
      return table;
    } catch (err) {
      tried.push(`${src.label} (${(err && err.message) || err})`);
    }
  }
  // Every provider failed the target but one answered with a usable base
  // table: return it so the UI can say "no AED rate" instead of a network error.
  if (partial) {
    ratesCache = { base: want, at: now, data: partial };
    return partial;
  }
  throw new Error(`no rate feed answered - tried ${tried.join('; ')}. Check your connection and retry.`);
}

/** Human name for a table's provider, for the UI note. */
export function rateSourceLabel(table) {
  const hit = RATE_SOURCES.find((s) => s.id === (table && table.source));
  return hit ? hit.label : 'free FX feed';
}

/** Convert with a fetched table. Returns { ok, out } or { ok:false, error }. */
export function convertMoney(value, from, to, table) {
  const v = Number(value);
  const src = String(from || '').toUpperCase();
  const dst = String(to || '').toUpperCase();
  if (!Number.isFinite(v)) return { ok: false, error: 'Enter an amount first.' };
  if (!table || !table.rates) return { ok: false, error: 'Rates not loaded yet.' };
  if (src === dst) return { ok: true, out: v };
  if (table.base && table.base !== src) return { ok: false, error: 'Rate table is for another currency - retry.' };
  const rate = table.rates[dst];
  if (!Number.isFinite(rate)) return { ok: false, error: `No ${dst} rate in this table.` };
  // Provider tables are quoted FROM base: the value is already in `from`.
  return { ok: true, out: v * rate };
}

export function geoUrl(city) {
  return `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1`;
}

export function forecastUrl(lat, lon) {
  return `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    '&current=temperature_2m,weather_code,wind_speed_10m,relative_humidity_2m&timezone=auto';
}

// WMO weather-code table (https://www.nodc.noaa.gov/archive/arc0021/0002199/1.1/data/0-data/HTML/WMO-CODE/WMO4728.HTM)
export const WMO = {
  0: 'Clear sky', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast',
  45: 'Fog', 48: 'Icy fog', 51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle',
  56: 'Freezing drizzle', 57: 'Freezing drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain',
  66: 'Freezing rain', 67: 'Freezing rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow',
  77: 'Snow grains', 80: 'Light showers', 81: 'Showers', 82: 'Violent showers',
  85: 'Snow showers', 86: 'Snow showers', 95: 'Thunderstorm', 96: 'Storm + hail', 99: 'Storm + hail',
};

export function wmoText(code) {
  return WMO[code] || `Code ${code}`;
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`request answered HTTP ${res.status}`);
  return res.json();
}

export async function lookupCity(city) {
  const name = String(city || '').trim();
  if (!name) throw new Error('Type a city first.');
  const data = await fetchJson(geoUrl(name));
  const hit = (data.results || [])[0];
  if (!hit) throw new Error(`No place found for "${name}".`);
  return { name: `${hit.name}${hit.country ? ', ' + hit.country : ''}`, lat: hit.latitude, lon: hit.longitude };
}

export async function getWeather(lat, lon) {
  const data = await fetchJson(forecastUrl(lat, lon));
  const c = data.current || {};
  return {
    temp: c.temperature_2m,
    condition: wmoText(c.weather_code),
    wind: c.wind_speed_10m,
    humidity: c.relative_humidity_2m,
    time: c.time,
  };
}
