/* Dark mode, room search, emoji bar, DM notification */
import { $, el } from '../ui/dom.js';
import { getUnreadTotal } from './dm.js';

export function initExtras() {
  const root = document.documentElement;
  const read = () => { try { return localStorage.getItem('sc_theme'); } catch { return null; } };
  root.classList.toggle('dark', read() === 'dark');
  const theme = el('button', 'topBtn', 'Dark mode');
  theme.onclick = () => {
    const d = root.classList.toggle('dark');
    try { localStorage.setItem('sc_theme', d ? 'dark' : 'light'); } catch { /* private mode */ }
  };
  document.querySelector('.top').append(theme);

  if ('Notification' in window && Notification.permission === 'default') {
    const bell = el('button', 'topBtn', 'Notifications');
    bell.onclick = async () => { await Notification.requestPermission(); bell.remove(); };
    document.querySelector('.top').append(bell);
  }
  let last = 0;
  window.addEventListener('dm-unread', () => {
    const n = getUnreadTotal();
    if (n > last && document.hidden && window.Notification?.permission === 'granted') new Notification('Stranger Chat', { body: 'You have a new private message.' });
    last = n;
  });

  const find = el('input', 'roomFind');
  find.placeholder = 'Search messages in this room';
  find.oninput = () => {
    const q = find.value.trim().toLowerCase();
    document.querySelectorAll('#rmBody .bub').forEach(b => b.classList.toggle('hidden', !!q && !b.textContent.toLowerCase().includes(q)));
  };
  $('rmBody').before(find);

  const bar = el('div', 'emojiBar');
  for (const e of ['😀', '😂', '😍', '😎', '😢', '👍', '🙏', '🔥']) {
    const b = el('button', 'light', e);
    b.onclick = () => { $('rmInput').value += e; $('rmInput').focus(); };
    bar.append(b);
  }
  $('rmInput').parentElement.before(bar);
}
