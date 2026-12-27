/* Admin panel: reports aur users. Asli permission server par hai. */
import { S } from '../../core/state.js';
import { sb } from '../../core/supabase.js';
import { loadDeletion, deleteAccount } from './deletion.js';
import { renderAdminBugs } from '../bugs.js';
import { showLobby } from '../lobby.js';
import { info, fmtDT } from '../../ui/common.js';
import { $, el, alertMsg, confirmMsg } from '../../ui/dom.js';
import { show } from '../../ui/screens.js';

// Asli permission server par hai (is_admin + RPC checks). Ye UI sirf admin ko dikhta hai.
const ROOM_NAMES = { 1: 'General', 2: 'International', 3: 'Pakistani' };

function openAdmin() {
  if (!S.isAdmin) return;
  show('admin');
  setAdminTab(S.adminTab);
}

export function openAdminTab(tab) {
  S.adminTab = tab;
  openAdmin();
}

function setAdminTab(tab) {
  S.adminTab = tab;
  document.querySelectorAll('[data-ad-tab]').forEach(b => b.classList.toggle('on', b.dataset.adTab === tab));
  $('ad-reports').classList.toggle('hidden', tab !== 'reports');
  $('ad-users').classList.toggle('hidden', tab !== 'users');
  $('ad-del').classList.toggle('hidden', tab !== 'deletions');
  $('ad-bugs').classList.toggle('hidden', tab !== 'bugs');
  $('ad-history').classList.toggle('hidden', tab !== 'history');
  $('adList').classList.toggle('hidden', tab === 'bugs' || tab === 'history');
  loadAdminList();
}

export async function loadAdminList() {
  if (S.adminTab === 'bugs') return renderAdminBugs($('ad-bugs'));
  if (S.adminTab === 'history') return loadHistory();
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
  box.replaceChildren();
  if (error) return box.append(info('Could not load: ' + (error.message === 'not_admin' ? 'You are not an admin.' : error.message)));
  if (!data.length) return box.append(info(reports ? 'No reports.' : 'No users found.'));
  for (const row of data) box.append(reports ? reportCard(row) : userCard(row));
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
  row.append(r.banned ? modBtn('Unban user', 'light', 'unban', r) : modBtn('Ban user', 'danger-btn', 'ban', r));
  card.append(row);
  return card;
}

function userCard(u) {
  const card = el('div', 'modItem');
  const head = el('div', 'modHead');
  head.append(document.createTextNode('@' + u.username));
  if (u.banned) head.append(el('span', 'pill red', 'banned'));
  card.append(head);
  card.append(el('div', 'modMeta', `Open reports: ${u.open_reports} · Messages: ${u.msgs} · Joined ${fmtDT(u.created_at)}`));
  const row = el('div', 'row start');
  row.append(u.banned ? modBtn('Unban', 'light', 'unban', u) : modBtn('Ban', 'danger-btn', 'ban', u));
  card.append(row);
  return card;
}

async function onAdminAction(e) {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const { act, uid } = b.dataset;
  if (act === 'delacct') return deleteAccount(b);
  const mid = b.dataset.mid != null ? Number(b.dataset.mid) : null;
  const ask = {
    delete: 'This message will be deleted permanently. Continue?',
    ban: 'Ban this user? They will not be able to send or read room messages.',
    unban: 'Unban this user? Their old open reports will be dismissed.',
    hide: 'Hide this message from everyone? (You can unhide it later.)',
  }[act];
  if (ask && !(await confirmMsg(ask))) return;

  b.disabled = true;
  const { error } = (act === 'ban' || act === 'unban')
    ? await sb.rpc('admin_set_ban', { p_user: uid, p_banned: act === 'ban' })
    : await sb.rpc('admin_review', { p_message: mid, p_reported: uid, p_action: act });
  if (error) {
    b.disabled = false;
    return alertMsg(error.message.includes('cannot_ban_admin') ? 'You cannot ban an admin.' : 'Action failed: ' + error.message);
  }
  loadAdminList();
}

// History: har 25 minute ki clear hui room chat + clear runs
async function loadHistory() {
  const box = $('ad-history');
  const [msgs, runs] = await Promise.all([
    sb.rpc('admin_room_history', { p_room: null, p_query: $('adHistQuery').value.trim(), p_limit: 200 }),
    sb.rpc('admin_clear_runs', { p_limit: 50 }),
  ]);
  box.querySelectorAll('.histBody').forEach(n => n.remove());
  const body = el('div', 'histBody');
  if (msgs.error) {
    body.append(info('Could not load: ' + (msgs.error.message === 'not_admin' ? 'You are not an admin.' : msgs.error.message)));
  } else {
    body.append(el('div', 'sec', 'Clear runs (har 25 minute)'));
    if (runs.error) body.append(info('Could not load runs: ' + runs.error.message));
    else if (!runs.data.length) body.append(info('Abhi tak koi clear run nahi hua.'));
    for (const r of runs.data || []) {
      body.append(el('div', 'histRun', `${r.room_name}: ${r.cleared_count} messages clear · ${fmtDT(r.started_at)}`));
    }
    body.append(el('div', 'sec', 'Archived messages'));
    if (!msgs.data.length) body.append(info('Koi archived message nahi.'));
    for (const m of msgs.data) body.append(historyCard(m));
  }
  box.append(body);
}

function historyCard(m) {
  const card = el('div', 'modItem');
  const head = el('div', 'modHead');
  head.append(el('span', '', `[${m.room_name}] @${m.username ?? 'user'}${m.is_bot ? ' 🤖' : ''}`),
    el('span', 'muted small', ` · ${fmtDT(m.created_at)}`));
  if (m.report_count) head.append(el('span', 'bugTag', `${m.report_count} report`));
  card.append(head, el('div', 'ptext', m.content));
  return card;
}

export function initAdmin() {
  $('lbAdmin').onclick = openAdmin;
  $('adBack').onclick = showLobby;
  $('adStatus').onchange = loadAdminList;
  $('adBanned').onchange = loadAdminList;
  $('adSearch').onclick = loadAdminList;
  $('adQuery').addEventListener('keydown', e => { if (e.key === 'Enter') loadAdminList(); });
  $('adList').addEventListener('click', onAdminAction);
  document.querySelectorAll('[data-ad-tab]').forEach(b => b.addEventListener('click', () => setAdminTab(b.dataset.adTab)));
  $('adCheck').onclick = loadAdminList;
  $('adHistSearch').onclick = loadAdminList;
  $('adHistQuery').addEventListener('keydown', e => { if (e.key === 'Enter') loadAdminList(); });
  $('adCode').addEventListener('keydown', e => { if (e.key === 'Enter') loadAdminList(); });
}
