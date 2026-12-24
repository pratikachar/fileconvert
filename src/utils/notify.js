/**
 * "Tell me when it's done" notifications.
 *
 * Long jobs (conversions, FFmpeg runs, Talking Photo) keep running while the
 * user switches tabs or apps. When one finishes we show a system notification
 * so they do not have to keep checking back. Everything is opt-out and
 * permission-gated; unsupported browsers simply get the normal in-app status.
 */

const KEY = 'ffx-notify-done';

/** A focused task longer than this still deserves a completion ping. */
export const LONG_TASK_MS = 5000;

/** Start marker for elapsed-time based notifications. */
export function taskStartedAt() {
  return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
}

export function notifySupported() {
  return typeof window !== 'undefined' && 'Notification' in window;
}

/** User preference (default on once permission exists). */
export function notifyEnabled() {
  try {
    return localStorage.getItem(KEY) !== '0';
  } catch {
    return true;
  }
}

export function setNotifyEnabled(on) {
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    /* private mode */
  }
}

export function notifyPermission() {
  if (!notifySupported()) return 'unsupported';
  return Notification.permission;
}

// --- Taskbar / window title + PWA badge ------------------------------------
// Some browsers show no badge for web notifications; a ● prefix in the tab /
// window title (and the Badging API on installed PWAs) is the fallback "you
// have a finished task" cue. It clears as soon as the user comes back or
// interacts with the page.

let baseTitle = typeof document !== 'undefined' ? document.title : null;
let titleBadge = 0;
let windowFocused = true;

function syncAppBadge(count) {
  if (typeof navigator === 'undefined') return;
  try {
    const call = count > 0
      ? (typeof navigator.setAppBadge === 'function' ? navigator.setAppBadge(count) : null)
      : (typeof navigator.clearAppBadge === 'function' ? navigator.clearAppBadge() : null);
    if (call && typeof call.catch === 'function') call.catch(() => {});
  } catch {
    /* Badging API is optional and may reject without an installed PWA */
  }
}

function renderTitleBadge() {
  if (typeof document !== 'undefined') {
    if (baseTitle == null) baseTitle = document.title;
    document.title = titleBadge > 0 ? `● (${titleBadge}) ${baseTitle}` : baseTitle;
  }
  syncAppBadge(titleBadge);
}

/** Add/refresh the unread completion dot in the tab title and PWA badge. */
export function markTitleDone() {
  titleBadge += 1;
  renderTitleBadge();
}

/** Clear the tab-title dot and PWA badge (e.g. when the user returns). */
export function clearTitleDone() {
  if (!titleBadge) return;
  titleBadge = 0;
  renderTitleBadge();
}

if (typeof document !== 'undefined') {
  const clearOnReturn = () => {
    if (!document.hidden) clearTitleDone();
  };
  document.addEventListener('visibilitychange', clearOnReturn);
  // A click/keypress inside the app acknowledges a focused long-task dot.
  document.addEventListener('pointerdown', clearTitleDone, true);
  document.addEventListener('keydown', clearTitleDone, true);
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', () => {
      windowFocused = true;
      clearTitleDone();
    });
    window.addEventListener('blur', () => { windowFocused = false; });
  }
}

/** Must be called from a user gesture (button click). */
export async function requestNotifyPermission() {
  if (!notifySupported()) return 'unsupported';
  if (Notification.permission !== 'default') return Notification.permission;
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

/**
 * Ask for permission before a long job if the user has not opted out.
 * Safe to call from a click handler; resolves quickly when already decided.
 */
export async function prepareTaskNotify() {
  if (!notifySupported() || !notifyEnabled()) return 'unsupported';
  if (Notification.permission === 'granted') return 'granted';
  if (Notification.permission === 'denied') return 'denied';
  return requestNotifyPermission();
}

/** Human label for the header toggle. */
export function notifyButtonState() {
  const permission = notifyPermission();
  const enabled = notifyEnabled();
  if (permission === 'unsupported') return { hidden: true, on: false, label: '' };
  if (permission === 'denied') return { hidden: false, on: false, label: '🔕 Blocked' };
  const on = permission === 'granted' && enabled;
  return { hidden: false, on, label: on ? '🔔 Notify on' : '🔔 Notify me' };
}

/**
 * Show a completion notification. Fires when the user is away (tab hidden or
 * window unfocused) OR when a task ran long enough (>= `minMs`) that the user
 * may have moved on. Every notified completion also adds the ● title counter
 * and installed-PWA app badge, even if Notification permission was never
 * granted; they clear on return or on the next click/keypress.
 *
 * @param {string} title
 * @param {string} [body]
 * @param {{ force?: boolean, tag?: string, startedAt?: number, minMs?: number }} [opts]
 * @returns {boolean} whether a notification was requested
 */
export function notifyTaskDone(title, body = '', { force = false, tag = 'ffx-task', startedAt = 0, minMs = LONG_TASK_MS } = {}) {
  if (!notifyEnabled()) return false;
  const away = typeof document !== 'undefined' && (document.hidden || !windowFocused || !document.hasFocus());
  const elapsed = startedAt ? (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) - startedAt : 0;
  const longTask = elapsed >= minMs;
  if (!force && !away && !longTask) return false;
  markTitleDone();
  if (!notifySupported() || Notification.permission !== 'granted') return false;
  const options = {
    body,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-96.png',
    tag,
    renotify: true,
    silent: false,
  };
  try {
    if (navigator.serviceWorker && navigator.serviceWorker.ready) {
      navigator.serviceWorker.ready
        .then((reg) => reg.showNotification(title, options))
        .catch(() => {
          try {
            new Notification(title, options);
          } catch {
            /* ignore */
          }
        });
      return true;
    }
  } catch {
    /* fall through to the window constructor */
  }
  try {
    new Notification(title, options);
    return true;
  } catch {
    return false;
  }
}
