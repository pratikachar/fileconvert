/**
 * Pure logic for the offline 5-letter word game (Daily tab).
 * No DOM, no network: every function here is deterministic and Node-tested.
 *
 * Scoring follows the familiar two-pass rule so repeated letters are fair:
 * greens claim their letters first, then yellows are assigned left to right
 * from what remains of the answer.
 */

export const WORD_LENGTH = 5;
export const MAX_GUESSES = 6;
export const WORD_STATES = ['correct', 'present', 'absent'];
export const STATE_RANK = { absent: 1, present: 2, correct: 3 };

/** Lowercase letters only, capped at WORD_LENGTH. */
export function normalizeGuess(raw) {
  return String(raw == null ? '' : raw).toLowerCase().replace(/[^a-z]/g, '').slice(0, WORD_LENGTH);
}

/** Build a Set for fast guess validation from a whitespace/newline list. */
export function buildWordSet(list) {
  const text = Array.isArray(list) ? list.join(' ') : String(list || '');
  const set = new Set();
  for (const part of text.split(/\s+/)) {
    const w = part.trim().toLowerCase();
    if (w.length === WORD_LENGTH) set.add(w);
  }
  return set;
}

/**
 * Score a 5-letter guess against the answer.
 * @returns {Array<'correct'|'present'|'absent'>} length WORD_LENGTH
 */
export function scoreGuess(guess, answer) {
  const g = normalizeGuess(guess);
  const a = normalizeGuess(answer);
  const out = new Array(WORD_LENGTH).fill('absent');
  if (g.length !== WORD_LENGTH || a.length !== WORD_LENGTH) return out;
  const remaining = new Array(26).fill(0);
  for (let i = 0; i < WORD_LENGTH; i++) {
    if (g[i] === a[i]) out[i] = 'correct';
    else remaining[a.charCodeAt(i) - 97]++;
  }
  for (let i = 0; i < WORD_LENGTH; i++) {
    if (out[i] === 'correct') continue;
    const idx = g.charCodeAt(i) - 97;
    if (remaining[idx] > 0) {
      out[i] = 'present';
      remaining[idx]--;
    }
  }
  return out;
}

export function isWinningScore(score) {
  return Array.isArray(score) && score.length === WORD_LENGTH && score.every((s) => s === 'correct');
}

/**
 * Fold a scored guess into the on-screen keyboard state.
 * Returns a new object; a letter keeps its strongest state (correct > present > absent).
 */
export function mergeKeyStates(prev, guess, score) {
  const next = { ...(prev || {}) };
  const g = normalizeGuess(guess);
  for (let i = 0; i < g.length && i < WORD_LENGTH; i++) {
    const ch = g[i];
    const st = score && score[i] ? score[i] : 'absent';
    if (!next[ch] || (STATE_RANK[st] || 0) > (STATE_RANK[next[ch]] || 0)) next[ch] = st;
  }
  return next;
}

/** Keyboard states for a whole list of guesses. */
export function letterStatesFromGuesses(guesses, answer) {
  let states = {};
  for (const g of guesses || []) states = mergeKeyStates(states, g, scoreGuess(g, answer));
  return states;
}

/** 'won' | 'lost' | 'playing' for a finished-or-not guess list. */
export function gameStatus(guesses, answer, maxGuesses = MAX_GUESSES) {
  const list = Array.isArray(guesses) ? guesses : [];
  for (const g of list) {
    if (isWinningScore(scoreGuess(g, answer))) return 'won';
  }
  return list.length >= maxGuesses ? 'lost' : 'playing';
}

/** UTC day key, e.g. 2026-12-17. */
export function dayKeyOf(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Whole UTC days since the Unix epoch; null for malformed keys. */
export function dayNumberFromKey(dayKey) {
  const m = String(dayKey || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return Math.round(ms / 86400000);
}

/**
 * Deterministic index for the daily puzzle. Mixing the day number with an odd
 * 32-bit constant spreads the answers across the list instead of walking it
 * alphabetically, and the same UTC date gives the same answer everywhere.
 */
export function dailyWordIndex(dayKey, total) {
  const n = Math.max(1, Math.floor(Number(total) || 1));
  const day = dayNumberFromKey(dayKey);
  if (day == null) return 0;
  const mixed = Math.imul(day, 2654435761) >>> 0;
  return mixed % n;
}

/** Choose the answer for a puzzle. `mode` is 'daily' or 'unlimited'. */
export function pickPuzzleAnswer({ mode = 'daily', dayKey, answers, previous = null, rng = Math.random } = {}) {
  const list = Array.isArray(answers) ? answers.filter((w) => /^[a-z]{5}$/.test(w)) : [];
  if (!list.length) return '';
  if (mode === 'daily') return list[dailyWordIndex(dayKey, list.length)];
  let pick = list[Math.floor(Math.min(0.999999999, Math.max(0, Number(rng()) || 0)) * list.length)];
  if (list.length > 1 && pick === previous) pick = list[(list.indexOf(pick) + 1) % list.length];
  return pick;
}

/** Default empty stats block. */
export function emptyStats() {
  return { played: 0, wins: 0, currentStreak: 0, maxStreak: 0, distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 } };
}

/** Sanitize stats loaded from localStorage (tolerates old/corrupt values). */
export function sanitizeStats(raw) {
  const base = emptyStats();
  if (!raw || typeof raw !== 'object') return base;
  const int = (v, lo, hi) => {
    const n = Math.floor(Number(v));
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo;
  };
  const played = int(raw.played, 0, 1e9);
  const wins = Math.min(played, int(raw.wins, 0, 1e9));
  base.played = played;
  base.wins = wins;
  base.currentStreak = int(raw.currentStreak, 0, 1e9);
  base.maxStreak = Math.max(int(raw.maxStreak, 0, 1e9), base.currentStreak);
  const dist = raw.distribution && typeof raw.distribution === 'object' ? raw.distribution : {};
  for (let i = 1; i <= 6; i++) base.distribution[i] = int(dist[i], 0, 1e9);
  return base;
}

/**
 * Record one finished game. Returns a new stats object.
 * A win extends the streak; a loss resets it but still counts as played.
 */
export function updateStats(stats, { won, guessCount }) {
  const s = sanitizeStats(stats);
  s.played += 1;
  if (won) {
    s.wins += 1;
    s.currentStreak += 1;
    if (s.currentStreak > s.maxStreak) s.maxStreak = s.currentStreak;
    const bucket = Math.min(6, Math.max(1, Math.floor(Number(guessCount) || 0)));
    s.distribution[bucket] += 1;
  } else {
    s.currentStreak = 0;
  }
  return s;
}

/**
 * First position in the answer not already revealed by a green guess letter.
 * Used by the one-time hint (null when nothing is left to reveal).
 */
export function hintPosition(answer, guesses) {
  const a = normalizeGuess(answer);
  const known = new Set();
  for (const g of guesses || []) {
    const score = scoreGuess(g, a);
    score.forEach((s, i) => { if (s === 'correct') known.add(i); });
  }
  for (let i = 0; i < WORD_LENGTH; i++) {
    if (!known.has(i) && a[i]) return i;
  }
  return null;
}

/** Masked hint line such as "_ R _ _ _" for a position index. */
export function hintMask(answer, position) {
  const a = normalizeGuess(answer);
  return Array.from({ length: WORD_LENGTH }, (_, i) => (i === position ? (a[i] || '_').toUpperCase() : '_')).join(' ');
}

/** Copy-safe share text with coloured squares only - never leaks the answer. */
export function buildShareText({ dayKey = '', guesses = [], answer = '', maxGuesses = MAX_GUESSES, hint = false } = {}) {
  const rows = [];
  for (const g of guesses) {
    const score = scoreGuess(g, answer);
    rows.push(score.map((s) => (s === 'correct' ? '🟩' : s === 'present' ? '🟨' : '⬛')).join(''));
  }
  const status = gameStatus(guesses, answer, maxGuesses);
  const label = dayKey ? dayKey : 'Practice';
  const head = status === 'won'
    ? `FileForgeX Word Game · ${label} · ${guesses.length}/${maxGuesses}${hint ? ' · hint' : ''}`
    : `FileForgeX Word Game · ${label} · X/${maxGuesses}${hint ? ' · hint' : ''}`;
  return [head, ...rows].join('\n');
}

/** A..Z keyboard rows for the on-screen keys. */
export const KEY_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
