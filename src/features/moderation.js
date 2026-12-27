/* Admin panel ka Moderation tab */
import { S } from '../core/state.js';
import { sb } from '../core/supabase.js';
import { $, el, alertMsg, confirmMsg } from '../ui/dom.js';
import { punishForm, openControls, sync } from './controls.js';

async function run(fn, args) {
  const { error } = await sb.rpc(fn, args);
  if (error) return alertMsg('Action failed: ' + error.message);
  await sync();
  loadModeration();
}

function line(text, label, onClick) {
  const row = el('div', 'modLine');
  const b = el('button', 'light', label);
  b.onclick = onClick;
  row.append(el('span', '', text), b);
  return row;
}

export async function loadModeration() {
  openControls();
  $('staffBox').classList.toggle('hidden', !S.isAdmin);
  const r = await sb.rpc('mod_restricted');
  $('restList').replaceChildren(...(r.data && !r.data.length ? [el('div', 'muted small', 'No one is muted or banned.')] : r.error ? [el('div', 'sys', r.error.message)] : r.data.map(u => line(
    `@${u.username}: ${u.banned ? 'banned' : 'muted'}${u.until ? ' until ' + new Date(u.until).toLocaleString() : ''}`,
    u.banned ? 'Unban' : 'Unmute',
    () => u.banned ? run('admin_set_ban', { p_user: u.user_id, p_banned: false })
      : run('mod_punish', { p_user: u.user_id, p_type: 'unmute', p_hours: 0, p_reason: '' })))));
  if (!S.isAdmin) return;
  const roles = (await sb.rpc('staff_roles')).data?.filter(x => x.role === 'Mod') || [];
  const names = (await sb.from('stranger_users').select('id,username').in('id', roles.map(x => x.user_id))).data || [];
  $('staffList').replaceChildren(...(names.length ? [] : [el('div', 'muted small', 'No moderators yet.')]), ...names.map(u => line('@' + u.username, 'Remove', () => run('admin_set_mod', { p_user: u.id, p_on: false }))));
}

async function findUser(inputId) {
  const name = $(inputId).value.trim().toLowerCase().replace(/^@/, '');
  const { data } = await sb.from('stranger_users').select('id,username').eq('username', name).maybeSingle();
  if (!data) await alertMsg('No user with that username.');
  return data;
}

export function initModeration() {
  $('staffAdd').onclick = async () => {
    const u = await findUser('staffName');
    if (u) run('admin_set_mod', { p_user: u.id, p_on: true });
  };
  $('actFind').onclick = async () => {
    const u = await findUser('actName');
    if (!u) return;
    const purge = el('button', 'danger-btn', 'Delete last 24h messages');
    purge.onclick = async () => { if (await confirmMsg(`Delete @${u.username}'s room messages from the last 24 hours?`)) run('mod_purge', { p_user: u.id }); };
    $('actBox').replaceChildren(el('b', '', '@' + u.username), punishForm(u.id, loadModeration), purge);
  };
}
