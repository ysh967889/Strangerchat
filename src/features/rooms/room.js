/* Room messages: load, realtime, send, report, click handling. */
import { SEND_GAP_MS, ROOM_MSG_MAX, HISTORY_LIMIT } from '../../core/config.js';
import { S } from '../../core/state.js';
import { sb } from '../../core/supabase.js';
import { showLobby } from '../lobby.js';
import { openProfile } from '../profile.js';
import { roomBubble, mentionsMe, openLink } from './message.js';
import { loadReactions, onReactEvent, toggleReact, togglePicker } from './reactions.js';
import { startReply, cancelReply, gotoMsg } from './reply.js';
import { tabKey, sameTab, openRoom, activateTab, closeTab } from './tabs.js';
import { joinTyping, leaveTyping, stopTyping, onTypingInput } from './typing.js';
import { applyPrefs } from '../settings.js';
import { loadUsers, onUserUpdate } from '../users.js';
import { clearInfo, info, scrollDown } from '../../ui/common.js';
import { $, alertMsg, confirmMsg } from '../../ui/dom.js';
import { beep } from '../../ui/sound.js';

const MSG_COLS = 'id,room_id,sender_id,content,created_at,reply_to,reply_uid,reply_snippet';

// Pehle realtime subscribe, phir history. Beech mein aaye messages dedupe ho jayenge.
export async function loadRoomData() {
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

export function unsubscribeRoom() {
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

async function sendRoomMsg() {
  if (S.sending) return;
  const input = $('rmInput');
  const text = input.value.trim().slice(0, ROOM_MSG_MAX);
  if (!text) return;

  const now = Date.now();
  if (now - S.lastSend < SEND_GAP_MS) return;
  S.lastSend = now;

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
        : (error.message || '').includes('word_filtered')
          ? 'Your message contains a restricted word.'
        : error.message.includes('muted')
          ? 'You are muted by a moderator for a while.'
        : error.message.includes('slow_mode')
          ? 'Slow mode is on. Please wait before sending again.'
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

export function initRooms() {
  document.querySelectorAll('[data-open-room]').forEach(b =>
    b.addEventListener('click', () => openRoom(Number(b.dataset.openRoom))));
  $('rmBack').onclick = () => { unsubscribeRoom(); S.active = null; S.roomId = null; showLobby(); };
  $('sideRooms').addEventListener('click', e => { const b = e.target.closest('[data-room]'); if (b) openRoom(Number(b.dataset.room)); });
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
}
