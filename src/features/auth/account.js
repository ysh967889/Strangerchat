/* Settings ka account hissa: email link, password, deletion request. */
import { CONTACT_EMAIL } from '../../core/config.js';
import { S } from '../../core/state.js';
import { sb } from '../../core/supabase.js';
import { getAuthState, maskEmail, friendlyAuthError, EMAIL_RE, MIN_PASS } from './session.js';
import { note } from '../../ui/common.js';
import { APP_URL, $, el, alertMsg, confirmMsg } from '../../ui/dom.js';

export async function renderAccount() {
  const st = await getAuthState();
  $('acStatus').textContent = st.linked
    ? `Account linked: ${maskEmail(st.email)}`
    : 'Guest account: no email or password set.';
  $('acPending').classList.toggle('hidden', !st.pending);
  if (st.pending) $('acPending').textContent = `Confirmation pending: ${maskEmail(st.pending)}. Email ka link kholein.`;
  $('acGuest').classList.toggle('hidden', st.linked);
  $('acLinked').classList.toggle('hidden', !st.linked);
}

// Guest ko email + password se link karo. Supabase confirmation link bhejta hai.
async function onCreateAccount() {
  const email = $('acEmail').value.trim().toLowerCase();
  const p1 = $('acPass1').value;
  const p2 = $('acPass2').value;
  const msg = $('acMsg');
  if (!EMAIL_RE.test(email)) return note(msg, 'Please enter a valid email.');
  if (p1.length < MIN_PASS) return note(msg, `Password must be at least ${MIN_PASS} characters.`);
  if (p1 !== p2) return note(msg, 'The two passwords do not match.');

  $('acCreate').disabled = true;
  try {
    const { error } = await sb.auth.updateUser({ email, password: p1 }, { emailRedirectTo: APP_URL });
    if (error) throw error;
    $('acPass1').value = '';
    $('acPass2').value = '';
    note(msg, `A confirmation link was sent to ${maskEmail(email)}. Your account will be linked once you open it.`, true);
    await renderAccount();
  } catch (e) {
    note(msg, friendlyAuthError(e));
  } finally {
    $('acCreate').disabled = false;
  }
}

async function onChangePassword() {
  const p1 = $('acNewPass1').value;
  const p2 = $('acNewPass2').value;
  const msg = $('acMsg');
  if (p1.length < MIN_PASS) return note(msg, `Password must be at least ${MIN_PASS} characters.`);
  if (p1 !== p2) return note(msg, 'The two passwords do not match.');

  $('acChangePass').disabled = true;
  try {
    const { error } = await sb.auth.updateUser({ password: p1 });
    if (error) throw error;
    $('acNewPass1').value = '';
    $('acNewPass2').value = '';
    note(msg, 'Password badal gaya.', true);
  } catch (e) {
    note(msg, friendlyAuthError(e));
  } finally {
    $('acChangePass').disabled = false;
  }
}

async function onRequestDeletion() {
  if (!(await confirmMsg('Generate a deletion code? This is only a request: your account is deleted only after you email the code and an admin verifies it.'))) return;
  const reason = $('dlReason').value.trim();
  const { data: code, error } = await sb.rpc('request_account_deletion', { p_reason: reason });
  if (error) return alertMsg('Could not create the code. Please try again.');

  const box = $('dlBox');
  box.replaceChildren();
  box.className = 'note ok';
  box.append(document.createTextNode('Aapka deletion code: '), el('b', null, code),
    document.createTextNode(' (valid for 7 days). Include this code and a reason in your email. If your account is linked to an email, send it from that address. '));
  if (CONTACT_EMAIL) {
    const body = `Username: @${S.me.username}\nDeletion code: ${code}\nReason: ${reason || '(write here)'}\n\nI am the owner of this account and want it permanently deleted.`;
    const a = el('a', null, 'Mail bhejein');
    a.href = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent('Account deletion request: @' + S.me.username)}&body=${encodeURIComponent(body)}`;
    box.append(a);
  } else {
    box.append(document.createTextNode('(The site contact email is not set: add VITE_CONTACT_EMAIL to .env.)'));
  }
}

export function initAccount() {
  $('acCreate').onclick = onCreateAccount;
  $('acChangePass').onclick = onChangePassword;
  $('dlReq').onclick = onRequestDeletion;
}
