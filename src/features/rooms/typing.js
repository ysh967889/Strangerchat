/* Typing indicator. */
import { TYPING_IDLE_MS } from '../../core/config.js';
import { S } from '../../core/state.js';
import { sb } from '../../core/supabase.js';
import { $ } from '../../ui/dom.js';

export function joinTyping(rid) {
  leaveTyping();
  S.typCh = sb.channel(`typing-${rid}-${++S.chSeq}`, { config: { presence: { key: S.me.id } } })
    .on('presence', { event: 'sync' }, renderTyping)
    .subscribe();
}

export function leaveTyping() {
  clearTimeout(S.typTimer);
  S.typing = false;
  if (S.typCh) { sb.removeChannel(S.typCh); S.typCh = null; }
  $('rmTyping').textContent = '';
}

function trackTyping(on) {
  if (S.typCh && S.typCh.state === 'joined') S.typCh.track({ typing: on, username: S.me.username }).catch(() => {});
}

export function stopTyping() {
  clearTimeout(S.typTimer);
  if (S.typing) { S.typing = false; trackTyping(false); }
}

export function onTypingInput() {
  if (!$('rmInput').value.trim()) return stopTyping();
  if (!S.typing) { S.typing = true; trackTyping(true); }
  clearTimeout(S.typTimer);
  S.typTimer = setTimeout(stopTyping, TYPING_IDLE_MS);
}

function renderTyping() {
  if (!S.typCh) return;
  const names = [];
  for (const [id, metas] of Object.entries(S.typCh.presenceState())) {
    if (id !== S.me.id && metas.some(m => m.typing)) {
      names.push('@' + (S.users.get(id)?.username || String(metas[0].username || 'user')).slice(0, 20));
    }
  }
  $('rmTyping').textContent = !names.length ? ''
    : names.length === 1 ? `${names[0]} is typing...`
    : names.length === 2 ? `${names[0]} and ${names[1]} are typing...`
    : 'Several people are typing...';
}
