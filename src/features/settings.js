/* Settings screen: profile, appearance, preferences. */
import { USERNAME_RE, FONTS, NAME_COLORS, DEFAULT_APPEARANCE, DEFAULT_PREFS } from '../core/config.js';
import { S, savePrefs } from '../core/state.js';
import { sb } from '../core/supabase.js';
import { renderAccount } from './auth/account.js';
import { showLobby } from './lobby.js';
import { renderRoomTabs } from './rooms/tabs.js';
import { styleBubble, restyleUser, applyMe } from './users.js';
import { note } from '../ui/common.js';
import { $, el, alertMsg, confirmMsg } from '../ui/dom.js';
import { show } from '../ui/screens.js';

export function fillFontSelect() {
  const sel = $('stFont');
  if (sel.options.length) return;
  for (const f of FONTS) sel.append(new Option(f.label, f.key));
}

export function renderSwatches() {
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

export function applyPrefs() {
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

export function initSettings() {
  $('lbSettings').onclick = openSettings;
  document.querySelectorAll('[data-st-tab]').forEach(b => b.addEventListener('click', () => setSettingsTab(b.dataset.stTab)));
  $('rmSettings').onclick = openSettings;
  $('stSound').onchange = onPrefChange;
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
}
