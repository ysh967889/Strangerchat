/* Guest setup, signup, login, password reset. */
import { SUPABASE_URL, SUPABASE_ANON_KEY, USERNAME_RE } from '../../core/config.js';
import { S } from '../../core/state.js';
import { sb } from '../../core/supabase.js';
import { freshSession, loadMe, getAuthState, maskEmail, friendlyAuthError, EMAIL_RE, MIN_PASS, setAuthTab } from './session.js';
import { showLobby } from '../lobby.js';
import { applyMe } from '../users.js';
import { note } from '../../ui/common.js';
import { APP_URL, $ } from '../../ui/dom.js';

const LOGIN_FN_URL = `${SUPABASE_URL}/functions/v1/login-with-username`;

let loginFails = 0;

let loginLockedUntil = 0;

let forgotCooldown = 0;

async function onSetup() {
  const username = $('suUser').value.trim().toLowerCase();
  const bio = $('suBio').value.trim().slice(0, 200);
  const msg = $('suMsg');

  if (!USERNAME_RE.test(username)) return note(msg, 'Username sirf a-z, 0-9, _ (3 se 20 characters).');
  if (!$('suAge').checked) return note(msg, 'You must be 18 or older to continue.');

  $('suBtn').disabled = true;
  try {
    let { data: { session } } = await freshSession();
    if (!session) {
      const { data, error } = await sb.auth.signInAnonymously();
      if (error) throw error;
      session = data.session;
    }

    // Setup beech mein ruka tha aur profile pehle se hai, to wahi use karo
    const { data: existing } = await sb.from('stranger_users')
      .select('*').eq('id', session.user.id).maybeSingle();
    if (existing) return loadMe(session.user.id);

    const { data, error } = await sb.from('stranger_users').insert({
      id: session.user.id,
      username,
      country_code: S.country,
      bio,
      age_confirmed: true,
    }).select('*').single();
    if (error) throw error;

    applyMe(data);
    showLobby();
  } catch (e) {
    note(msg, e.code === '23505' ? 'That username is already taken.' : (e.message || 'Something went wrong.'));
  } finally {
    $('suBtn').disabled = false;
  }
}

// Sign up = guest session + username + email/password link (confirmation mail jata hai)
async function onSignup() {
  const username = $('snUser').value.trim().toLowerCase();
  const email = $('snEmail').value.trim().toLowerCase();
  const p1 = $('snPass1').value;
  const p2 = $('snPass2').value;
  const bio = $('snBio').value.trim().slice(0, 200);
  const msg = $('snMsg');

  if (!USERNAME_RE.test(username)) return note(msg, 'Username sirf a-z, 0-9, _ (3 se 20 characters).');
  if (!EMAIL_RE.test(email)) return note(msg, 'Please enter a valid email.');
  if (p1.length < MIN_PASS) return note(msg, `Password must be at least ${MIN_PASS} characters.`);
  if (p1 !== p2) return note(msg, 'The two passwords do not match.');
  if (!$('snAge').checked) return note(msg, 'You must be 18 or older to continue.');

  $('snBtn').disabled = true;
  try {
    let { data: { session } } = await freshSession();
    if (session) {
      const st = await getAuthState();
      if (st.linked) return note(msg, 'You are already logged in to an account. Please log out first.');
    } else {
      const { data, error } = await sb.auth.signInAnonymously();
      if (error) throw error;
      session = data.session;
    }

    const uid = session.user.id;
    const { data: existing } = await sb.from('stranger_users').select('id').eq('id', uid).maybeSingle();
    const profile = { username, bio, country_code: S.country, age_confirmed: true };
    const { error: pErr } = existing
      ? await sb.from('stranger_users').update(profile).eq('id', uid)
      : await sb.from('stranger_users').insert({ id: uid, ...profile });
    if (pErr) throw pErr;

    const { error: lErr } = await sb.auth.updateUser(
      { email, password: p1 }, { emailRedirectTo: APP_URL });
    if (lErr) throw lErr;

    $('snPass1').value = '';
    $('snPass2').value = '';
    $('liUser').value = username;
    note(msg, `A confirmation link was sent to ${maskEmail(email)}. After opening it, log in from the Login tab.`, true);
  } catch (e) {
    note(msg, e.code === '23505' ? 'That username is already taken.' : friendlyAuthError(e));
  } finally {
    $('snBtn').disabled = false;
  }
}

// Username + password. Server function email dhoondh kar login karta hai (email browser ko nahi milta).
async function onLogin() {
  const username = $('liUser').value.trim().toLowerCase();
  const password = $('liPass').value;
  const msg = $('liMsg');
  if (!USERNAME_RE.test(username) || !password) return note(msg, 'Please enter both username and password.');
  if (Date.now() < loginLockedUntil) {
    const secs = Math.ceil((loginLockedUntil - Date.now()) / 1000);
    return note(msg, `Too many failed attempts. Try again in ${secs} seconds.`);
  }

  $('liBtn').disabled = true;
  let step = 'server';
  try {
    const res = await fetch(LOGIN_FN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify({ username, password }),
    });
    const body = await res.json().catch(() => ({}));

    if (!res.ok || !body.access_token) {
      loginFails++;
      if (loginFails >= 5) { loginLockedUntil = Date.now() + 60_000; loginFails = 0; }
      return note(msg, body.error === 'email_not_confirmed'
        ? 'Please open the confirmation link sent to your email first.'
        : 'Incorrect username or password.');
    }

    loginFails = 0;
    step = 'session';
    const { data, error } = await sb.auth.setSession({
      access_token: body.access_token,
      refresh_token: body.refresh_token,
    });
    if (error) throw error;
    $('liPass').value = '';
    step = 'profile';
    await loadMe(data.user.id);
  } catch (e) {
    console.error('Login failed at step:', step, e);
    note(msg, step === 'server'
      ? 'Could not reach the login server. Check that the login-with-username function is deployed in Supabase.'
      : `Login failed while loading your ${step}: ${e.message}`);
  } finally {
    $('liBtn').disabled = false;
  }
}

function showLogin() {
  $('liUser').value = '';
  $('liPass').value = '';
  $('liMsg').classList.add('hidden');
  setAuthTab('login');
  $('liUser').focus();
}

async function onForgot() {
  const email = $('fgEmail').value.trim().toLowerCase();
  const msg = $('fgMsg');
  if (!EMAIL_RE.test(email)) return note(msg, 'Sahi email likhein.');
  if (Date.now() < forgotCooldown) return note(msg, 'Thodi der baad dobara try karein.');
  forgotCooldown = Date.now() + 30_000;

  $('fgBtn').disabled = true;
  try {
    // Email registered ho ya na ho, message ek jaisa rahe (email list nikalne se bachav)
    await sb.auth.resetPasswordForEmail(email, { redirectTo: APP_URL });
  } catch { /* ignore: generic message neeche dikhega */ }
  finally { $('fgBtn').disabled = false; }
  note(msg, 'Agar ye email registered hai, to password reset link bhej diya gaya hai. Inbox aur spam dono check karein.', true);
}

async function onSetNewPassword() {
  const p1 = $('rsPass1').value;
  const p2 = $('rsPass2').value;
  const msg = $('rsMsg');
  if (p1.length < MIN_PASS) return note(msg, `Password kam se kam ${MIN_PASS} characters ka ho.`);
  if (p1 !== p2) return note(msg, 'Dono passwords match nahi kar rahe.');

  $('rsBtn').disabled = true;
  try {
    const { data: { user } } = await sb.auth.getUser();
    if (!user) throw new Error('no_session');
    const { error } = await sb.auth.updateUser({ password: p1 });
    if (error) throw error;
    S.recoveryMode = false;
    await sb.auth.signOut();          // naye password se fresh login karwayein
    $('rsPass1').value = '';
    $('rsPass2').value = '';
    setAuthTab('login');
    note($('liMsg'), 'Password badal gaya. Ab naye password se login karein.', true);
  } catch (e) {
    note(msg, e.message === 'no_session'
      ? 'Reset link expire ho gaya hai. Forgot password se dobara link mangayein.'
      : friendlyAuthError(e));
  } finally {
    $('rsBtn').disabled = false;
  }
}

export function initAuth() {
  $('suBtn').onclick = onSetup;
  document.querySelectorAll('[data-auth-tab]').forEach(b =>
    b.addEventListener('click', () => setAuthTab(b.dataset.authTab)));
  $('snBtn').onclick = onSignup;
  $('liForgot').onclick = () => { $('fgMsg').classList.add('hidden'); $('fgEmail').value = ''; setAuthTab('forgot'); };
  $('fgBack').onclick = () => setAuthTab('login');
  $('fgBtn').onclick = onForgot;
  $('rsBtn').onclick = onSetNewPassword;
  $('liBtn').onclick = onLogin;
  $('liPass').addEventListener('keydown', e => { if (e.key === 'Enter') onLogin(); });
}
