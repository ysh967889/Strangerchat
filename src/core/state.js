/* App ka shared state aur device preferences. */
import { PREF_KEY, DEFAULT_PREFS } from './config.js';

function loadPrefs() {
  try { return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREF_KEY) || '{}') }; }
  catch { return { ...DEFAULT_PREFS }; }
}

export const S = {
  tabs: [],
  active: null,
  me: null,
  recoveryMode: location.hash.includes('type=recovery'),   // password reset link se aaye
  isAdmin: false,
  isMod: false,
  adminTab: 'reports',
  country: null,
  screen: 'setup',
  prevScreen: 'lobby',

  rooms: [],
  roomId: 1,
  roomCh: null,
  chSeq: 0,
  roomSeen: new Set(),

  users: new Map(),     // user id -> appearance { username, country_code, font_key, name_color, show_flag }
  lastSend: 0,
  sending: false,
  replyTo: null,        // { id } jis message ka reply likh rahe hain
  reacts: new Map(),    // msg id -> Map(emoji -> Set(user ids))
  typCh: null, typTimer: null, typing: false,

  prefs: loadPrefs(),   // device-level: time, compact
  pickColor: null,      // settings mein chuna hua name color
};

export function savePrefs() {
  try { localStorage.setItem(PREF_KEY, JSON.stringify(S.prefs)); } catch { /* storage band ho to ignore */ }
}
