/* Active users sidebar (site-wide presence). */
import { openBotCard } from './botcard.js';
import { S } from '../core/state.js';
import { sb } from '../core/supabase.js';
import { info } from '../ui/common.js';
import { $, el, flag } from '../ui/dom.js';

let presSubscribed = false;

export function ensurePresence() {
  if (S.presCh || !S.me) return;
  loadBot();
  S.presCh = sb.channel(`site-presence-${++S.chSeq}`, { config: { presence: { key: S.me.id } } })
    .on('presence', { event: 'sync' }, () => renderOnline())
    .subscribe(status => {
      if (status === 'SUBSCRIBED') { presSubscribed = true; trackPresence(); }
    });
}

export function closePresence() {
  presSubscribed = false;
  if (S.presCh) { sb.removeChannel(S.presCh); S.presCh = null; }
  $('onlineList').replaceChildren();
  $('onlineCount').textContent = '0';
}

// Apni maujoodgi batao (username / color badle to bhi update)
export async function trackPresence() {
  if (!presSubscribed || !S.presCh || !S.me) return;
  await S.presCh.track({
    id: S.me.id,
    username: S.me.username,
    country_code: S.me.country_code,
    show_flag: S.me.show_flag !== false,
    name_color: S.me.name_color,
  });
}

export function renderOnline() {
  if (!S.presCh || !S.me) return;
  const state = S.presCh.presenceState();
  const users = new Map();
  for (const metas of Object.values(state)) {
    for (const m of metas) if (m.id) users.set(m.id, m);
  }
  const list = [...users.values()].sort((a, b) => a.username.localeCompare(b.username));

  $('onlineCount').textContent = list.length + (S.bot ? 1 : 0);
  const box = $('onlineList');
  box.replaceChildren();
  if (S.bot) box.append(botRow());
  if (!list.length && !S.bot) return box.append(info('Nobody is online'));

  for (const u of list) {
    const row = el('div', 'onlineItem');
    row.dataset.uid = u.id; row.dataset.name = u.username;
    const name = el('span', 'onlineName',
      `${u.show_flag && u.country_code ? flag(u.country_code) + ' ' : ''}@${u.username}${u.id === S.me.id ? ' (you)' : ''}`);
    name.style.color = u.name_color || '';
    row.append(el('span', 'onlineDot'), name);
    box.append(row);
  }
}

// Moderator bot: 24x7 active, hamesha active list mein (DB se naam)
function botRow() {
  const row = el('div', 'onlineItem onlineBot');
  row.append(el('span', 'onlineDot'), el('span', 'onlineName', `🤖 @${S.bot.username}`), el('span', 'botTag', 'Moderator · 24x7'));
  row.onclick = e => { e.stopPropagation(); openBotCard(); };
  return row;
}

export async function loadBot() {
  const { data } = await sb.rpc('get_bot_info');
  S.bot = data?.[0] || null;
  renderOnline();
}
