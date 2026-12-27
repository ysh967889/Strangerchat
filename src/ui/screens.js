/* Screen switching aur header. */
import { S } from '../core/state.js';
import { initBugs } from '../features/bugs.js';
import { startDM, stopDM } from '../features/dm.js';
import { ensurePresence, closePresence } from '../features/presence.js';
import { renderSideRooms } from '../features/rooms/tabs.js';
import { $, flag, cname } from './dom.js';

const SCREENS = ['setup', 'lobby', 'room', 'settings', 'admin', 'chats'];

export function show(name) {
  S.screen = name;
  const loggedIn = !!S.me && name !== 'setup';
  $('siteSide').classList.toggle('hidden', !loggedIn);
  if (loggedIn) ensurePresence(); else closePresence();
  if (loggedIn) { startDM(S.me); initBugs(S.me); if (!$('sideRooms').children.length) renderSideRooms(); } else stopDM();
  for (const s of SCREENS) $('s-' + s).classList.toggle('on', s === name);
  $('topInfo').textContent = S.me && name !== 'setup' ? '@' + S.me.username : '';
}

export function refreshHeader() {
  if (!S.me) return;
  $('lbUser').textContent = '@' + S.me.username;
  $('lbFlag').textContent = flag(S.me.country_code);
  $('lbCountry').textContent = cname(S.me.country_code);
  $('topInfo').textContent = S.screen !== 'setup' ? '@' + S.me.username : '';
}
