/* Admin: account deletion requests. */
import { sb } from '../../core/supabase.js';
import { loadAdminList } from './panel.js';
import { info, fmtDT } from '../../ui/common.js';
import { $, el, alertMsg, confirmMsg } from '../../ui/dom.js';

export async function loadDeletion() {
  const box = $('adList');
  const code = $('adCode').value.trim();
  box.replaceChildren();
  if (!code) return box.append(info('Enter the deletion code from the email above.'));
  const { data, error } = await sb.rpc('admin_deletion_lookup', { p_code: code });
  if (error) return box.append(info('Could not load: ' + error.message));
  if (!data.length) return box.append(info('This code is wrong or was not found.'));
  const r = data[0];
  const card = el('div', 'modItem');
  const head = el('div', 'modHead');
  head.append(document.createTextNode('@' + r.username));
  if (r.expired) head.append(el('span', 'pill red', 'code expired'));
  card.append(head,
    el('div', 'modMeta', `Email: ${r.email || 'Guest (no email)'} · Joined ${fmtDT(r.joined)} · Requested ${fmtDT(r.requested)}`),
    el('div', 'modMsg', r.reason || '(no reason given)'));
  const row = el('div', 'row start');
  if (!r.expired) { const d = el('button', 'danger-btn', 'Delete account permanently'); d.dataset.act = 'delacct'; d.dataset.code = code; row.append(d); }
  card.append(row);
  box.append(card);
}

export async function deleteAccount(btn) {
  if (!(await confirmMsg('This account, its messages and reactions will be deleted permanently. Are you sure?'))) return;
  btn.disabled = true;
  const { error } = await sb.rpc('admin_delete_account', { p_code: btn.dataset.code });
  if (error) {
    btn.disabled = false;
    return alertMsg(error.message.includes('code_expired') ? 'The code has expired.'
      : error.message.includes('cannot_delete_admin') ? 'An admin account cannot be deleted.' : 'Delete failed: ' + error.message);
  }
  $('adCode').value = '';
  await alertMsg('The account has been deleted.');
  loadAdminList();
}
