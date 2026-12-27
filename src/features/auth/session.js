/* Session, profile load aur boot helpers. */
import { S } from '../../core/state.js';
import { sb } from '../../core/supabase.js';
import { showLobby } from '../lobby.js';
import { applyMe } from '../users.js';
import { $, alertMsg } from '../../ui/dom.js';
import { show } from '../../ui/screens.js';

sb.auth.onAuthStateChange(event => { if (event === 'PASSWORD_RECOVERY') S.recoveryMode = true; });

/* getSession() sirf browser ka saved token padhta hai. Agar user Supabase se delete ho chuka ho to
   purana token FK error deta hai, isliye server se verify karke hi session maante hain. */
export async function freshSession() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return { data: { session: null } };
  const { data: { user }, error } = await sb.auth.getUser();
  if (error || !user) { await sb.auth.signOut(); return { data: { session: null } }; }
  return { data: { session } };
}

export async function loadMe(uid) {
  const { data: banNote } = await sb.rpc('lift_my_ban');
  const { data, error } = await sb.from('stranger_users').select('*').eq('id', uid).maybeSingle();
  if (error) { await alertMsg('Could not load profile: ' + error.message); return show('setup'); }
  if (!data) return show('setup');

  if (data.banned) {
    const why = banNote ? ' Reason: ' + banNote.replace(/^[^:]*: /, '') : '';
    if (data.banned_until) {
      // session rakhte hain, taaki ban khatam hone par guest wapas aa sake
      await alertMsg('You are banned until ' + new Date(data.banned_until).toLocaleString() + '.' + why);
    } else {
      await alertMsg('Your account has been restricted.' + why);
      await sb.auth.signOut();
    }
    return show('setup');
  }

  applyMe(data);
  const adm = await sb.rpc('is_admin');
  S.isAdmin = adm.data === true;
  S.isMod = !S.isAdmin && (await sb.rpc('is_staff')).data === true;
  sb.rpc('touch_seen');   // guest cleanup ke liye last seen

  // country pehli baar save karo (sirf agar abhi tak nahi hai)
  if (!data.country_code && S.country) {
    const { data: d } = await sb.from('stranger_users')
      .update({ country_code: S.country }).eq('id', uid).select('*').single();
    if (d) applyMe(d);
  }
  showLobby();
}

export async function getAuthState() {
  const { data: { user } } = await sb.auth.getUser();
  return {
    linked: !!user?.email,          // email + password set ho chuka hai
    email: user?.email || null,
    pending: user?.new_email || null, // confirmation ka wait
  };
}

export const maskEmail = e => (e || '').replace(/^(.).*(@.*)$/, (_, a, d) => a + '***' + d);

export function friendlyAuthError(e) {
  const m = (e?.message || '').toLowerCase();
  if (m.includes('already')) return 'This email is already used by another account.';
  if (m.includes('password')) return `Password is too weak or shorter than ${MIN_PASS} characters.`;
  if (m.includes('rate') || m.includes('too many')) return 'Too many attempts. Please try again later.';
  return 'Something went wrong: ' + (e?.message || 'please try again.');
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const MIN_PASS = 8;

// Setup screen ke andar tabs: guest | login | signup
export function setAuthTab(name) {
  const tabName = name === 'forgot' || name === 'reset' ? 'login' : name;
  document.querySelectorAll('[data-auth-tab]').forEach(b =>
    b.classList.toggle('on', b.dataset.authTab === tabName));
  for (const t of ['guest', 'login', 'signup', 'forgot', 'reset']) $('tab-' + t).classList.toggle('hidden', t !== name);
  $('s-setup').querySelector('.tabs').classList.toggle('hidden', name === 'reset');
  show('setup');
}
