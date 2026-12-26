import { sb } from './supabase.js';
import { el, timeStr, confirmMsg, alertMsg } from './utils.js';

/* Private messages. They are shown inside the main chat screen (the room view);
   main.js owns the header tabs and calls mountDM() when a DM tab is opened. */
const MAX = 500, GAP_MS = 700;
const unreadBy = new Map();
let me = null, ch = null, cur = null, body = null, blocked = false, unread = 0;
let seen = new Set(), lastSend = 0, toast = null, actx = null;

export const getUnread = id => unreadBy.get(id) || 0;
export const getUnreadTotal = () => unread;
export const isBlockedCurrent = () => blocked;
const changed = () => window.dispatchEvent(new Event('dm-unread'));

function beep() {
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain(), t = actx.currentTime;
    o.type = 'sine'; o.frequency.value = 880;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
    o.connect(g); g.connect(actx.destination); o.start(); o.stop(t + 0.36);
  } catch { /* sound is blocked until the user interacts with the page */ }
}

export function startDM(user) {
  if (!user) return;
  if (me && me.id === user.id && ch) return;
  stopDM(); me = user;
  if (!toast) {
    toast = el('div', 'dmToast hidden'); document.body.append(toast);
    toast.onclick = () => { toast.classList.add('hidden'); window.dispatchEvent(new CustomEvent('dm-open', { detail: { id: toast.dataset.id } })); };
  }
  ch = sb.channel('dm-' + me.id)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'stranger_dms', filter: `recipient_id=eq.${me.id}` },
      p => onIncoming(p.new)).subscribe();
  refreshUnread();
}

export function stopDM() {
  if (ch) { sb.removeChannel(ch); ch = null; }
  me = null; cur = null; body = null; unread = 0; unreadBy.clear();
  if (toast) toast.classList.add('hidden');
}

async function refreshUnread() {
  if (!me) return;
  const { data } = await sb.from('stranger_dms').select('sender_id').eq('recipient_id', me.id).is('read_at', null).limit(1000);
  unreadBy.clear();
  for (const r of data || []) unreadBy.set(r.sender_id, getUnread(r.sender_id) + 1);
  unread = (data || []).length; changed();
}

async function onIncoming(m) {
  window.dispatchEvent(new CustomEvent('dm-incoming', { detail: { id: m.sender_id } }));   // main.js adds a header tab
  const visible = cur && cur.id === m.sender_id && body && body.offsetParent !== null;
  if (visible) { addBubble(m); markRead(m.sender_id); return; }
  unread++; unreadBy.set(m.sender_id, getUnread(m.sender_id) + 1); changed(); beep();
  const { data } = await sb.from('stranger_users').select('username').eq('id', m.sender_id).maybeSingle();
  toast.textContent = `💬 @${data ? data.username : 'user'}: ${m.content.slice(0, 60)}`;
  toast.dataset.id = m.sender_id; toast.classList.remove('hidden');
  clearTimeout(onIncoming.t); onIncoming.t = setTimeout(() => toast.classList.add('hidden'), 5000);
}

/* Load a conversation into the main chat box. */
export async function mountDM(id, username, bodyEl) {
  cur = { id, username }; body = bodyEl; seen = new Set(); body.replaceChildren(el('div', 'sys', 'Loading...'));
  const both = `and(sender_id.eq.${me.id},recipient_id.eq.${id}),and(sender_id.eq.${id},recipient_id.eq.${me.id})`;
  const [{ data, error }, { data: b }] = await Promise.all([
    sb.from('stranger_dms').select('id,sender_id,content,created_at').or(both).order('id', { ascending: false }).limit(100),
    sb.from('stranger_dm_blocks').select('blocked_id').eq('blocker_id', me.id).eq('blocked_id', id).maybeSingle(),
  ]);
  if (!cur || cur.id !== id) return;
  blocked = !!b; body.replaceChildren();
  if (error) return body.append(el('div', 'sys', error.message));
  body.append(el('div', 'sys', `Private chat with @${username}. Only you two can see it. Do not share personal details.`));
  data.reverse().forEach(addBubble);
  markRead(id);
}
export function unmountDM() { cur = null; body = null; }

function addBubble(m) {
  if (seen.has(m.id) || !body) return; seen.add(m.id);
  const d = el('div', 'bub ' + (m.sender_id === me.id ? 'me' : 'them'), m.content);
  d.append(el('span', 't', timeStr(m.created_at)));
  body.append(d); body.scrollTop = body.scrollHeight;
}

async function markRead(senderId) {
  await sb.from('stranger_dms').update({ read_at: new Date().toISOString() })
    .eq('recipient_id', me.id).eq('sender_id', senderId).is('read_at', null);
  refreshUnread();
}

/* Returns true when the message was sent. */
export async function sendDM(text) {
  if (!cur || !text) return false;
  if (blocked) { alertMsg('You have blocked this user. Unblock them first.'); return false; }
  if (Date.now() - lastSend < GAP_MS) return false;
  lastSend = Date.now();
  const { data, error } = await sb.from('stranger_dms')
    .insert({ sender_id: me.id, recipient_id: cur.id, content: text.slice(0, MAX) })
    .select('id,sender_id,content,created_at').single();
  if (error) {
    alertMsg(error.message.includes('dm_rate') ? 'You are sending messages too fast. Please wait a moment.'
      : error.code === '42501' ? 'Message could not be sent (you may be blocked, or your account is restricted).' : error.message);
    return false;
  }
  addBubble(data); return true;
}

export async function toggleBlockCurrent() {
  if (!cur) return;
  if (!blocked) {
    if (!(await confirmMsg(`Block @${cur.username}? They will no longer be able to message you.`))) return;
    const { error } = await sb.from('stranger_dm_blocks').insert({ blocker_id: me.id, blocked_id: cur.id });
    if (error) return alertMsg('Could not block this user.');
    blocked = true;
  } else {
    const { error } = await sb.from('stranger_dm_blocks').delete().eq('blocker_id', me.id).eq('blocked_id', cur.id);
    if (error) return alertMsg('Could not unblock this user.');
    blocked = false;
  }
}
