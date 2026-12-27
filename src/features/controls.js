/* Mute/ban form, announcement, slow mode, staff badge, activity log */
import { S } from '../core/state.js';
import { sb } from '../core/supabase.js';
import { $, el, alertMsg } from '../ui/dom.js';
import { renderOnline } from './presence.js';

let roles = new Map();
export const badge = b => {
  const who = b.querySelector('.who');
  if (who) who.dataset.role = roles.get(b.dataset.uid) || '';
};

export const roleOf = id => roles.get(id);

export async function sync() {
  if (!S.me) return;
  const [s, r] = await Promise.all([sb.from('stranger_settings').select('*').single(), sb.rpc('staff_roles')]);
  if (r.data) roles = new Map(r.data.map(x => [x.user_id, x.role]));
  document.querySelectorAll('#rmBody [data-uid]').forEach(badge);
  renderOnline();
  if (!s.data) return;
  $('notice').textContent = s.data.notice;
  $('notice').classList.toggle('hidden', !s.data.notice);
  return s.data;
}

export function punishForm(uid, done) {
  const box = el('div', 'row start punish');
  const pick = el('select');
  for (const [v, t] of [['mute:1', 'Mute 1 hour'], ['mute:24', 'Mute 1 day'], ['mute:168', 'Mute 7 days'],
    ['ban:1', 'Ban 1 hour'], ['ban:24', 'Ban 1 day'], ['ban:168', 'Ban 7 days'], ['ban:0', 'Ban permanently'], ['unmute:0', 'Remove mute']]) {
    const o = el('option', '', t); o.value = v; pick.append(o);
  }
  const why = el('input'); why.placeholder = 'Reason'; why.maxLength = 200;
  const go = el('button', 'danger-btn', 'Apply');
  go.onclick = async () => {
    const [type, hours] = pick.value.split(':');
    if (type !== 'unmute' && !why.value.trim()) return alertMsg('Please write a reason.');
    go.disabled = true;
    const { error } = await sb.rpc('mod_punish', { p_user: uid, p_type: type, p_hours: Number(hours), p_reason: why.value.trim() });
    go.disabled = false;
    if (error) return alertMsg('Action failed: ' + error.message);
    await alertMsg('Done.');
    done();
  };
  box.append(pick, why, go);
  return box;
}

export async function openControls() {
  $('ctlNotice').disabled = !S.isAdmin;
  $('logBox').classList.toggle('hidden', !S.isAdmin);
  const s = await sync();
  if (s) { $('ctlSlow').value = s.slow_seconds; $('ctlNotice').value = s.notice; }
}

export function initControls() {
  $('ctlSave').onclick = async () => {
    const { error } = await sb.rpc('set_controls', { p_slow: Number($('ctlSlow').value), p_notice: $('ctlNotice').value.trim() });
    if (error) return alertMsg('Could not save: ' + error.message);
    await sync();
    alertMsg('Saved.');
  };
  $('logBox').ontoggle = async () => {
    if (!$('logBox').open) return;
    const { data, error } = await sb.rpc('mod_log_list');
    $('logList').replaceChildren(...(error ? [el('div', 'sys', error.message)] : data.map(x => el('div', 'modMeta',
      [new Date(x.at).toLocaleString(), '@' + (x.actor || '?'), x.action, x.target && '@' + x.target, x.note].filter(Boolean).join(' · ')))));
  };
  setInterval(sync, 30000);
  setTimeout(sync, 3000);
}
