/* Emoji reactions. */
import { REACTIONS } from '../../core/config.js';
import { S } from '../../core/state.js';
import { sb } from '../../core/supabase.js';
import { el, alertMsg } from '../../ui/dom.js';

function setReact(mid, emo, uid, on) {
  let m = S.reacts.get(mid);
  if (!m) S.reacts.set(mid, m = new Map());
  let set = m.get(emo);
  if (!set) m.set(emo, set = new Set());
  if (on) set.add(uid); else set.delete(uid);
}

export function renderReacts(mid, bubble) {
  const b = bubble || document.querySelector(`#rmBody [data-mid="${mid}"]`);
  const box = b?.querySelector('.reacts');
  if (!box) return;
  box.replaceChildren();
  for (const [emo, set] of S.reacts.get(mid) || []) {
    if (!set.size) continue;
    const c = el('button', 'react' + (set.has(S.me.id) ? ' mine' : ''), `${emo} ${set.size}`);
    c.type = 'button';
    c.dataset.emoji = emo;
    c.dataset.mid = mid;
    box.append(c);
  }
}

export async function loadReactions(ids) {
  if (!ids.length) return;
  const { data } = await sb.from('stranger_reactions').select('msg_id,user_id,emoji').in('msg_id', ids);
  for (const r of data || []) setReact(r.msg_id, r.emoji, r.user_id, true);
  for (const id of ids) renderReacts(id);
}

export function onReactEvent(row, on) {
  if (!row || !document.querySelector(`#rmBody [data-mid="${row.msg_id}"]`)) return;
  setReact(row.msg_id, row.emoji, row.user_id, on);
  renderReacts(row.msg_id);
}

export async function toggleReact(mid, emo) {
  const has = !!S.reacts.get(mid)?.get(emo)?.has(S.me.id);
  setReact(mid, emo, S.me.id, !has);          // turant dikhao, fail hua to wapas
  renderReacts(mid);
  const row = { msg_id: mid, user_id: S.me.id, emoji: emo };
  const { error } = has
    ? await sb.from('stranger_reactions').delete().match(row)
    : await sb.from('stranger_reactions').insert(row);
  if (error) {
    setReact(mid, emo, S.me.id, has);
    renderReacts(mid);
    if ((error.message || '').includes('rate_limited')) alertMsg('Too many reactions. Please wait a moment.');
  }
}

export function togglePicker(b, mid) {
  const open = b.querySelector('.picker');
  document.querySelectorAll('#rmBody .picker').forEach(p => p.remove());
  if (open) return;
  const p = el('div', 'picker');
  for (const emo of REACTIONS) {
    const x = el('button', 'react', emo);
    x.type = 'button';
    x.dataset.emoji = emo;
    x.dataset.mid = mid;
    p.append(x);
  }
  b.querySelector('.reacts').after(p);
}
