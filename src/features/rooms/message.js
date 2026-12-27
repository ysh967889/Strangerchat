/* Ek message bubble: text, links, mention. */
import { S } from '../../core/state.js';
import { renderReacts } from './reactions.js';
import { styleBubble } from '../users.js';
import { el, timeStr, alertMsg, confirmMsg } from '../../ui/dom.js';

export function roomBubble(m) {
  const mine = m.sender_id === S.me.id;
  const b = el('div', 'bub ' + (mine ? 'me' : 'them'));
  b.dataset.mid = m.id;
  b.dataset.uid = m.sender_id;
  b.append(el('span', 'who'));
  if (m.reply_to && m.reply_snippet) {
    const q = el('div', 'quote');
    q.dataset.goto = m.reply_to;
    q.append(el('b', null, '@' + (S.users.get(m.reply_uid)?.username || 'user')), document.createTextNode(' ' + m.reply_snippet));
    b.append(q);
  }
  b.append(msgContent(m.content), el('div', 'reacts'));

  const t = el('span', 't', timeStr(m.created_at));
  const act = (label, key) => { const a = el('span', 'act', label); a.dataset[key] = m.id; t.append(' ', a); };
  act('reply', 'reply');
  act('react', 'reactOpen');
  if (!mine) {
    const r = el('span', 'rp', 'report');
    r.dataset.rmsg = m.id;
    t.append(' ', r);
  }
  b.append(t);
  if (!mine && mentionsMe(m.content)) b.classList.add('mention');
  styleBubble(b, S.users.get(m.sender_id));
  renderReacts(m.id, b);
  return b;
}

const URL_RE = /\b((?:https?:\/\/|www\.)[^\s<>"']+)/gi;

export const mentionsMe = text => new RegExp(`(^|[^a-z0-9_])@${S.me.username}(?![a-z0-9_])`, 'i').test(text);

// Links default mein blocked: sirf label dikhta hai, click par warning ke baad hi khulta hai
function msgContent(text) {
  const box = el('span', 'txt');
  let last = 0;
  for (const mt of text.matchAll(URL_RE)) {
    const url = mt[1].replace(/[.,!?;:)\]]+$/, '');
    addText(box, text.slice(last, mt.index));
    const l = el('button', 'lnk', '🔗 link hidden (click to view)');
    l.type = 'button';
    l.dataset.url = url;
    box.append(l);
    last = mt.index + url.length;
  }
  addText(box, text.slice(last));
  return box;
}

function addText(box, str) {
  for (const part of str.split(/(@[a-z0-9_]{3,20})/g)) {
    if (!part) continue;
    if (/^@[a-z0-9_]{3,20}$/.test(part)) box.append(el('span', part.slice(1) === S.me.username ? 'tag meTag' : 'tag', part));
    else box.append(document.createTextNode(part));
  }
}

export async function openLink(raw) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw); } catch { return alertMsg('This link is not valid.'); }
  if (!['http:', 'https:'].includes(u.protocol)) return;
  const ok = await confirmMsg(`This is an external link (${u.hostname}).\nBeware of scams and phishing: never share passwords, OTPs or money.\n\n${u.href}\n\nOpen it?`);
  if (ok) window.open(u.href, '_blank', 'noopener,noreferrer');
}
