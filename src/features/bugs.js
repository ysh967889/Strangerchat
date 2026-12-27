import { sb } from '../core/supabase.js';
import { el, timeStr, alertMsg } from '../ui/dom.js';

const MAX_FILES = 3, MAX_BYTES = 25 * 1024 * 1024;
const STATUS = { open: 'Open', accepted: 'Accepted', in_progress: 'In progress', resolved: 'Resolved', rejected: 'Rejected' };
let me = null, root = null, body = null, tab = 'report';

export function initBugs(user) { me = user; }

/* ---------- helpers ---------- */
const badge = s => el('span', 'bugTag bug-' + s, STATUS[s] || s);
const fmt = iso => new Date(iso).toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' });

async function filesFor(bugId) {
  const { data } = await sb.from('stranger_bug_files').select('path,name,kind').eq('bug_id', bugId);
  const wrap = el('div', 'bugFiles');
  for (const f of data || []) {
    const { data: s } = await sb.storage.from('bug-files').createSignedUrl(f.path, 3600);
    if (!s) continue;
    if (f.kind === 'image') {
      const a = el('a'); a.href = s.signedUrl; a.target = '_blank'; a.rel = 'noopener';
      const i = el('img'); i.src = s.signedUrl; i.alt = f.name; i.loading = 'lazy'; a.append(i); wrap.append(a);
    } else {
      const v = el('video'); v.src = s.signedUrl; v.controls = true; v.preload = 'metadata'; wrap.append(v);
    }
  }
  return wrap;
}

/* ---------- user-facing panel ---------- */
function build() {
  if (root) return;
  root = el('div', 'modal hidden');
  const box = el('div', 'modalBox bugBox');
  const bar = el('div', 'bar'); const close = el('button', 'light', '✕'); close.type = 'button';
  bar.append(el('span', null, 'Bugs'), close);
  const tabs = el('div', 'tabs');
  for (const [k, l] of [['report', 'Report a bug'], ['mine', 'My reports'], ['resolved', 'Bug Resolver']]) {
    const b = el('button', 'tab', l); b.type = 'button'; b.dataset.t = k; tabs.append(b);
  }
  body = el('div', 'pad bugBody');
  box.append(bar, tabs, body); root.append(box); document.body.append(root);
  close.onclick = () => root.classList.add('hidden');
  root.addEventListener('click', e => { if (e.target === root) root.classList.add('hidden'); });
  tabs.addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (b) go(b.dataset.t); });
}

export function openBugs(t = 'report') { build(); root.classList.remove('hidden'); go(t); }

function go(t) {
  tab = t;
  root.querySelectorAll('[data-t]').forEach(b => b.classList.toggle('on', b.dataset.t === t));
  body.replaceChildren();
  if (t === 'report') return renderForm();
  if (t === 'mine') return renderMine();
  return renderResolved();
}

function renderForm() {
  const title = el('input'); title.maxLength = 100; title.placeholder = 'Short title, e.g. "Cannot send messages in General room"';
  const desc = el('textarea'); desc.rows = 5; desc.maxLength = 2000; desc.placeholder = 'What happened? What did you expect? Steps to reproduce...';
  const file = el('input'); file.type = 'file'; file.multiple = true; file.accept = 'image/*,video/*';
  const hint = el('div', 'muted small', `Optional: up to ${MAX_FILES} screenshots or screen recordings (max 25 MB each).`);
  const msg = el('div', 'note hidden'); msg.setAttribute('role', 'alert');
  const send = el('button', null, 'Submit bug report'); send.type = 'button';
  const who = el('div', 'muted small', `Reporting as @${me.username}. Your username is shown with your report.`);
  body.append(el('div', 'lbl', 'Title'), title, el('div', 'lbl', 'Description'), desc, el('div', 'lbl', 'Attachments'), file, hint, who, send, msg);

  const say = (t, err = true) => { msg.textContent = t; msg.className = 'note ' + (err ? 'err' : 'ok'); };
  send.onclick = async () => {
    const t = title.value.trim(), d = desc.value.trim(), files = [...file.files];
    if (t.length < 5) return say('Please enter a title (at least 5 characters).');
    if (d.length < 10) return say('Please describe the bug (at least 10 characters).');
    if (files.length > MAX_FILES) return say(`You can attach at most ${MAX_FILES} files.`);
    for (const f of files) {
      if (!/^(image|video)\//.test(f.type)) return say(`"${f.name}" is not an image or video.`);
      if (f.size > MAX_BYTES) return say(`"${f.name}" is larger than 25 MB.`);
    }
    send.disabled = true; msg.className = 'note hidden';
    try {
      const { data: bug, error } = await sb.from('stranger_bugs').insert({ user_id: me.id, title: t, description: d }).select('id').single();
      if (error) throw error;
      let failed = 0;
      for (const [i, f] of files.entries()) {
        const path = `${me.id}/${bug.id}/${i}-${f.name.replace(/[^\w.\-]/g, '_')}`;
        const up = await sb.storage.from('bug-files').upload(path, f, { contentType: f.type });
        if (up.error) { failed++; continue; }
        const { error: e2 } = await sb.from('stranger_bug_files').insert({ bug_id: bug.id, path, name: f.name, kind: f.type.startsWith('video') ? 'video' : 'image' });
        if (e2) failed++;
      }
      title.value = ''; desc.value = ''; file.value = '';
      say(failed ? `Report sent, but ${failed} attachment(s) failed to upload.` : 'Thank you! Your bug report has been sent.', !!failed);
    } catch (e) {
      say(/bug_rate_limited/.test(e.message) ? 'You are sending reports too fast. Please try again later.' : 'Could not send the report: ' + e.message);
    } finally { send.disabled = false; }
  };
}

async function renderMine() {
  body.append(el('div', 'sys', 'Loading...'));
  const { data, error } = await sb.from('stranger_bugs').select('id,title,description,status,admin_note,created_at').eq('user_id', me.id).order('id', { ascending: false });
  if (tab !== 'mine') return;
  body.replaceChildren();
  if (error) return body.append(el('div', 'sys', error.message));
  if (!data.length) return body.append(el('div', 'sys', 'You have not reported any bugs yet.'));
  for (const b of data) body.append(await bugCard(b));
}

async function renderResolved() {
  body.append(el('div', 'sys', 'Loading...'));
  const { data, error } = await sb.rpc('resolved_bugs');
  if (tab !== 'resolved') return;
  body.replaceChildren(el('div', 'muted small', 'Bugs reported by our users and fixed. Thank you for helping improve the site!'));
  if (error) return body.append(el('div', 'sys', error.message));
  if (!data.length) return body.append(el('div', 'sys', 'No bugs have been resolved yet.'));
  for (const b of data) {
    const c = el('div', 'bugCard');
    c.append(el('div', 'bugTitle', '✅ ' + b.title), el('div', 'muted small', `Reported by @${b.username} · Fixed on ${fmt(b.resolved_at)}`));
    if (b.admin_note) c.append(el('div', 'small', b.admin_note));
    body.append(c);
  }
}

async function bugCard(b, extra) {
  const c = el('div', 'bugCard');
  const head = el('div', 'bugTitle', b.title + ' '); head.append(badge(b.status));
  c.append(head, el('div', 'muted small', `${b.username ? '@' + b.username + ' · ' : ''}${fmt(b.created_at)}`), el('div', 'bugDesc', b.description));
  if (b.admin_note) c.append(el('div', 'small', 'Admin note: ' + b.admin_note));
  c.append(await filesFor(b.id));
  if (extra) c.append(extra);
  return c;
}

/* ---------- admin tab ---------- */
export async function renderAdminBugs(box) {
  box.replaceChildren();
  const sel = el('select');
  for (const [k, l] of [['', 'All bugs'], ['open', 'Open'], ['accepted', 'Accepted'], ['in_progress', 'In progress'], ['resolved', 'Resolved'], ['rejected', 'Rejected']]) {
    const o = el('option', null, l); o.value = k; sel.append(o);
  }
  sel.value = 'open';
  const list = el('div');
  box.append(sel, list);
  const load = async () => {
    list.replaceChildren(el('div', 'sys', 'Loading...'));
    const { data, error } = await sb.rpc('admin_bugs', { p_status: sel.value });
    list.replaceChildren();
    if (error) return list.append(el('div', 'sys', error.message === 'not_admin' ? 'You are not an admin.' : error.message));
    if (!data.length) return list.append(el('div', 'sys', 'No bugs here.'));
    for (const b of data) {
      const note = el('input'); note.placeholder = 'Note shown to the reporter (optional)'; note.maxLength = 500; note.value = b.admin_note || '';
      const row = el('div', 'row start');
      for (const [s, l] of [['accepted', 'Accept'], ['in_progress', 'In progress'], ['resolved', 'Mark resolved'], ['rejected', 'Reject']]) {
        const btn = el('button', s === 'resolved' ? '' : 'light', l); btn.type = 'button';
        btn.disabled = b.status === s;
        btn.onclick = async () => {
          btn.disabled = true;
          const { error: e } = await sb.rpc('admin_set_bug', { p_bug: b.id, p_status: s, p_note: note.value });
          if (e) { btn.disabled = false; return alertMsg('Update failed: ' + e.message); }
          load();
        };
        row.append(btn);
      }
      const extra = el('div'); extra.append(note, row);
      list.append(await bugCard(b, extra));
    }
  };
  sel.onchange = load; load();
}

/* ---------- public "thank you" card on the lobby ---------- */
export async function renderThanks(box) {
  const { data } = await sb.rpc('resolved_bugs');
  const list = (data || []).slice(0, 5);
  box.classList.toggle('hidden', !list.length);
  if (!list.length) return;
  const head = el('div', 'thanksHead', '✅ Recently fixed bugs. Thanks to our reporters!');
  const more = el('button', 'light', 'See all'); more.type = 'button'; more.onclick = () => openBugs('resolved');
  box.replaceChildren(head, ...list.map(b => el('div', 'small', `@${b.username} reported: ${b.title}`)), more);
}
