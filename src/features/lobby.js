import { sync } from './controls.js';
/* Lobby screen: bio, logout. */
import { S } from '../core/state.js';
import { sb } from '../core/supabase.js';
import { getAuthState, maskEmail } from './auth/session.js';
import { renderThanks } from './bugs.js';
import { unsubscribeRoom } from './rooms/room.js';
import { applyMe } from './users.js';
import { $, alertMsg, confirmMsg } from '../ui/dom.js';
import { show, refreshHeader } from '../ui/screens.js';

export function showLobby() {
  refreshHeader();
  renderThanks($('lbThanks'));
  sync();
  $('lbAdmin').classList.toggle('hidden', !S.isAdmin && !S.isMod);
  $('lbAdmin').textContent = S.isAdmin ? 'Admin' : 'Moderation';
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
  S.isMod = false;
  S.users.clear();
  S.roomSeen.clear();
  show('setup');
}

export function initLobby() {
  $('lbSaveBio').onclick = onSaveBio;
  $('lbLogout').onclick = onLogout;
  $('chatsHome').onclick = showLobby;
}
