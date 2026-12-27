/* Reply aur quoted message par jump. */
import { S } from '../../core/state.js';
import { $ } from '../../ui/dom.js';

export function startReply(b) {
  const name = S.users.get(b.dataset.uid)?.username || 'user';
  S.replyTo = { id: Number(b.dataset.mid) };
  $('rmReplyText').textContent = `Reply to @${name}: ${b.querySelector('.txt').textContent.slice(0, 60)}`;
  $('rmReply').classList.remove('hidden');
  $('rmInput').focus();
}

export function cancelReply() {
  S.replyTo = null;
  $('rmReply').classList.add('hidden');
}

export function gotoMsg(id) {
  const t = document.querySelector(`#rmBody [data-mid="${id}"]`);
  if (!t) return;
  t.scrollIntoView({ block: 'center' });
  t.classList.add('flash');
  setTimeout(() => t.classList.remove('flash'), 1200);
}
