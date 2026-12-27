/* Profile popup aur DM shortcuts. */
import { S } from '../core/state.js';
import { sb } from '../core/supabase.js';
import { refreshChats, openChatWith } from './dm.js';
import { $, flag, cname, alertMsg } from '../ui/dom.js';
import { show } from '../ui/screens.js';

let pfUser = null, pfUid = null;

const closeProfile = () => $('pf').classList.add('hidden');

export async function openProfile(uid) {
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

function openDMTab(id) {
  if (id === S.me.id) return;
  openChats(id);
}

export function openChats(id) {
  show('chats');
  refreshChats();
  if (id) openChatWith(id);
}

async function openDMById(id) {
  openChats(id);
}

export function initProfile() {
  window.addEventListener('dm-open', e => openDMById(e.detail.id));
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
}
