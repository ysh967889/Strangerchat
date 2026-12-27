/* Entry point: sirf boot aur wiring. Feature code src/features/ mein hai. */
import { initExtras } from './features/extras.js';
import { initControls } from './features/controls.js';
import './styles/index.css';
import { S } from './core/state.js';
import { initAdmin } from './features/admin/panel.js';
import { initAccount } from './features/auth/account.js';
import { initAuth } from './features/auth/forms.js';
import { freshSession, loadMe, setAuthTab } from './features/auth/session.js';
import { openBugs } from './features/bugs.js';
import { getUnreadTotal, initChats } from './features/dm.js';
import { initLobby } from './features/lobby.js';
import { renderOnline } from './features/presence.js';
import { openChats, initProfile } from './features/profile.js';
import { initRooms } from './features/rooms/room.js';
import { renderRoomTabs } from './features/rooms/tabs.js';
import { fillFontSelect, renderSwatches, initSettings } from './features/settings.js';
import { $, detectCountry, wireDialog } from './ui/dom.js';
import { show } from './ui/screens.js';

async function boot() {
  renderSwatches();
  fillFontSelect();

  const [country, { data: { session } }] = await Promise.all([detectCountry(), freshSession()]);
  S.country = country;

  if (S.recoveryMode) { show('setup'); return setAuthTab('reset'); }
  if (!session) return show('setup');
  await loadMe(session.user.id);
}

/* ---------- wiring ---------- */
wireDialog();
initAccount();
initAuth();
initLobby();
initAdmin();
initProfile();
initSettings();
initRooms();
window.addEventListener('dm-unread', () => {
  const t = getUnreadTotal(); const b = $('dmTotal');
  b.textContent = t > 99 ? '99+' : t; b.classList.toggle('hidden', !t);
  renderOnline();
  if (S.screen === 'room') renderRoomTabs();
});
$('lbBugReport').onclick = () => openBugs('report');
$('lbBugResolver').onclick = () => openBugs('resolved');
document.querySelector('#siteSide .sideHead').addEventListener('click', () => $('siteSide').classList.toggle('open'));
$('lbChats').onclick = () => openChats();
initChats();

boot();

initControls();
initExtras();
