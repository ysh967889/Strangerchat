/* Room list aur header tabs. */
import { S } from '../../core/state.js';
import { sb } from '../../core/supabase.js';
import { showLobby } from '../lobby.js';
import { cancelReply } from './reply.js';
import { loadRoomData, unsubscribeRoom } from './room.js';
import { $, el, alertMsg } from '../../ui/dom.js';
import { show } from '../../ui/screens.js';

async function loadRoomsMeta() {
  if (S.rooms.length) return;
  const { data, error } = await sb.from('stranger_rooms').select('id,name').order('id');
  if (error) throw error;
  S.rooms = data || [];
}

/* Header tabs: rooms and private chats share the main chat screen. Each tab has a × to close it. */
export const tabKey = t => t.type + t.id;

export const sameTab = (a, b) => a && b && tabKey(a) === tabKey(b);

function addTab(t) { if (!S.tabs.some(x => sameTab(x, t))) S.tabs.push(t); }

export async function openRoom(id) {
  try { await loadRoomsMeta(); } catch (e) { return alertMsg('Could not load rooms: ' + e.message); }
  const r = S.rooms.find(x => x.id === id);
  if (r) await activateTab({ type: 'room', id, label: r.name });
}

export async function activateTab(t) {
  addTab(t); S.active = t;
  show('room'); renderRoomTabs();
  cancelReply();
  S.roomId = t.id;
  await loadRoomData();
  $('rmInput').focus();
}

export async function closeTab(key) {
  const i = S.tabs.findIndex(t => tabKey(t) === key);
  if (i < 0) return;
  const wasActive = sameTab(S.tabs[i], S.active);
  S.tabs.splice(i, 1);
  if (!wasActive) return renderRoomTabs();
  const next = S.tabs[i] || S.tabs[i - 1];
  if (next) return activateTab(next);
  S.active = null; S.roomId = null; unsubscribeRoom(); showLobby();
}

export function renderRoomTabs() {
  const box = $('rmTabs');
  box.replaceChildren();
  for (const t of S.tabs) {
    const on = sameTab(t, S.active);
    const wrap = el('span', 'tabWrap' + (on ? ' on' : ''));
    const b = el('button', 'tab' + (on ? ' on' : ''), t.label);
    b.type = 'button'; b.dataset.tab = tabKey(t);
    const x = el('button', 'tabX', '×');
    x.type = 'button'; x.dataset.close = tabKey(t); x.title = 'Close ' + t.label; x.setAttribute('aria-label', 'Close ' + t.label);
    wrap.append(b, x); box.append(wrap);
  }
  $('rmName').textContent = S.active ? S.active.label : '';
}

/* Rooms list at the bottom of the Active users sidebar */
export async function renderSideRooms() {
  try { await loadRoomsMeta(); } catch { return; }
  $('sideRooms').replaceChildren(...S.rooms.map(r => {
    const b = el('button', 'light roomBtn', r.name); b.type = 'button'; b.dataset.room = r.id; return b;
  }));
}
