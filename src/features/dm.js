import { sb } from '../core/supabase.js';
import { $, el, timeStr, confirmMsg, alertMsg, flag } from '../ui/dom.js';

/* Telegram-style private chats (Phase 1).
   Screen: #s-chats (left = chat list + search, right = conversation).
   main.js calls startDM/stopDM on login/logout, openChatWith() to open a chat,
   and initChats() once at boot. All writes go through SQL functions (supabase/sql/06_chat_phase1.sql). */

const MAX = 500, GAP_MS = 500;
const EDIT_MS = 15 * 60 * 1000;          // edit: 15 minute
const DEL_ALL_MS = 48 * 60 * 60 * 1000;  // sabke liye delete: 48 ghante
const ONLINE_MS = 2 * 60 * 1000;         // is se kam purana = "online"

let me = null, chanMsgs = null, chanThr = null, hb = null, toast = null, loadTimer = null;
let threads = [];                 // dm_list() rows
let cur = null;                   // khuli chat: { id, username, country_code, show_flag, last_seen_at, status, requester_id, blocked }
let editId = null, lastSend = 0, actx = null;
const unreadBy = new Map();
let unreadTotal = 0;

export const getUnread = id => unreadBy.get(id) || 0;
export const getUnreadTotal = () => unreadTotal;

const ERR = {
  word_filtered: 'Aapke message mein ek restricted word hai.',
  dm_rate: 'Bahut tez messages ho rahe hain. Thodi der ruk kar try karein.',
  request_limit: 'Accept hone se pehle aap sirf 3 messages bhej sakte hain.',
  accept_first: 'Pehle is request ko accept karein.',
  declined: 'Ye request decline ho chuki hai.',
  blocked: 'Aap is user ko message nahi kar sakte (block).',
  edit_expired: '15 minute ka edit time khatam ho gaya.',
  delete_expired: 'Sabke liye delete sirf 48 ghante ke andar ho sakta hai.',
  restricted: 'Aapka account restricted hai.',
  not_allowed: 'Ye action allowed nahi hai.',
  invalid_recipient: 'User nahi mila.',
};
const friendly = e => {
  const m = e?.message || '';
  for (const k of Object.keys(ERR)) if (m.includes(k)) return ERR[k];
  return 'Kuch galat hua: ' + (m || 'dobara try karein.');
};

const ago = ms => {
  const m = Math.floor(ms / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return m + ' min ago';
  const h = Math.floor(m / 60);
  if (h < 24) return h + ' hr ago';
  return new Date(Date.now() - ms).toLocaleDateString();
};

function emit() {
  window.dispatchEvent(new Event('dm-unread'));
  const d = $('chatsDot');
  if (d) { d.textContent = unreadTotal > 99 ? '99+' : String(unreadTotal); d.classList.toggle('hidden', !unreadTotal); }
}

function beep() {
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain(), t = actx.currentTime;
    o.type = 'sine'; o.frequency.value = 880;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
    o.connect(g); g.connect(actx.destination); o.start(); o.stop(t + 0.36);
  } catch { /* sound browser ki permission ke baad hi chalta hai */ }
}

/* ---------- lifecycle ---------- */
export function startDM(user) {
  if (!user) return;
  if (me && me.id === user.id && chanMsgs) return;
  stopDM();
  me = user;
  if (!toast) {
    toast = el('div', 'dmToast hidden');
    document.body.append(toast);
    toast.onclick = () => {
      toast.classList.add('hidden');
      window.dispatchEvent(new CustomEvent('dm-open', { detail: { id: toast.dataset.id } }));
    };
  }
  chanMsgs = sb.channel('dm-msgs-' + me.id)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'stranger_dms' }, p => onInsert(p.new))
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'stranger_dms' }, p => onUpdate(p.new))
    .subscribe();
  chanThr = sb.channel('dm-thr-' + me.id)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'stranger_dm_threads' }, () => refreshList())
    .subscribe();
  sb.rpc('touch_last_seen');
  hb = setInterval(() => { sb.rpc('touch_last_seen'); if (cur) renderHead(); }, 60000);
  refreshList();
}

export function stopDM() {
  if (chanMsgs) { sb.removeChannel(chanMsgs); chanMsgs = null; }
  if (chanThr) { sb.removeChannel(chanThr); chanThr = null; }
  clearInterval(hb); hb = null;
  clearTimeout(loadTimer);
  if (toast) toast.classList.add('hidden');
  me = null; cur = null; editId = null; threads = [];
  unreadBy.clear(); unreadTotal = 0; emit();
}

/* ---------- realtime ---------- */
function involved(m) { return m.sender_id === me.id || m.recipient_id === me.id; }

function onInsert(m) {
  if (!me || !involved(m)) return;
  if (m.recipient_id === me.id && (!cur || cur.id !== m.sender_id || document.hidden)) notify(m);
  if (cur && (m.sender_id === cur.id || m.recipient_id === cur.id)) scheduleLoad();
  refreshList();
}

function onUpdate(m) {
  if (!me || !involved(m)) return;
  if (cur && (m.sender_id === cur.id || m.recipient_id === cur.id)) scheduleLoad();
  refreshList();
}

async function notify(m) {
  beep();
  const { data } = await sb.from('stranger_users').select('username').eq('id', m.sender_id).maybeSingle();
  toast.textContent = `💬 @${data ? data.username : 'user'}: ${m.content.slice(0, 60)}`;
  toast.dataset.id = m.sender_id;
  toast.classList.remove('hidden');
  clearTimeout(notify.t);
  notify.t = setTimeout(() => toast.classList.add('hidden'), 5000);
}

function scheduleLoad() {
  clearTimeout(loadTimer);
  loadTimer = setTimeout(loadCur, 150);
}

/* ---------- chat list ---------- */
async function refreshList() {
  if (!me) return;
  const { data, error } = await sb.rpc('dm_list');
  if (error) return;
  threads = data || [];
  unreadBy.clear(); unreadTotal = 0;
  for (const t of threads) { unreadBy.set(t.partner_id, t.unread); unreadTotal += t.unread; }
  renderList();
  emit();
}

function previewText(t) {
  if (!t.last_id) return 'No messages';
  const mine = t.last_sender_id === me.id;
  const body = t.last_deleted ? 'Message deleted' : t.last_content;
  return (mine ? 'You: ' : '') + body;
}

function renderList() {
  const box = $('chatList');
  box.replaceChildren();
  if (!threads.length) {
    box.append(el('div', 'sys', 'Abhi koi chat nahi. Upar username search karke message shuru karein.'));
    return;
  }
  for (const t of threads) {
    const row = el('div', 'chatRow' + (cur && cur.id === t.partner_id ? ' on' : ''));
    row.dataset.id = t.partner_id;
    const main = el('div', 'chatRowMain');
    const top = el('div', 'chatRowTop');
    top.append(
      el('span', 'nm', `${t.show_flag && t.country_code ? flag(t.country_code) + ' ' : ''}@${t.username}`),
      el('span', 'tm', t.last_at ? timeStr(t.last_at) : ''));
    main.append(top, el('div', 'pv', previewText(t)));
    if (t.status === 'pending') main.append(el('div', 'reqTag', t.requester_id === me.id ? 'Request sent' : 'Message request'));
    row.append(main);
    if (t.unread) row.append(el('span', 'dmDot', t.unread > 99 ? '99+' : String(t.unread)));
    box.append(row);
  }
}

/* username search: exact match */
async function onFind() {
  const q = $('chatFind').value.trim().toLowerCase();
  const box = $('chatFindRes');
  box.replaceChildren();
  if (!q) return box.classList.add('hidden');
  box.classList.remove('hidden');
  const { data, error } = await sb.rpc('find_user_by_name', { p_name: q });
  if (error) return box.append(el('div', 'sys', 'Search nahi ho paya.'));
  const u = data && data[0];
  if (!u) return box.append(el('div', 'sys', 'Ye username nahi mila.'));
  const b = el('button', 'light chatFindBtn', `Chat with @${u.username}`);
  b.type = 'button';
  b.onclick = () => { box.classList.add('hidden'); $('chatFind').value = ''; openChatWith(u.id); };
  box.append(b);
}

export function refreshChats() { return refreshList(); }

/* ---------- conversation ---------- */
export async function openChatWith(id) {
  if (!me || id === me.id) return;
  const [a, b] = [me.id, id].sort();
  const [{ data: u }, { data: th }, { data: bl }] = await Promise.all([
    sb.from('stranger_users').select('id,username,country_code,show_flag,last_seen_at').eq('id', id).maybeSingle(),
    sb.from('stranger_dm_threads').select('status,requester_id').eq('user_a', a).eq('user_b', b).maybeSingle(),
    sb.from('stranger_dm_blocks').select('blocked_id').eq('blocker_id', me.id).eq('blocked_id', id).maybeSingle(),
  ]);
  if (!u) return alertMsg('User nahi mila.');
  cur = { ...u, status: th?.status || null, requester_id: th?.requester_id || null, blocked: !!bl };
  cancelEdit();
  $('chatEmpty').classList.add('hidden');
  $('chatPane').classList.remove('hidden');
  $('s-chats').classList.add('showPane');
  $('chatName').textContent = `${u.show_flag && u.country_code ? flag(u.country_code) + ' ' : ''}@${u.username}`;
  $('chatInput').value = '';
  await loadCur();
  renderList();
  $('chatInput').focus();
}

async function loadCur() {
  if (!cur || !me) return;
  const id = cur.id;
  const both = `and(sender_id.eq.${me.id},recipient_id.eq.${id}),and(sender_id.eq.${id},recipient_id.eq.${me.id})`;
  const [{ data: msgs, error }, { data: th }, { data: bl }, { data: u }] = await Promise.all([
    sb.from('stranger_dms')
      .select('id,sender_id,recipient_id,content,created_at,read_at,edited_at,deleted_all,hidden_for')
      .or(both).order('id', { ascending: false }).limit(200),
    sb.from('stranger_dm_threads').select('status,requester_id').eq('user_a', [me.id, id].sort()[0]).eq('user_b', [me.id, id].sort()[1]).maybeSingle(),
    sb.from('stranger_dm_blocks').select('blocked_id').eq('blocker_id', me.id).eq('blocked_id', id).maybeSingle(),
    sb.from('stranger_users').select('last_seen_at').eq('id', id).maybeSingle(),
  ]);
  if (!cur || cur.id !== id) return;   // is beech chat badal gayi
  cur.status = th?.status || null;
  cur.requester_id = th?.requester_id || null;
  cur.blocked = !!bl;
  cur.last_seen_at = u?.last_seen_at || cur.last_seen_at;

  renderHead();
  renderReqBar();
  if (error) return renderMsgs([], error.message);
  const list = (msgs || []).filter(m => !(m.hidden_for || []).includes(me.id)).reverse();
  renderMsgs(list);
  if (list.some(m => m.recipient_id === me.id && !m.read_at)) {
    await sb.rpc('dm_mark_read', { p_partner: id });
    refreshList();
  }
}

function renderHead() {
  $('chatBlock').textContent = cur.blocked ? 'Unblock' : 'Block';
  const seen = cur.last_seen_at ? Date.now() - new Date(cur.last_seen_at).getTime() : Infinity;
  $('chatStatus').textContent = cur.blocked ? 'Blocked'
    : seen < ONLINE_MS ? 'online'
    : cur.last_seen_at ? 'last seen ' + ago(seen) : 'last seen long ago';
}

function renderReqBar() {
  const bar = $('chatReqBar');
  bar.replaceChildren();
  let canSend = true;
  if (cur.blocked) {
    canSend = false;
    bar.append(el('span', 'muted', 'Aapne is user ko block kiya hai. Unblock karke message karein.'));
  } else if (cur.status === 'declined') {
    canSend = false;
    bar.append(el('span', 'muted', 'Ye request decline ho chuki hai.'));
  } else if (cur.status === 'pending' && cur.requester_id !== me.id) {
    canSend = false;
    bar.append(el('span', '', `@${cur.username} ne aapko message request bheji hai.`));
    const a = el('button', '', 'Accept'); a.type = 'button'; a.onclick = () => respond(true);
    const d = el('button', 'light', 'Decline'); d.type = 'button'; d.onclick = () => respond(false);
    bar.append(a, d);
  } else if (cur.status === 'pending') {
    bar.append(el('span', 'muted', 'Request bheji gayi hai. Accept hone tak aap 3 messages bhej sakte hain.'));
  } else if (!cur.status) {
    bar.append(el('span', 'muted', 'Pehla message bhejein. Ye message request ki tarah jayega.'));
  }
  bar.classList.toggle('hidden', !bar.childNodes.length);
  $('chatInput').disabled = !canSend;
  $('chatSendBtn').disabled = !canSend;
}

function renderMsgs(list, errText) {
  const body = $('chatBody');
  body.replaceChildren();
  if (errText) return body.append(el('div', 'sys', errText));
  if (!list.length) {
    body.append(el('div', 'sys', cur.status === 'pending' && cur.requester_id === me.id
      ? 'Request bheji gayi hai.' : 'Abhi koi message nahi.'));
  }
  for (const m of list) body.append(bubble(m));
  body.scrollTop = body.scrollHeight;
}

function bubble(m) {
  const mine = m.sender_id === me.id;
  const b = el('div', 'bub ' + (mine ? 'me' : 'them'));
  b.dataset.mid = m.id;
  if (m.deleted_all) b.append(el('i', '', 'This message was deleted'));
  else b.append(document.createTextNode(m.content));

  const meta = el('span', 't', timeStr(m.created_at) + (m.edited_at ? ' · edited' : ''));
  if (mine && !m.deleted_all) {
    meta.append(' ', el('span', m.read_at ? 'tick read' : 'tick', m.read_at ? '✓✓' : '✓'));
  }
  b.append(meta);
  b.addEventListener('click', () => toggleActs(b, m, mine));
  return b;
}

function btn(label, fn) {
  const x = el('button', 'light small', label);
  x.type = 'button';
  x.onclick = e => { e.stopPropagation(); fn(); };
  return x;
}

function toggleActs(b, m, mine) {
  const open = b.querySelector('.msgActs');
  document.querySelectorAll('#chatBody .msgActs').forEach(n => n.remove());
  if (open) return;
  const acts = el('div', 'msgActs');
  const age = Date.now() - new Date(m.created_at).getTime();
  if (mine && !m.deleted_all && age <= EDIT_MS && !cur.blocked) acts.append(btn('Edit', () => startEdit(m)));
  if (mine && !m.deleted_all && age <= DEL_ALL_MS) acts.append(btn('Delete for everyone', () => doDelete(m.id, 'all')));
  acts.append(btn('Delete for me', () => doDelete(m.id, 'me')));
  b.append(acts);
}

function startEdit(m) {
  editId = m.id;
  $('chatEditText').textContent = 'Editing message';
  $('chatEditBar').classList.remove('hidden');
  $('chatInput').value = m.content;
  $('chatInput').focus();
}

function cancelEdit() {
  editId = null;
  $('chatEditBar').classList.add('hidden');
}

async function doDelete(id, mode) {
  const q = mode === 'all'
    ? 'Ye message sab ke liye delete ho jayega?'
    : 'Ye message sirf aapke liye hata dein?';
  if (!(await confirmMsg(q))) return;
  const { error } = await sb.rpc('dm_delete', { p_id: id, p_mode: mode });
  if (error) return alertMsg(friendly(error));
  loadCur();
  refreshList();
}

async function sendChat() {
  if (!cur || cur.blocked) return;
  const input = $('chatInput');
  const text = input.value.trim().slice(0, MAX);
  if (!text) return;

  if (editId) {
    const { error } = await sb.rpc('dm_edit', { p_id: editId, p_text: text });
    if (error) return alertMsg(friendly(error));
    cancelEdit();
    input.value = '';
    loadCur();
    return;
  }

  if (Date.now() - lastSend < GAP_MS) return;
  lastSend = Date.now();
  input.value = '';
  const { error } = await sb.rpc('dm_send', { p_to: cur.id, p_text: text });
  if (error) { input.value = text; return alertMsg(friendly(error)); }
  loadCur();
  refreshList();
}

async function respond(accept) {
  const { error } = await sb.rpc('dm_respond', { p_partner: cur.id, p_accept: accept });
  if (error) return alertMsg(friendly(error));
  loadCur();
  refreshList();
}

async function toggleBlock() {
  if (!cur) return;
  if (!cur.blocked) {
    if (!(await confirmMsg(`Block @${cur.username}? Wo aapko message nahi kar payega.`))) return;
    const { error } = await sb.from('stranger_dm_blocks').insert({ blocker_id: me.id, blocked_id: cur.id });
    if (error) return alertMsg('Block nahi ho paya.');
  } else {
    const { error } = await sb.from('stranger_dm_blocks').delete().eq('blocker_id', me.id).eq('blocked_id', cur.id);
    if (error) return alertMsg('Unblock nahi ho paya.');
  }
  loadCur();
}

/* ---------- one-time wiring (main.js boot par call) ---------- */
export function initChats() {
  $('chatFind').addEventListener('keydown', e => { if (e.key === 'Enter') onFind(); });
  $('chatFind').addEventListener('input', () => { if (!$('chatFind').value.trim()) onFind(); });
  $('chatList').addEventListener('click', e => {
    const r = e.target.closest('.chatRow');
    if (r) openChatWith(r.dataset.id);
  });
  $('chatSendBtn').onclick = sendChat;
  $('chatInput').addEventListener('keydown', e => { if (e.key === 'Enter') sendChat(); });
  $('chatEditX').onclick = () => { cancelEdit(); $('chatInput').value = ''; };
  $('chatBlock').onclick = toggleBlock;
  $('chatBack').onclick = () => {
    $('s-chats').classList.remove('showPane');
    cur = null;
    $('chatPane').classList.add('hidden');
    $('chatEmpty').classList.remove('hidden');
    renderList();
  };
}
