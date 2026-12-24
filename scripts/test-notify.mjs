/**
 * Completion-notification tests (src/utils/notify.js) with tiny browser mocks.
 * Run: node scripts/test-notify.mjs
 */

let pass = 0;
const fails = [];
function check(name, cond, extra = '') {
  if (cond) pass++;
  else fails.push(`${name}${extra ? ' :: ' + extra : ''}`);
}

const store = new Map();
const notes = [];
const badges = [];
const docListeners = {};
const winListeners = {};
const fakeDocument = {
  title: 'FileForgeX | Test',
  hidden: false,
  hasFocus: () => !fakeDocument.hidden,
  addEventListener: (type, fn) => { (docListeners[type] ||= []).push(fn); },
};
const fakeWindow = {
  addEventListener: (type, fn) => { (winListeners[type] ||= []).push(fn); },
};
class MockNotification {
  static permission = 'granted';
  static async requestPermission() { return MockNotification.permission; }
  constructor(title, opts) { notes.push({ title, opts }); }
}
globalThis.document = fakeDocument;
globalThis.window = fakeWindow;
globalThis.Notification = MockNotification;
fakeWindow.Notification = MockNotification;
Object.defineProperty(globalThis, 'navigator', {
  value: {
    setAppBadge: async (n) => { badges.push({ type: 'set', n }); },
    clearAppBadge: async () => { badges.push({ type: 'clear' }); },
  },
  configurable: true,
});
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
};

const notify = await import('../src/utils/notify.js');

const baseTitle = fakeDocument.title;

// Supported and default-on.
check('notify: supported with Notification', notify.notifySupported() === true);
check('notify: enabled by default', notify.notifyEnabled() === true);
check('notify: default permission reported', notify.notifyPermission() === 'granted');

// Focused + short task: nothing fires.
notify.notifyTaskDone('Short task', 'quick', { startedAt: performance.now() });
check('notify: focused short task stays silent', notes.length === 0 && fakeDocument.title === baseTitle);

// Focused + long task (>= 5s): notification fires and the title/PWA badge mark it.
const longStart = performance.now() - (notify.LONG_TASK_MS + 50);
notify.notifyTaskDone('Long task', 'took a while', { startedAt: longStart });
check('notify: focused long task notifies', notes.length === 1 && notes[0].title === 'Long task');
check('notify: focused long task adds title dot', fakeDocument.title === `● (1) ${baseTitle}`, fakeDocument.title);
check('notify: focused long task sets PWA badge', badges.length === 1 && badges[0].type === 'set' && badges[0].n === 1, JSON.stringify(badges));
check('notify: icon and tag passed', notes[0].opts.icon === '/icons/icon-192.png' && notes[0].opts.tag === 'ffx-task');
docListeners.pointerdown.forEach((fn) => fn());
check('notify: interaction clears title dot', fakeDocument.title === baseTitle, fakeDocument.title);
check('notify: interaction clears PWA badge', badges.length === 2 && badges[1].type === 'clear', JSON.stringify(badges));
docListeners.keydown.forEach((fn) => fn());

// Away (hidden tab): title dot appears even for a zero-length task, then clears on return.
fakeDocument.hidden = true;
notify.notifyTaskDone('Background task', 'done');
check('notify: away notifies immediately', notes.length === 2 && notes[1].title === 'Background task');
check('notify: away sets title dot counter', fakeDocument.title === `● (1) ${baseTitle}`, fakeDocument.title);
check('notify: away sets PWA badge', badges.at(-1).type === 'set' && badges.at(-1).n === 1, JSON.stringify(badges.at(-1)));
check('notify: visibility handler registered', (docListeners.visibilitychange || []).length >= 1);
check('notify: focus handler registered', (winListeners.focus || []).length >= 1);
check('notify: blur handler registered', (winListeners.blur || []).length >= 1);

fakeDocument.hidden = false;
docListeners.visibilitychange.forEach((fn) => fn());
check('notify: returning clears title dot', fakeDocument.title === baseTitle, fakeDocument.title);
check('notify: returning clears PWA badge', badges.at(-1).type === 'clear', JSON.stringify(badges.at(-1)));

// Away again accumulates while hidden, focus clears it.
fakeDocument.hidden = true;
notify.notifyTaskDone('Second', '');
notify.notifyTaskDone('Third', '');
check('notify: unread counter accumulates', fakeDocument.title === `● (2) ${baseTitle}`, fakeDocument.title);
check('notify: badge mirrors counter', badges.at(-1).type === 'set' && badges.at(-1).n === 2, JSON.stringify(badges.at(-1)));
fakeDocument.hidden = false;
winListeners.focus.forEach((fn) => fn());
check('notify: window focus clears title dot', fakeDocument.title === baseTitle, fakeDocument.title);
check('notify: window focus clears PWA badge', badges.at(-1).type === 'clear', JSON.stringify(badges.at(-1)));

// Window blur counts as away even while the document reports itself visible.
winListeners.blur.forEach((fn) => fn());
notify.notifyTaskDone('Blurred task', '');
check('notify: window blur counts as away', fakeDocument.title === `● (1) ${baseTitle}`, fakeDocument.title);
winListeners.focus.forEach((fn) => fn());
check('notify: refocus clears blurred-task dot', fakeDocument.title === baseTitle, fakeDocument.title);

// Away without Notification permission still marks the title dot.
MockNotification.permission = 'denied';
fakeDocument.hidden = true;
const beforeDenied = notes.length;
notify.notifyTaskDone('Denied task', 'still mark dot');
check('notify: denied permission skips system note', notes.length === beforeDenied);
check('notify: denied permission still marks title dot', fakeDocument.title === `● (1) ${baseTitle}`, fakeDocument.title);
fakeDocument.hidden = false;
docListeners.visibilitychange.forEach((fn) => fn());

// Header toggle off: nothing fires.
MockNotification.permission = 'granted';
notify.setNotifyEnabled(false);
check('notify: toggle off persists', notify.notifyEnabled() === false && store.get('ffx-notify-done') === '0');
fakeDocument.hidden = true;
notify.notifyTaskDone('Muted task', '');
check('notify: disabled makes no note or dot', notes.length === beforeDenied && fakeDocument.title === baseTitle);
notify.setNotifyEnabled(true);
fakeDocument.hidden = false;

// Permission prompt path.
MockNotification.permission = 'default';
let asked = 0;
MockNotification.requestPermission = async () => { asked++; MockNotification.permission = 'granted'; return 'granted'; };
const prep = await notify.prepareTaskNotify();
check('notify: prepare asks when default', asked === 1 && prep === 'granted');
const prep2 = await notify.prepareTaskNotify();
check('notify: prepare caches granted', asked === 1 && prep2 === 'granted');

// Header button state labels.
const onState = notify.notifyButtonState();
check('notify: button state on', onState.hidden === false && onState.on === true && /Notify on/.test(onState.label), onState.label);
notify.setNotifyEnabled(false);
const offState = notify.notifyButtonState();
check('notify: button state off', offState.on === false && offState.label === '🔔 Notify me', offState.label);
notify.setNotifyEnabled(true);

console.log(`Notify tests: ${pass} passed, ${fails.length} failed`);
if (fails.length) {
  for (const f of fails) console.error('  FAIL ' + f);
  process.exit(1);
}
