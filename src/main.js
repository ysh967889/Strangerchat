import './style.css';
import { sb } from './supabase.js';
import {
  SUPABASE_URL, SUPABASE_ANON_KEY,
  USERNAME_RE, FONTS, NAME_COLORS, DEFAULT_APPEARANCE, PREF_KEY, DEFAULT_PREFS,
  SEND_GAP_MS, ROOM_MSG_MAX, HISTORY_LIMIT, CONTACT_EMAIL, REACTIONS, TYPING_IDLE_MS,
} from './config.js';
import {
  $, el, flag, cname, timeStr, detectCountry, wireDialog, alertMsg, confirmMsg, APP_URL,
} from './utils.js';
import { startDM, stopDM, mountDM, unmountDM, sendDM, toggleBlockCurrent, isBlockedCurrent, getUnread, getUnreadTotal } from './dm.js';
import { initBugs, openBugs, renderAdminBugs, renderThanks } from './bugs.js';

/* ================= STATE ================= */
const SCREENS = ['setup', 'lobby', 'room', 'settings', 'admin'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASS = 8;
const LOGIN_FN_URL = `${SUPABASE_URL}/functions/v1/login-with-username`;
const MSG_COLS = 'id,room_id,sender_id,content,created_at,reply_to,reply_uid,reply_snippet';
const USER_COLS = 'id,username,country_code,font_key,name_color,show_flag';

let loginFails = 0;
let presSubscribed = false;
let loginLockedUntil = 0;

/* getSession() sirf browser ka saved token padhta hai. Agar user Supabase se delete ho chuka ho to
   purana token FK error deta hai, isliye server se verify karke hi session maante hain. */
async function freshSession() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return { data: { session: null } };
  const { data: { user }, error } = await sb.auth.getUser();
  if (error || !user) { await sb.auth.signOut(); return { data: { session: null } }; }
  return { data: { session } };
}

const S = {
  tabs: [],
  active: null,
  me: null,
  isAdmin: false,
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

function loadPrefs() {
  try { return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREF_KEY) || '{}') }; }
  catch { return { ...DEFAULT_PREFS }; }
}
function savePrefs() {
  try { localStorage.setItem(PREF_KEY, JSON.stringify(S.prefs)); } catch { /* storage band ho to ignore */ }
}

const fontCss = key => (FONTS.find(f => f.key === key) || FONTS[0]).css;

/* ================= BASIC UI ================= */
function show(name) {
  S.screen = name;
  const loggedIn = !!S.me && name !== 'setup';
  $('siteSide').classList.toggle('hidden', !loggedIn);
  if (loggedIn) ensurePresence(); else closePresence();
  if (loggedIn) { startDM(S.me); initBugs(S.me); if (!$('sideRooms').children.length) renderSideRooms(); } else stopDM();
  for (const s of SCREENS) $('s-' + s).classList.toggle('on', s === name);
  $('topInfo').textContent = S.me && name !== 'setup' ? '@' + S.me.username : '';
}

function note(elm, text, ok = false) {
  elm.textContent = text;
  elm.className = `note ${ok ? 'ok' : 'err'}`;
  elm.classList.remove('hidden');
}

function refreshHeader() {
  if (!S.me) return;
  $('lbUser').textContent = '@' + S.me.username;
  $('lbFlag').textContent = flag(S.me.country_code);
  $('lbCountry').textContent = cname(S.me.country_code);
  $('topInfo').textContent = S.screen !== 'setup' ? '@' + S.me.username : '';
}

function clearInfo(box) { box.querySelectorAll('.sys').forEach(n => n.remove()); }
function info(text) { return el('div', 'sys', text); }
const scrollDown = id => { const b = $(id); b.scrollTop = b.scrollHeight; };

/* ================= USER CACHE + STYLING ================= */
const DEFAULT_USER = {
  username: 'user', country_code: null,
  font_key: DEFAULT_APPEARANCE.font_key, name_color: DEFAULT_APPEARANCE.name_color, show_flag: false,
};

function cacheUser(u) {
  if (!u?.id) return;
  S.users.set(u.id, {
    username: u.username,
    country_code: u.country_code,
    font_key: u.font_key || DEFAULT_APPEARANCE.font_key,
    name_color: u.name_color || DEFAULT_APPEARANCE.name_color,
    show_flag: u.show_flag !== false,
  });
}

// Ek query mein sab users. force=true ho to cache ignore karke fresh data.
async function loadUsers(ids, force = false) {
  const need = [...new Set(ids)].filter(id => force || !S.users.has(id));
  if (!need.length) return;
  const { data, error } = await sb.from('stranger_users').select(USER_COLS).in('id', need);
  if (!error) for (const u of data || []) cacheUser(u);
  for (const id of need) if (!S.users.has(id)) S.users.set(id, { ...DEFAULT_USER });
}

// Bubble ka font, username ka text, flag aur name color ek jagah se set hota hai.
// Font bubble par lagta hai, to username aur message dono usi font mein dikhte hain.
function styleBubble(b, u) {
  const d = u || DEFAULT_USER;
  b.style.fontFamily = fontCss(d.font_key);
  const who = b.querySelector('.who');
  if (who) {
    who.textContent = d.show_flag && d.country_code
      ? `${flag(d.country_code)} @${d.username}`
      : `@${d.username}`;
    who.style.color = d.name_color;
  }
}

// Jis user ka appearance badla, uske sab visible bubbles turant update
function restyleUser(uid) {
  const u = S.users.get(uid);
  if (!u) return;
  document.querySelectorAll(`#rmBody [data-uid="${uid}"]`).forEach(b => styleBubble(b, u));
}

/* ================= BOOT + AUTH-LIKE FLOW ================= */
async function boot() {
  renderSwatches();
  fillFontSelect();

  const [country, { data: { session } }] = await Promise.all([detectCountry(), freshSession()]);
  S.country = country;

  if (!session) return show('setup');
  await loadMe(session.user.id);
}

async function loadMe(uid) {
  const { data, error } = await sb.from('stranger_users').select('*').eq('id', uid).maybeSingle();
  if (error) { await alertMsg('Could not load profile: ' + error.message); return show('setup'); }
  if (!data) return show('setup');

  if (data.banned) {
    await alertMsg('Your account has been restricted.');
    await sb.auth.signOut();
    return show('setup');
  }

  applyMe(data);
  const adm = await sb.rpc('is_admin');
  S.isAdmin = adm.data === true;
  sb.rpc('touch_seen');   // guest cleanup ke liye last seen

  // country pehli baar save karo (sirf agar abhi tak nahi hai)
  if (!data.country_code && S.country) {
    const { data: d } = await sb.from('stranger_users')
      .update({ country_code: S.country }).eq('id', uid).select('*').single();
    if (d) applyMe(d);
  }
  showLobby();
}

function applyMe(data) {
  S.me = data;
  cacheUser(data);
  refreshHeader();
  trackPresence();   // room mein naya username / color turant dikhe
}

/* ================= SETUP ================= */
async function onSetup() {
  const username = $('suUser').value.trim().toLowerCase();
  const bio = $('suBio').value.trim().slice(0, 200);
  const msg = $('suMsg');

  if (!USERNAME_RE.test(username)) return note(msg, 'Username sirf a-z, 0-9, _ (3 se 20 characters).');
  if (!$('suAge').checked) return note(msg, 'You must be 18 or older to continue.');

  $('suBtn').disabled = true;
  try {
    let { data: { session } } = await freshSession();
    if (!session) {
      const { data, error } = await sb.auth.signInAnonymously();
      if (error) throw error;
      session = data.session;
    }

    // Setup beech mein ruka tha aur profile pehle se hai, to wahi use karo
    const { data: existing } = await sb.from('stranger_users')
      .select('*').eq('id', session.user.id).maybeSingle();
    if (existing) return loadMe(session.user.id);

    const { data, error } = await sb.from('stranger_users').insert({
      id: session.user.id,
      username,
      country_code: S.country,
      bio,
      age_confirmed: true,
    }).select('*').single();
    if (error) throw error;

    applyMe(data);
    showLobby();
  } catch (e) {
    note(msg, e.code === '23505' ? 'That username is already taken.' : (e.message || 'Something went wrong.'));
  } finally {
    $('suBtn').disabled = false;
  }
}

/* ================= LOBBY ================= */
function showLobby() {
  refreshHeader();
  renderThanks($('lbThanks'));
  $('lbAdmin').classList.toggle('hidden', !S.isAdmin);
  getAuthState().then(st => {
    $('lbAcc').textContent = st.linked
      ? 'Account: ' + maskEmail(st.email) + ' (you can log in with username + password)'
      : 'Guest mode: set an email and password in Settings to create an account.';
  });
  $('lbBio').value = S.me.bio || '';
  show('lobby');
}

async function onSaveBio() {
  const bio = $('lbBio').value.trim().slice(0, 200);
  const { data, error } = await sb.from('stranger_users')
    .update({ bio }).eq('id', S.me.id).select('*').single();
  if (error) return alertMsg('Could not save bio.');
  applyMe(data);
  alertMsg('Bio saved.');
}

async function onLogout() {
  const st = await getAuthState();
  const question = st.linked
    ? 'Log out? You can log back in with your username and password.'
    : 'Your guest identity will be lost because no account is linked. Continue?';
  if (!(await confirmMsg(question))) return;
  unsubscribeRoom();
  await sb.auth.signOut();
  S.me = null; S.tabs = []; S.active = null;
  S.isAdmin = false;
  S.users.clear();
  S.roomSeen.clear();
  show('setup');
}

/* ================= SETTINGS ================= */
function fillFontSelect() {
  const sel = $('stFont');
  if (sel.options.length) return;
  for (const f of FONTS) sel.append(new Option(f.label, f.key));
}

function renderSwatches() {
  const box = $('stColors');
  box.replaceChildren();
  for (const c of NAME_COLORS) {
    const b = el('button', 'swatch' + (c === S.pickColor ? ' on' : ''));
    b.type = 'button';
    b.dataset.color = c;
    b.style.background = c;
    b.title = c;
    box.append(b);
  }
}

function renderPreview() {
  const box = $('stPreview');
  box.replaceChildren();
  const u = {
    username: $('stUser').value.trim() || S.me.username,
    country_code: S.me.country_code,
    font_key: $('stFont').value,
    name_color: S.pickColor,
    show_flag: $('stFlag').checked,
  };
  const b = el('div', 'bub me');
  b.append(el('span', 'who'), document.createTextNode('Your message will look like this, in this font.'));
  styleBubble(b, u);
  box.append(b);
}

function setSettingsTab(tab) {
  document.querySelectorAll('[data-st-tab]').forEach(b => b.classList.toggle('on', b.dataset.stTab === tab));
  document.querySelectorAll('[data-st-pane]').forEach(p => p.classList.toggle('hidden', p.dataset.stPane !== tab));
}

function openSettings() {
  S.prevScreen = S.screen;
  setSettingsTab('profile');
  $('stUser').value = S.me.username;
  $('stFlag').checked = S.me.show_flag !== false;
  $('stFont').value = S.me.font_key || DEFAULT_APPEARANCE.font_key;
  S.pickColor = S.me.name_color || DEFAULT_APPEARANCE.name_color;
  $('stTime').checked = S.prefs.showTime;
  $('stCompact').checked = S.prefs.compact;
  $('stSound').checked = S.prefs.sound;
  $('dlBox').classList.add('hidden');
  renderSwatches();
  renderPreview();
  $('stUserMsg').classList.add('hidden');
  $('stAppMsg').classList.add('hidden');
  $('acMsg').classList.add('hidden');
  renderAccount();
  show('settings');
}

function closeSettings() {
  if (S.prevScreen === 'room') {
    show('room');
    renderRoomTabs();
    applyPrefs();
    $('rmInput').focus();
  } else {
    showLobby();
  }
}

async function onSaveUsername() {
  const u = $('stUser').value.trim().toLowerCase();
  const msg = $('stUserMsg');
  if (!USERNAME_RE.test(u)) return note(msg, 'Username sirf a-z, 0-9, _ (3 se 20 characters).');
  if (u === S.me.username) return note(msg, 'That is already your username.', true);

  $('stSaveUser').disabled = true;
  try {
    const { data, error } = await sb.from('stranger_users')
      .update({ username: u }).eq('id', S.me.id).select('*').single();
    if (error) throw error;
    applyMe(data);
    restyleUser(data.id);
    note(msg, 'Username badal gaya.', true);
  } catch (e) {
    note(msg, e.code === '23505' ? 'That username is already taken.' : 'Could not save username. Please try again.');
  } finally {
    $('stSaveUser').disabled = false;
  }
}

async function onSaveAppearance() {
  const btn = $('stSaveApp');
  const msg = $('stAppMsg');
  btn.disabled = true;
  try {
    const { data, error } = await sb.from('stranger_users').update({
      font_key: $('stFont').value,
      name_color: S.pickColor,
      show_flag: $('stFlag').checked,
    }).eq('id', S.me.id).select('*').single();
    if (error) throw error;
    applyMe(data);
    restyleUser(data.id);
    note(msg, 'Appearance saved.', true);
  } catch {
    note(msg, 'Could not save. Please try again.');
  } finally {
    btn.disabled = false;
  }
}

async function onReset() {
  S.pickColor = DEFAULT_APPEARANCE.name_color;
  $('stFont').value = DEFAULT_APPEARANCE.font_key;
  $('stFlag').checked = DEFAULT_APPEARANCE.show_flag;
  $('stTime').checked = DEFAULT_PREFS.showTime;
  $('stCompact').checked = DEFAULT_PREFS.compact;
  $('stSound').checked = DEFAULT_PREFS.sound;
  S.prefs = { ...DEFAULT_PREFS };
  savePrefs();
  applyPrefs();
  renderSwatches();
  renderPreview();
  await onSaveAppearance();
}

function onPrefChange() {
  S.prefs.showTime = $('stTime').checked;
  S.prefs.compact = $('stCompact').checked;
  S.prefs.sound = $('stSound').checked;
  savePrefs();
  applyPrefs();
}

function applyPrefs() {
  const body = $('rmBody');
  body.classList.toggle('compact', S.prefs.compact);
  body.classList.toggle('hide-time', !S.prefs.showTime);
}

async function onDeleteMyMsgs() {
  if (!(await confirmMsg('All your room messages will be deleted. Continue?'))) return;
  const { error } = await sb.from('stranger_room_msgs').delete().eq('sender_id', S.me.id);
  if (error) return alertMsg('Could not delete messages. Please try again.');
  // Apni open room se bhi turant hatao (baaki users ko realtime DELETE se pahunchega)
  document.querySelectorAll('#rmBody [data-uid="' + S.me.id + '"]').forEach(b => {
    S.roomSeen.delete(Number(b.dataset.mid));
    b.remove();
  });
  alertMsg('Your room messages have been deleted.');
}

/* ================= ROOMS ================= */
async function loadRoomsMeta() {
  if (S.rooms.length) return;
  const { data, error } = await sb.from('stranger_rooms').select('id,name').order('id');
  if (error) throw error;
  S.rooms = data || [];
}

/* Header tabs: rooms and private chats share the main chat screen. Each tab has a × to close it. */
const tabKey = t => t.type + t.id;
const sameTab = (a, b) => a && b && tabKey(a) === tabKey(b);
function addTab(t) { if (!S.tabs.some(x => sameTab(x, t))) S.tabs.push(t); }

async function openRoom(id) {
  try { await loadRoomsMeta(); } catch (e) { return alertMsg('Could not load rooms: ' + e.message); }
  const r = S.rooms.find(x => x.id === id);
  if (r) await activateTab({ type: 'room', id, label: r.name });
}

async function openDMTab(id, name) {
  if (id === S.me.id) return;
  await activateTab({ type: 'dm', id, name, label: '@' + name });
}

async function openDMById(id) {
  let t = S.tabs.find(x => x.type === 'dm' && x.id === id);
  if (!t) {
    const { data } = await sb.from('stranger_users').select('username').eq('id', id).maybeSingle();
    t = { type: 'dm', id, name: data?.username || 'user', label: '@' + (data?.username || 'user') };
  }
  await activateTab(t);
}

async function activateTab(t) {
  addTab(t); S.active = t;
  show('room'); renderRoomTabs();
  const dm = t.type === 'dm';
  $('rmBlock').classList.toggle('hidden', !dm);
  $('rmTyping').classList.toggle('hidden', dm);
  cancelReply();
  if (dm) {
    S.roomId = null; unsubscribeRoom();
    await mountDM(t.id, t.name, $('rmBody'));
    $('rmBlock').textContent = isBlockedCurrent() ? 'Unblock' : 'Block';
  } else {
    unmountDM(); S.roomId = t.id;
    await loadRoomData();
  }
  $('rmInput').focus();
}

async function closeTab(key) {
  const i = S.tabs.findIndex(t => tabKey(t) === key);
  if (i < 0) return;
  const wasActive = sameTab(S.tabs[i], S.active);
  S.tabs.splice(i, 1);
  if (!wasActive) return renderRoomTabs();
  const next = S.tabs[i] || S.tabs[i - 1];
  if (next) return activateTab(next);
  S.active = null; S.roomId = null; unsubscribeRoom(); unmountDM(); showLobby();
}

function renderRoomTabs() {
  const box = $('rmTabs');
  box.replaceChildren();
  for (const t of S.tabs) {
    const on = sameTab(t, S.active);
    const wrap = el('span', 'tabWrap' + (on ? ' on' : ''));
    const b = el('button', 'tab' + (on ? ' on' : ''), t.label);
    b.type = 'button'; b.dataset.tab = tabKey(t);
    const n = t.type === 'dm' && !on ? getUnread(t.id) : 0;
    if (n) b.append(el('span', 'dmDot', n > 9 ? '9+' : String(n)));
    const x = el('button', 'tabX', '×');
    x.type = 'button'; x.dataset.close = tabKey(t); x.title = 'Close ' + t.label; x.setAttribute('aria-label', 'Close ' + t.label);
    wrap.append(b, x); box.append(wrap);
  }
  $('rmName').textContent = S.active ? S.active.label : '';
}

/* Rooms list at the bottom of the Active users sidebar */
async function renderSideRooms() {
  try { await loadRoomsMeta(); } catch { return; }
  $('sideRooms').replaceChildren(...S.rooms.map(r => {
    const b = el('button', 'light roomBtn', r.name); b.type = 'button'; b.dataset.room = r.id; return b;
  }));
}

// Pehle realtime subscribe, phir history. Beech mein aaye messages dedupe ho jayenge.
async function loadRoomData() {
  const rid = S.roomId;
  unsubscribeRoom();
  S.roomSeen = new Set();
  S.reacts.clear();
  cancelReply();
  const body = $('rmBody');
  body.replaceChildren(info('Loading...'));
  applyPrefs();
  subscribeRoom(rid);
  joinTyping(rid);

  const { data, error } = await sb.from('stranger_room_msgs')
    .select(MSG_COLS)
    .eq('room_id', rid).order('id', { ascending: false }).limit(HISTORY_LIMIT);

  if (rid !== S.roomId) return;     // is beech room badal gaya
  clearInfo(body);
  if (error) return body.prepend(info('Could not load messages. Refresh the page and try again.'));

  if (!data.length) {
    if (!body.querySelector('.bub')) body.append(info('No messages yet. Send the first one!'));
    return;
  }

  await loadUsers(data.flatMap(m => m.reply_uid ? [m.sender_id, m.reply_uid] : [m.sender_id]), true);   // fresh appearance
  if (rid !== S.roomId) return;

  const frag = document.createDocumentFragment();
  for (const m of data.slice().reverse()) {
    if (S.roomSeen.has(m.id)) continue;
    S.roomSeen.add(m.id);
    frag.append(roomBubble(m));
  }
  body.prepend(frag);   // history upar, realtime wale neeche
  scrollDown('rmBody');
  loadReactions(data.map(m => m.id));
}

function roomBubble(m) {
  const mine = m.sender_id === S.me.id;
  const b = el('div', 'bub ' + (mine ? 'me' : 'them'));
  b.dataset.mid = m.id;
  b.dataset.uid = m.sender_id;
  b.append(el('span', 'who'));
  if (m.reply_to && m.reply_snippet) {
    const q = el('div', 'quote');
    q.dataset.goto = m.reply_to;
    q.append(el('b', null, '@' + (S.users.get(m.reply_uid)?.username || 'user')), document.createTextNode(' ' + m.reply_snippet));
    b.append(q);
  }
  b.append(msgContent(m.content), el('div', 'reacts'));

  const t = el('span', 't', timeStr(m.created_at));
  const act = (label, key) => { const a = el('span', 'act', label); a.dataset[key] = m.id; t.append(' ', a); };
  act('reply', 'reply');
  act('react', 'reactOpen');
  if (!mine) {
    const r = el('span', 'rp', 'report');
    r.dataset.rmsg = m.id;
    t.append(' ', r);
  }
  b.append(t);
  if (!mine && mentionsMe(m.content)) b.classList.add('mention');
  styleBubble(b, S.users.get(m.sender_id));
  renderReacts(m.id, b);
  return b;
}

function subscribeRoom(rid) {
  unsubscribeRoom();
  S.roomCh = sb.channel(`room-${rid}-${++S.chSeq}`)
    .on('postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'stranger_room_msgs', filter: `room_id=eq.${rid}` },
      p => addRoomMsg(p.new))
    .on('postgres_changes',
      { event: 'DELETE', schema: 'public', table: 'stranger_room_msgs' },
      p => removeRoomMsg(p.old?.id))
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'stranger_reactions' },
      p => onReactEvent(p.new, true))
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'stranger_reactions' },
      p => onReactEvent(p.old, false))
    .on('postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'stranger_mod_events' },
      p => removeRoomMsg(p.new?.msg_id))
    .on('postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'stranger_users' },
      p => onUserUpdate(p.new))
    .subscribe();
}

/* ---------- site-wide presence (active users) ---------- */
function ensurePresence() {
  if (S.presCh || !S.me) return;
  S.presCh = sb.channel(`site-presence-${++S.chSeq}`, { config: { presence: { key: S.me.id } } })
    .on('presence', { event: 'sync' }, () => renderOnline())
    .subscribe(status => {
      if (status === 'SUBSCRIBED') { presSubscribed = true; trackPresence(); }
    });
}

function closePresence() {
  presSubscribed = false;
  if (S.presCh) { sb.removeChannel(S.presCh); S.presCh = null; }
  $('onlineList').replaceChildren();
  $('onlineCount').textContent = '0';
}

// Apni maujoodgi batao (username / color badle to bhi update)
async function trackPresence() {
  if (!presSubscribed || !S.presCh || !S.me) return;
  await S.presCh.track({
    id: S.me.id,
    username: S.me.username,
    country_code: S.me.country_code,
    show_flag: S.me.show_flag !== false,
    name_color: S.me.name_color,
  });
}

function renderOnline() {
  if (!S.presCh || !S.me) return;
  const state = S.presCh.presenceState();
  const users = new Map();
  for (const metas of Object.values(state)) {
    for (const m of metas) if (m.id) users.set(m.id, m);
  }
  const list = [...users.values()].sort((a, b) => a.username.localeCompare(b.username));

  $('onlineCount').textContent = list.length;
  const box = $('onlineList');
  box.replaceChildren();
  if (!list.length) return box.append(info('Nobody is online'));

  for (const u of list) {
    const row = el('div', 'onlineItem');
    row.dataset.uid = u.id; row.dataset.name = u.username;
    const name = el('span', 'onlineName',
      `${u.show_flag && u.country_code ? flag(u.country_code) + ' ' : ''}@${u.username}${u.id === S.me.id ? ' (you)' : ''}`);
    name.style.color = u.name_color || '';
    row.append(el('span', 'onlineDot'), name);
    const n = getUnread(u.id);
    if (n) { const d = el('span', 'dmDot', n > 9 ? '9+' : String(n)); d.title = 'Unread messages. Click to open.'; row.append(d); }
    box.append(row);
  }
}

function unsubscribeRoom() {
  leaveTyping();
  if (S.roomCh) { sb.removeChannel(S.roomCh); S.roomCh = null; }
}

async function addRoomMsg(m) {
  if (!S.me || m.room_id !== S.roomId || S.roomSeen.has(m.id)) return;
  S.roomSeen.add(m.id);
  const rid = S.roomId;
  await loadUsers(m.reply_uid ? [m.sender_id, m.reply_uid] : [m.sender_id]);
  if (rid !== S.roomId) return;     // room badal gaya
  const body = $('rmBody');
  clearInfo(body);
  body.append(roomBubble(m));
  scrollDown('rmBody');
  if (m.sender_id !== S.me.id && mentionsMe(m.content) && S.prefs.sound) beep();
}

function removeRoomMsg(id) {
  if (id == null) return;
  S.roomSeen.delete(id);
  document.querySelector(`#rmBody [data-mid="${id}"]`)?.remove();
}

// Kisi user ne username / font / color / flag badla
function onUserUpdate(row) {
  if (!row?.id) return;
  if (row.id === S.me?.id) {
    applyMe({ ...S.me, ...row });
  } else if (S.users.has(row.id)) {
    cacheUser({ ...S.users.get(row.id), ...row, id: row.id });
  } else {
    return;
  }
  restyleUser(row.id);
}

async function sendRoomMsg() {
  if (S.sending) return;
  const input = $('rmInput');
  const text = input.value.trim().slice(0, ROOM_MSG_MAX);
  if (!text) return;

  const now = Date.now();
  if (now - S.lastSend < SEND_GAP_MS) return;
  S.lastSend = now;

  if (S.active?.type === 'dm') {
    input.value = '';
    if (!(await sendDM(text))) input.value = text;
    return;
  }

  S.sending = true;
  $('rmSend').disabled = true;
  input.value = '';
  try {
    const { data, error } = await sb.from('stranger_room_msgs')
      .insert({ room_id: S.roomId, sender_id: S.me.id, content: text, reply_to: S.replyTo?.id ?? null })
      .select(MSG_COLS).single();

    if (error) {
      input.value = text;
      return alertMsg(error.code === '42501'
        ? 'You cannot post in this room (account restricted).'
        : (error.message || '').includes('rate_limited')
          ? 'You are sending messages too fast. Please wait a moment.'
          : 'Message was not sent. Please try again.');
    }
    cancelReply();
    stopTyping();
    await addRoomMsg(data);   // turant dikhao; realtime duplicate ko skip karega
  } finally {
    S.sending = false;
    $('rmSend').disabled = false;
    input.focus();
  }
}

async function onReportRoomMsg(e) {
  const r = e.target.closest('[data-rmsg]');
  if (!r) return;
  if (!(await confirmMsg('Report this message?'))) return;

  const { error } = await sb.rpc('report_room_msg', { p_msg: Number(r.dataset.rmsg) });
  if (error) return alertMsg('Could not send the report. Please try again.');

  r.removeAttribute('data-rmsg');
  r.textContent = 'reported';
  await alertMsg('Reported. Thank you.');
}

/* ================= ACCOUNT (email link + username login) ================= */
const maskEmail = e => (e || '').replace(/^(.).*(@.*)$/, (_, a, d) => a + '***' + d);

async function getAuthState() {
  const { data: { user } } = await sb.auth.getUser();
  return {
    linked: !!user?.email,          // email + password set ho chuka hai
    email: user?.email || null,
    pending: user?.new_email || null, // confirmation ka wait
  };
}

function friendlyAuthError(e) {
  const m = (e?.message || '').toLowerCase();
  if (m.includes('already')) return 'This email is already used by another account.';
  if (m.includes('password')) return `Password is too weak or shorter than ${MIN_PASS} characters.`;
  if (m.includes('rate') || m.includes('too many')) return 'Too many attempts. Please try again later.';
  return 'Something went wrong: ' + (e?.message || 'please try again.');
}

async function renderAccount() {
  const st = await getAuthState();
  $('acStatus').textContent = st.linked
    ? `Account linked: ${maskEmail(st.email)}`
    : 'Guest account: no email or password set.';
  $('acPending').classList.toggle('hidden', !st.pending);
  if (st.pending) $('acPending').textContent = `Confirmation pending: ${maskEmail(st.pending)}. Email ka link kholein.`;
  $('acGuest').classList.toggle('hidden', st.linked);
  $('acLinked').classList.toggle('hidden', !st.linked);
}

// Guest ko email + password se link karo. Supabase confirmation link bhejta hai.
async function onCreateAccount() {
  const email = $('acEmail').value.trim().toLowerCase();
  const p1 = $('acPass1').value;
  const p2 = $('acPass2').value;
  const msg = $('acMsg');
  if (!EMAIL_RE.test(email)) return note(msg, 'Please enter a valid email.');
  if (p1.length < MIN_PASS) return note(msg, `Password must be at least ${MIN_PASS} characters.`);
  if (p1 !== p2) return note(msg, 'The two passwords do not match.');

  $('acCreate').disabled = true;
  try {
    const { error } = await sb.auth.updateUser({ email, password: p1 }, { emailRedirectTo: APP_URL });
    if (error) throw error;
    $('acPass1').value = '';
    $('acPass2').value = '';
    note(msg, `A confirmation link was sent to ${maskEmail(email)}. Your account will be linked once you open it.`, true);
    await renderAccount();
  } catch (e) {
    note(msg, friendlyAuthError(e));
  } finally {
    $('acCreate').disabled = false;
  }
}

async function onChangePassword() {
  const p1 = $('acNewPass1').value;
  const p2 = $('acNewPass2').value;
  const msg = $('acMsg');
  if (p1.length < MIN_PASS) return note(msg, `Password must be at least ${MIN_PASS} characters.`);
  if (p1 !== p2) return note(msg, 'The two passwords do not match.');

  $('acChangePass').disabled = true;
  try {
    const { error } = await sb.auth.updateUser({ password: p1 });
    if (error) throw error;
    $('acNewPass1').value = '';
    $('acNewPass2').value = '';
    note(msg, 'Password badal gaya.', true);
  } catch (e) {
    note(msg, friendlyAuthError(e));
  } finally {
    $('acChangePass').disabled = false;
  }
}

// Setup screen ke andar tabs: guest | login | signup
function setAuthTab(name) {
  document.querySelectorAll('[data-auth-tab]').forEach(b =>
    b.classList.toggle('on', b.dataset.authTab === name));
  for (const t of ['guest', 'login', 'signup']) $('tab-' + t).classList.toggle('hidden', t !== name);
  show('setup');
}

function showLogin() {
  $('liUser').value = '';
  $('liPass').value = '';
  $('liMsg').classList.add('hidden');
  setAuthTab('login');
  $('liUser').focus();
}

// Sign up = guest session + username + email/password link (confirmation mail jata hai)
async function onSignup() {
  const username = $('snUser').value.trim().toLowerCase();
  const email = $('snEmail').value.trim().toLowerCase();
  const p1 = $('snPass1').value;
  const p2 = $('snPass2').value;
  const bio = $('snBio').value.trim().slice(0, 200);
  const msg = $('snMsg');

  if (!USERNAME_RE.test(username)) return note(msg, 'Username sirf a-z, 0-9, _ (3 se 20 characters).');
  if (!EMAIL_RE.test(email)) return note(msg, 'Please enter a valid email.');
  if (p1.length < MIN_PASS) return note(msg, `Password must be at least ${MIN_PASS} characters.`);
  if (p1 !== p2) return note(msg, 'The two passwords do not match.');
  if (!$('snAge').checked) return note(msg, 'You must be 18 or older to continue.');

  $('snBtn').disabled = true;
  try {
    let { data: { session } } = await freshSession();
    if (session) {
      const st = await getAuthState();
      if (st.linked) return note(msg, 'You are already logged in to an account. Please log out first.');
    } else {
      const { data, error } = await sb.auth.signInAnonymously();
      if (error) throw error;
      session = data.session;
    }

    const uid = session.user.id;
    const { data: existing } = await sb.from('stranger_users').select('id').eq('id', uid).maybeSingle();
    const profile = { username, bio, country_code: S.country, age_confirmed: true };
    const { error: pErr } = existing
      ? await sb.from('stranger_users').update(profile).eq('id', uid)
      : await sb.from('stranger_users').insert({ id: uid, ...profile });
    if (pErr) throw pErr;

    const { error: lErr } = await sb.auth.updateUser(
      { email, password: p1 }, { emailRedirectTo: APP_URL });
    if (lErr) throw lErr;

    $('snPass1').value = '';
    $('snPass2').value = '';
    $('liUser').value = username;
    note(msg, `A confirmation link was sent to ${maskEmail(email)}. After opening it, log in from the Login tab.`, true);
  } catch (e) {
    note(msg, e.code === '23505' ? 'That username is already taken.' : friendlyAuthError(e));
  } finally {
    $('snBtn').disabled = false;
  }
}

// Username + password. Server function email dhoondh kar login karta hai (email browser ko nahi milta).
async function onLogin() {
  const username = $('liUser').value.trim().toLowerCase();
  const password = $('liPass').value;
  const msg = $('liMsg');
  if (!USERNAME_RE.test(username) || !password) return note(msg, 'Please enter both username and password.');
  if (Date.now() < loginLockedUntil) {
    const secs = Math.ceil((loginLockedUntil - Date.now()) / 1000);
    return note(msg, `Too many failed attempts. Try again in ${secs} seconds.`);
  }

  $('liBtn').disabled = true;
  try {
    const res = await fetch(LOGIN_FN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify({ username, password }),
    });
    const body = await res.json().catch(() => ({}));

    if (!res.ok || !body.access_token) {
      loginFails++;
      if (loginFails >= 5) { loginLockedUntil = Date.now() + 60_000; loginFails = 0; }
      return note(msg, body.error === 'email_not_confirmed'
        ? 'Please open the confirmation link sent to your email first.'
        : 'Incorrect username or password.');
    }

    loginFails = 0;
    const { data, error } = await sb.auth.setSession({
      access_token: body.access_token,
      refresh_token: body.refresh_token,
    });
    if (error) throw error;
    $('liPass').value = '';
    await loadMe(data.user.id);
  } catch {
    note(msg, 'Login failed. Check your internet connection and try again.');
  } finally {
    $('liBtn').disabled = false;
  }
}

/* ================= ROOM EXTRAS: mention, links, reactions, reply, typing, profile ================= */
const URL_RE = /\b((?:https?:\/\/|www\.)[^\s<>"']+)/gi;
const mentionsMe = text => new RegExp(`(^|[^a-z0-9_])@${S.me.username}(?![a-z0-9_])`, 'i').test(text);

let actx = null;
function beep() {
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain(), t = actx.currentTime;
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.001, t);
    g.gain.exponentialRampToValueAtTime(0.2, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
    o.connect(g).connect(actx.destination);
    o.start(t); o.stop(t + 0.26);
  } catch { /* sound na chale to chup-chaap ignore */ }
}

// Links default mein blocked: sirf label dikhta hai, click par warning ke baad hi khulta hai
function msgContent(text) {
  const box = el('span', 'txt');
  let last = 0;
  for (const mt of text.matchAll(URL_RE)) {
    const url = mt[1].replace(/[.,!?;:)\]]+$/, '');
    addText(box, text.slice(last, mt.index));
    const l = el('button', 'lnk', '🔗 link hidden (click to view)');
    l.type = 'button';
    l.dataset.url = url;
    box.append(l);
    last = mt.index + url.length;
  }
  addText(box, text.slice(last));
  return box;
}

function addText(box, str) {
  for (const part of str.split(/(@[a-z0-9_]{3,20})/g)) {
    if (!part) continue;
    if (/^@[a-z0-9_]{3,20}$/.test(part)) box.append(el('span', part.slice(1) === S.me.username ? 'tag meTag' : 'tag', part));
    else box.append(document.createTextNode(part));
  }
}

async function openLink(raw) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw); } catch { return alertMsg('This link is not valid.'); }
  if (!['http:', 'https:'].includes(u.protocol)) return;
  const ok = await confirmMsg(`This is an external link (${u.hostname}).\nBeware of scams and phishing: never share passwords, OTPs or money.\n\n${u.href}\n\nOpen it?`);
  if (ok) window.open(u.href, '_blank', 'noopener,noreferrer');
}

/* ---------- reactions ---------- */
function setReact(mid, emo, uid, on) {
  let m = S.reacts.get(mid);
  if (!m) S.reacts.set(mid, m = new Map());
  let set = m.get(emo);
  if (!set) m.set(emo, set = new Set());
  if (on) set.add(uid); else set.delete(uid);
}

function renderReacts(mid, bubble) {
  const b = bubble || document.querySelector(`#rmBody [data-mid="${mid}"]`);
  const box = b?.querySelector('.reacts');
  if (!box) return;
  box.replaceChildren();
  for (const [emo, set] of S.reacts.get(mid) || []) {
    if (!set.size) continue;
    const c = el('button', 'react' + (set.has(S.me.id) ? ' mine' : ''), `${emo} ${set.size}`);
    c.type = 'button';
    c.dataset.emoji = emo;
    c.dataset.mid = mid;
    box.append(c);
  }
}

async function loadReactions(ids) {
  if (!ids.length) return;
  const { data } = await sb.from('stranger_reactions').select('msg_id,user_id,emoji').in('msg_id', ids);
  for (const r of data || []) setReact(r.msg_id, r.emoji, r.user_id, true);
  for (const id of ids) renderReacts(id);
}

function onReactEvent(row, on) {
  if (!row || !document.querySelector(`#rmBody [data-mid="${row.msg_id}"]`)) return;
  setReact(row.msg_id, row.emoji, row.user_id, on);
  renderReacts(row.msg_id);
}

async function toggleReact(mid, emo) {
  const has = !!S.reacts.get(mid)?.get(emo)?.has(S.me.id);
  setReact(mid, emo, S.me.id, !has);          // turant dikhao, fail hua to wapas
  renderReacts(mid);
  const row = { msg_id: mid, user_id: S.me.id, emoji: emo };
  const { error } = has
    ? await sb.from('stranger_reactions').delete().match(row)
    : await sb.from('stranger_reactions').insert(row);
  if (error) {
    setReact(mid, emo, S.me.id, has);
    renderReacts(mid);
    if ((error.message || '').includes('rate_limited')) alertMsg('Too many reactions. Please wait a moment.');
  }
}

function togglePicker(b, mid) {
  const open = b.querySelector('.picker');
  document.querySelectorAll('#rmBody .picker').forEach(p => p.remove());
  if (open) return;
  const p = el('div', 'picker');
  for (const emo of REACTIONS) {
    const x = el('button', 'react', emo);
    x.type = 'button';
    x.dataset.emoji = emo;
    x.dataset.mid = mid;
    p.append(x);
  }
  b.querySelector('.reacts').after(p);
}

/* ---------- reply ---------- */
function startReply(b) {
  const name = S.users.get(b.dataset.uid)?.username || 'user';
  S.replyTo = { id: Number(b.dataset.mid) };
  $('rmReplyText').textContent = `Reply to @${name}: ${b.querySelector('.txt').textContent.slice(0, 60)}`;
  $('rmReply').classList.remove('hidden');
  $('rmInput').focus();
}

function cancelReply() {
  S.replyTo = null;
  $('rmReply').classList.add('hidden');
}

function gotoMsg(id) {
  const t = document.querySelector(`#rmBody [data-mid="${id}"]`);
  if (!t) return;
  t.scrollIntoView({ block: 'center' });
  t.classList.add('flash');
  setTimeout(() => t.classList.remove('flash'), 1200);
}

/* ---------- typing indicator (presence) ---------- */
function joinTyping(rid) {
  leaveTyping();
  S.typCh = sb.channel(`typing-${rid}-${++S.chSeq}`, { config: { presence: { key: S.me.id } } })
    .on('presence', { event: 'sync' }, renderTyping)
    .subscribe();
}

function leaveTyping() {
  clearTimeout(S.typTimer);
  S.typing = false;
  if (S.typCh) { sb.removeChannel(S.typCh); S.typCh = null; }
  $('rmTyping').textContent = '';
}

function trackTyping(on) {
  if (S.typCh && S.typCh.state === 'joined') S.typCh.track({ typing: on, username: S.me.username }).catch(() => {});
}

function stopTyping() {
  clearTimeout(S.typTimer);
  if (S.typing) { S.typing = false; trackTyping(false); }
}

function onTypingInput() {
  if (S.active?.type === 'dm') return;
  if (!$('rmInput').value.trim()) return stopTyping();
  if (!S.typing) { S.typing = true; trackTyping(true); }
  clearTimeout(S.typTimer);
  S.typTimer = setTimeout(stopTyping, TYPING_IDLE_MS);
}

function renderTyping() {
  if (!S.typCh) return;
  const names = [];
  for (const [id, metas] of Object.entries(S.typCh.presenceState())) {
    if (id !== S.me.id && metas.some(m => m.typing)) {
      names.push('@' + (S.users.get(id)?.username || String(metas[0].username || 'user')).slice(0, 20));
    }
  }
  $('rmTyping').textContent = !names.length ? ''
    : names.length === 1 ? `${names[0]} is typing...`
    : names.length === 2 ? `${names[0]} and ${names[1]} are typing...`
    : 'Several people are typing...';
}

/* ---------- profile popup ---------- */
let pfUser = null, pfUid = null;
async function openProfile(uid) {
  const { data } = await sb.from('stranger_users')
    .select('username,country_code,bio,created_at,show_flag,name_color').eq('id', uid).maybeSingle();
  if (!data) return alertMsg('Profile not found.');
  pfUser = data.username; pfUid = uid;
  $('pfName').textContent = '@' + data.username;
  $('pfName').style.color = data.name_color || '';
  $('pfCountry').textContent = data.show_flag !== false && data.country_code
    ? `${flag(data.country_code)} ${cname(data.country_code)}` : 'Country hidden';
  $('pfBio').textContent = data.bio || 'No bio yet.';
  $('pfJoined').textContent = 'Joined ' + new Date(data.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  $('pfDM').classList.toggle('hidden', uid === S.me.id);
  $('pfMention').classList.toggle('hidden', uid === S.me.id || S.screen !== 'room');
  $('pf').classList.remove('hidden');
}

const closeProfile = () => $('pf').classList.add('hidden');

function onRoomClick(e) {
  const t = e.target;
  if (t.closest('[data-rmsg]')) return onReportRoomMsg(e);
  const b = t.closest('.bub');
  const emo = t.closest('[data-emoji]');
  if (emo) { b?.querySelector('.picker')?.remove(); return toggleReact(Number(emo.dataset.mid), emo.dataset.emoji); }
  const ro = t.closest('[data-react-open]');
  if (ro && b) return togglePicker(b, Number(ro.dataset.reactOpen));
  if (t.closest('[data-reply]') && b) return startReply(b);
  const lnk = t.closest('.lnk');
  if (lnk) return openLink(lnk.dataset.url);
  const q = t.closest('[data-goto]');
  if (q) return gotoMsg(q.dataset.goto);
  if (t.closest('.who') && b) return openProfile(b.dataset.uid);
}

/* ---------- account delete (mail + ownership code) ---------- */
async function onRequestDeletion() {
  if (!(await confirmMsg('Generate a deletion code? This is only a request: your account is deleted only after you email the code and an admin verifies it.'))) return;
  const reason = $('dlReason').value.trim();
  const { data: code, error } = await sb.rpc('request_account_deletion', { p_reason: reason });
  if (error) return alertMsg('Could not create the code. Please try again.');

  const box = $('dlBox');
  box.replaceChildren();
  box.className = 'note ok';
  box.append(document.createTextNode('Aapka deletion code: '), el('b', null, code),
    document.createTextNode(' (valid for 7 days). Include this code and a reason in your email. If your account is linked to an email, send it from that address. '));
  if (CONTACT_EMAIL) {
    const body = `Username: @${S.me.username}\nDeletion code: ${code}\nReason: ${reason || '(write here)'}\n\nI am the owner of this account and want it permanently deleted.`;
    const a = el('a', null, 'Mail bhejein');
    a.href = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent('Account deletion request: @' + S.me.username)}&body=${encodeURIComponent(body)}`;
    box.append(a);
  } else {
    box.append(document.createTextNode('(The site contact email is not set: add VITE_CONTACT_EMAIL to .env.)'));
  }
}

/* ---------- admin: deletion requests ---------- */
async function loadDeletion() {
  const box = $('adList');
  const code = $('adCode').value.trim();
  box.replaceChildren();
  if (!code) return box.append(info('Enter the deletion code from the email above.'));
  const { data, error } = await sb.rpc('admin_deletion_lookup', { p_code: code });
  if (error) return box.append(info('Could not load: ' + error.message));
  if (!data.length) return box.append(info('This code is wrong or was not found.'));
  const r = data[0];
  const card = el('div', 'modItem');
  const head = el('div', 'modHead');
  head.append(document.createTextNode('@' + r.username));
  if (r.expired) head.append(el('span', 'pill red', 'code expired'));
  card.append(head,
    el('div', 'modMeta', `Email: ${r.email || 'Guest (no email)'} · Joined ${fmtDT(r.joined)} · Requested ${fmtDT(r.requested)}`),
    el('div', 'modMsg', r.reason || '(no reason given)'));
  const row = el('div', 'row start');
  if (!r.expired) { const d = el('button', 'danger-btn', 'Delete account permanently'); d.dataset.act = 'delacct'; d.dataset.code = code; row.append(d); }
  card.append(row);
  box.append(card);
}

async function deleteAccount(btn) {
  if (!(await confirmMsg('This account, its messages and reactions will be deleted permanently. Are you sure?'))) return;
  btn.disabled = true;
  const { error } = await sb.rpc('admin_delete_account', { p_code: btn.dataset.code });
  if (error) {
    btn.disabled = false;
    return alertMsg(error.message.includes('code_expired') ? 'The code has expired.'
      : error.message.includes('cannot_delete_admin') ? 'An admin account cannot be deleted.' : 'Delete failed: ' + error.message);
  }
  $('adCode').value = '';
  await alertMsg('The account has been deleted.');
  loadAdminList();
}

/* ================= ADMIN MODERATION ================= */
// Asli permission server par hai (is_admin + RPC checks). Ye UI sirf admin ko dikhta hai.
const ROOM_NAMES = { 1: 'General', 2: 'International', 3: 'Pakistani' };
const fmtDT = iso => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function openAdmin() {
  if (!S.isAdmin) return;
  show('admin');
  setAdminTab(S.adminTab);
}

function setAdminTab(tab) {
  S.adminTab = tab;
  document.querySelectorAll('[data-ad-tab]').forEach(b => b.classList.toggle('on', b.dataset.adTab === tab));
  $('ad-reports').classList.toggle('hidden', tab !== 'reports');
  $('ad-users').classList.toggle('hidden', tab !== 'users');
  $('ad-del').classList.toggle('hidden', tab !== 'deletions');
  $('ad-bugs').classList.toggle('hidden', tab !== 'bugs');
  $('adList').classList.toggle('hidden', tab === 'bugs');
  loadAdminList();
}

async function loadAdminList() {
  if (S.adminTab === 'bugs') return renderAdminBugs($('ad-bugs'));
  const box = $('adList');
  box.replaceChildren(info('Loading...'));
  if (S.adminTab === 'deletions') return loadDeletion();
  const reports = S.adminTab === 'reports';
  const { data, error } = reports
    ? await sb.rpc('admin_reports', { p_status: $('adStatus').value })
    : await sb.rpc('admin_users', {
        p_query: $('adQuery').value.trim().toLowerCase().replace(/[^a-z0-9_]/g, ''),
        p_only_banned: $('adBanned').checked,
      });
  box.replaceChildren();
  if (error) return box.append(info('Could not load: ' + (error.message === 'not_admin' ? 'You are not an admin.' : error.message)));
  if (!data.length) return box.append(info(reports ? 'No reports.' : 'No users found.'));
  for (const row of data) box.append(reports ? reportCard(row) : userCard(row));
}

function modBtn(label, cls, action, row) {
  const b = el('button', cls, label);
  b.dataset.act = action;
  b.dataset.uid = row.user_id;
  if (row.message_id != null) b.dataset.mid = row.message_id;
  return b;
}

function reportCard(r) {
  const card = el('div', 'modItem');
  const head = el('div', 'modHead');
  head.append(document.createTextNode('@' + r.username));
  if (r.banned) head.append(el('span', 'pill red', 'banned'));
  if (r.hidden) head.append(el('span', 'pill amber', 'hidden'));
  if (r.deleted) head.append(el('span', 'pill', 'message deleted'));
  card.append(head);
  card.append(el('div', 'modMeta',
    `${r.reports} report${r.reports > 1 ? 's' : ''} · ${ROOM_NAMES[r.room_id] || 'Room ' + r.room_id} · ${fmtDT(r.last_reported)}`));
  card.append(el('div', 'modMsg', r.content || '(content not found)'));

  const row = el('div', 'row start');
  if ($('adStatus').value === 'open') row.append(modBtn('Dismiss', 'light', 'dismiss', r));
  if (!r.deleted) {
    row.append(r.hidden ? modBtn('Unhide', 'light', 'unhide', r) : modBtn('Hide', 'light', 'hide', r));
    row.append(modBtn('Delete', 'danger-btn', 'delete', r));
  }
  row.append(r.banned ? modBtn('Unban user', 'light', 'unban', r) : modBtn('Ban user', 'danger-btn', 'ban', r));
  card.append(row);
  return card;
}

function userCard(u) {
  const card = el('div', 'modItem');
  const head = el('div', 'modHead');
  head.append(document.createTextNode('@' + u.username));
  if (u.banned) head.append(el('span', 'pill red', 'banned'));
  card.append(head);
  card.append(el('div', 'modMeta', `Open reports: ${u.open_reports} · Messages: ${u.msgs} · Joined ${fmtDT(u.created_at)}`));
  const row = el('div', 'row start');
  row.append(u.banned ? modBtn('Unban', 'light', 'unban', u) : modBtn('Ban', 'danger-btn', 'ban', u));
  card.append(row);
  return card;
}

async function onAdminAction(e) {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const { act, uid } = b.dataset;
  if (act === 'delacct') return deleteAccount(b);
  const mid = b.dataset.mid != null ? Number(b.dataset.mid) : null;
  const ask = {
    delete: 'This message will be deleted permanently. Continue?',
    ban: 'Ban this user? They will not be able to send or read room messages.',
    unban: 'Unban this user? Their old open reports will be dismissed.',
    hide: 'Hide this message from everyone? (You can unhide it later.)',
  }[act];
  if (ask && !(await confirmMsg(ask))) return;

  b.disabled = true;
  const { error } = (act === 'ban' || act === 'unban')
    ? await sb.rpc('admin_set_ban', { p_user: uid, p_banned: act === 'ban' })
    : await sb.rpc('admin_review', { p_message: mid, p_reported: uid, p_action: act });
  if (error) {
    b.disabled = false;
    return alertMsg(error.message.includes('cannot_ban_admin') ? 'You cannot ban an admin.' : 'Action failed: ' + error.message);
  }
  loadAdminList();
}

/* ================= EVENT WIRING ================= */
wireDialog();

$('suBtn').onclick = onSetup;
document.querySelectorAll('[data-auth-tab]').forEach(b =>
  b.addEventListener('click', () => setAuthTab(b.dataset.authTab)));
$('snBtn').onclick = onSignup;
$('liBtn').onclick = onLogin;
$('liPass').addEventListener('keydown', e => { if (e.key === 'Enter') onLogin(); });
$('acCreate').onclick = onCreateAccount;
$('acChangePass').onclick = onChangePassword;
$('lbSaveBio').onclick = onSaveBio;
$('lbLogout').onclick = onLogout;
$('lbSettings').onclick = openSettings;
document.querySelectorAll('[data-st-tab]').forEach(b => b.addEventListener('click', () => setSettingsTab(b.dataset.stTab)));
$('lbAdmin').onclick = openAdmin;
$('adBack').onclick = showLobby;
$('adStatus').onchange = loadAdminList;
$('adBanned').onchange = loadAdminList;
$('adSearch').onclick = loadAdminList;
$('adQuery').addEventListener('keydown', e => { if (e.key === 'Enter') loadAdminList(); });
$('adList').addEventListener('click', onAdminAction);
document.querySelectorAll('[data-ad-tab]').forEach(b => b.addEventListener('click', () => setAdminTab(b.dataset.adTab)));

document.querySelectorAll('[data-open-room]').forEach(b =>
  b.addEventListener('click', () => openRoom(Number(b.dataset.openRoom))));

$('rmBack').onclick = () => { unsubscribeRoom(); unmountDM(); S.active = null; S.roomId = null; showLobby(); };
$('rmBlock').onclick = async () => { await toggleBlockCurrent(); $('rmBlock').textContent = isBlockedCurrent() ? 'Unblock' : 'Block'; };
$('sideRooms').addEventListener('click', e => { const b = e.target.closest('[data-room]'); if (b) openRoom(Number(b.dataset.room)); });
window.addEventListener('dm-open', e => openDMById(e.detail.id));
window.addEventListener('dm-incoming', async e => {
  const id = e.detail.id;
  if (!S.tabs.some(t => t.type === 'dm' && t.id === id)) {
    const { data } = await sb.from('stranger_users').select('username').eq('id', id).maybeSingle();
    addTab({ type: 'dm', id, name: data?.username || 'user', label: '@' + (data?.username || 'user') });
  }
  if (S.screen === 'room') renderRoomTabs();
});
$('rmSettings').onclick = openSettings;
$('rmTabs').addEventListener('click', e => {
  const x = e.target.closest('[data-close]');
  if (x) return closeTab(x.dataset.close);
  const b = e.target.closest('[data-tab]');
  const t = b && S.tabs.find(t => tabKey(t) === b.dataset.tab);
  if (t && !sameTab(t, S.active)) activateTab(t);
});
$('rmSend').onclick = sendRoomMsg;
$('rmInput').addEventListener('keydown', e => { if (e.key === 'Enter') sendRoomMsg(); });
$('rmBody').addEventListener('click', onRoomClick);
$('rmInput').addEventListener('input', onTypingInput);
$('rmReplyX').onclick = cancelReply;
$('stSound').onchange = onPrefChange;
$('dlReq').onclick = onRequestDeletion;
$('adCheck').onclick = loadAdminList;
$('adCode').addEventListener('keydown', e => { if (e.key === 'Enter') loadAdminList(); });
$('pfClose').onclick = closeProfile;
$('pf').addEventListener('click', e => { if (e.target.id === 'pf') closeProfile(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeProfile(); });
$('pfDM').onclick = () => { const id = pfUid, n = pfUser; closeProfile(); openDMTab(id, n); };
$('pfMention').onclick = () => { const i = $('rmInput'); i.value += (i.value && !i.value.endsWith(' ') ? ' ' : '') + '@' + pfUser + ' '; closeProfile(); i.focus(); };
$('onlineList').addEventListener('click', e => {
  const r = e.target.closest('[data-uid]'); if (!r) return;
  if (e.target.closest('.dmDot')) return openDMTab(r.dataset.uid, r.dataset.name);
  openProfile(r.dataset.uid);
});
window.addEventListener('dm-unread', () => {
  const t = getUnreadTotal(); const b = $('dmTotal');
  b.textContent = t > 99 ? '99+' : t; b.classList.toggle('hidden', !t);
  renderOnline();
  if (S.screen === 'room') renderRoomTabs();
});
$('lbBugReport').onclick = () => openBugs('report');
$('lbBugResolver').onclick = () => openBugs('resolved');
document.querySelector('#siteSide .sideHead').addEventListener('click', () => $('siteSide').classList.toggle('open'));

$('stBack').onclick = closeSettings;
$('stSaveUser').onclick = onSaveUsername;
$('stSaveApp').onclick = onSaveAppearance;
$('stReset').onclick = onReset;
$('stDelMsgs').onclick = onDeleteMyMsgs;
$('stTime').onchange = onPrefChange;
$('stCompact').onchange = onPrefChange;
$('stFont').onchange = renderPreview;
$('stFlag').onchange = renderPreview;
$('stUser').addEventListener('input', renderPreview);
$('stColors').addEventListener('click', e => {
  const b = e.target.closest('[data-color]');
  if (!b) return;
  S.pickColor = b.dataset.color;
  renderSwatches();
  renderPreview();
});

boot();
