/* Admin panel: reports aur users. Asli permission server par hai. */
import { S } from '../../core/state.js';
import { sb } from '../../core/supabase.js';
import { loadDeletion, deleteAccount } from './deletion.js';
import { renderAdminBugs } from '../bugs.js';
import { showLobby } from '../lobby.js';
import { info, fmtDT } from '../../ui/common.js';
import { $, el, alertMsg, confirmMsg } from '../../ui/dom.js';
import { show } from '../../ui/screens.js';
import { punishForm } from '../controls.js';
import { loadModeration, initModeration } from '../moderation.js';

// Asli permission server par hai (is_admin + RPC checks). Ye UI sirf admin ko dikhta hai.
const ROOM_NAMES = { 1: 'General', 2: 'International', 3: 'Pakistani' };

function openAdmin() {
  if (!S.isAdmin && !S.isMod) return;
  show('admin');
  // Deletions aur Bugs sirf admin ke liye
  for (const t of ['deletions', 'bugs'])
    document.querySelector(`[data-ad-tab="${t}"]`).classList.toggle('hidden', !S.isAdmin);
  if (!S.isAdmin && !['reports', 'users', 'moderation'].includes(S.adminTab)) S.adminTab = 'reports';
  setAdminTab(S.adminTab);
}

function setAdminTab(tab) {
  S.adminTab = tab;
  document.querySelectorAll('[data-ad-tab]').forEach(b => b.classList.toggle('on', b.dataset.adTab === tab));
  $('ad-reports').classList.toggle('hidden', tab !== 'reports');
  $('ad-users').classList.toggle('hidden', tab !== 'users');
  $('ad-del').classList.toggle('hidden', tab !== 'deletions');
  $('ad-bugs').classList.toggle('hidden', tab !== 'bugs');
  $('ad-mod').classList.toggle('hidden', tab !== 'moderation');
  $('adList').classList.toggle('hidden', tab === 'bugs' || tab === 'moderation');
  loadAdminList();
}

export async function loadAdminList() {
  if (S.adminTab === 'bugs') return renderAdminBugs($('ad-bugs'));
  if (S.adminTab === 'moderation') return loadModeration();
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
  const mods = !reports && S.isAdmin ? new Set((await sb.rpc('admin_mod_ids')).data || []) : null;
  box.replaceChildren();
  if (error) return box.append(info('Could not load: ' + (error.message === 'not_admin' ? 'You do not have moderator access.' : error.message)));
  if (!data.length) return box.append(info(reports ? 'No reports.' : 'No users found.'));
  for (const row of data) box.append(reports ? reportCard(row) : userCard(row, mods));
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
  row.append(r.banned ? modBtn('Unban user', 'light', 'unban', r) : modBtn('Mute / Ban', 'danger-btn', 'punish', r));
  card.append(row);
  return card;
}

function userCard(u, mods) {
  const card = el('div', 'modItem');
  const head = el('div', 'modHead');
  head.append(document.createTextNode('@' + u.username));
  if (u.banned) head.append(el('span', 'pill red', 'banned'));
  card.append(head);
  card.append(el('div', 'modMeta', `Open reports: ${u.open_reports} · Messages: ${u.msgs} · Joined ${fmtDT(u.created_at)}`));
  const row = el('div', 'row start');
  row.append(u.banned ? modBtn('Unban', 'light', 'unban', u) : modBtn('Mute / Ban', 'danger-btn', 'punish', u));
  if (mods && u.user_id !== S.me.id) {
    const isMod = mods.has(u.user_id);
    if (isMod) head.append(el('span', 'pill', 'moderator'));
    row.append(isMod ? modBtn('Remove moderator', 'light', 'unmod', u) : modBtn('Make moderator', 'light', 'mod', u));
  }
  card.append(row);
  return card;
}

async function onAdminAction(e) {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const { act, uid } = b.dataset;
  if (act === 'delacct') return deleteAccount(b);
  if (act === 'punish') {
    const card = b.closest('.modItem');
    if (!card.querySelector('.punish')) card.append(punishForm(uid, loadAdminList));
    return;
  }
  const mid = b.dataset.mid != null ? Number(b.dataset.mid) : null;
  const ask = {
    delete: 'This message will be deleted permanently. Continue?',
    ban: 'Ban this user? They will not be able to send or read room messages.',
    unban: 'Unban this user? Their old open reports will be dismissed.',
    hide: 'Hide this message from everyone? (You can unhide it later.)',
    mod: 'Make this user a moderator? They can handle reports, hide or delete messages and ban users.',
    unmod: 'Remove moderator access from this user?',
  }[act];
  if (ask && !(await confirmMsg(ask))) return;

  b.disabled = true;
  const { error } = (act === 'mod' || act === 'unmod')
    ? await sb.rpc('admin_set_mod', { p_user: uid, p_on: act === 'mod' })
    : (act === 'ban' || act === 'unban')
    ? await sb.rpc('admin_set_ban', { p_user: uid, p_banned: act === 'ban' })
    : await sb.rpc('admin_review', { p_message: mid, p_reported: uid, p_action: act });
  if (error) {
    b.disabled = false;
    return alertMsg(error.message.includes('cannot_ban_admin') ? 'You cannot ban an admin.' : 'Action failed: ' + error.message);
  }
  loadAdminList();
}

export function initAdmin() {
  initModeration();
  $('lbAdmin').onclick = openAdmin;
  $('adBack').onclick = showLobby;
  $('adStatus').onchange = loadAdminList;
  $('adBanned').onchange = loadAdminList;
  $('adSearch').onclick = loadAdminList;
  $('adQuery').addEventListener('keydown', e => { if (e.key === 'Enter') loadAdminList(); });
  $('adList').addEventListener('click', onAdminAction);
  document.querySelectorAll('[data-ad-tab]').forEach(b => b.addEventListener('click', () => setAdminTab(b.dataset.adTab)));
  $('adCheck').onclick = loadAdminList;
  $('adCode').addEventListener('keydown', e => { if (e.key === 'Enter') loadAdminList(); });
}
