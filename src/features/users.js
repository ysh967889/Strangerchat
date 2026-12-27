import { badge } from './controls.js';
/* User cache aur bubble styling. */
import { DEFAULT_APPEARANCE } from '../core/config.js';
import { S } from '../core/state.js';
import { sb } from '../core/supabase.js';
import { trackPresence } from './presence.js';
import { fontCss } from '../ui/common.js';
import { flag } from '../ui/dom.js';
import { refreshHeader } from '../ui/screens.js';

const USER_COLS = 'id,username,country_code,font_key,name_color,show_flag';

const DEFAULT_USER = {
  username: 'user', country_code: null,
  font_key: DEFAULT_APPEARANCE.font_key, name_color: DEFAULT_APPEARANCE.name_color, show_flag: false,
};

function cacheUser(u) {
  if (!u?.id) return;
  S.users.set(u.id, {
    username: u.username,
    country_code: u.country_code,
    font_key: u.font_key || DEFAULT_APPEARANCE.font_key,
    name_color: u.name_color || DEFAULT_APPEARANCE.name_color,
    show_flag: u.show_flag !== false,
  });
}

// Ek query mein sab users. force=true ho to cache ignore karke fresh data.
export async function loadUsers(ids, force = false) {
  const need = [...new Set(ids)].filter(id => force || !S.users.has(id));
  if (!need.length) return;
  const { data, error } = await sb.from('stranger_users').select(USER_COLS).in('id', need);
  if (!error) for (const u of data || []) cacheUser(u);
  for (const id of need) if (!S.users.has(id)) S.users.set(id, { ...DEFAULT_USER });
}

// Bubble ka font, username ka text, flag aur name color ek jagah se set hota hai.
// Font bubble par lagta hai, to username aur message dono usi font mein dikhte hain.
export function styleBubble(b, u) {
  badge(b);
  const d = u || DEFAULT_USER;
  b.style.fontFamily = fontCss(d.font_key);
  const who = b.querySelector('.who');
  if (who) {
    who.textContent = d.show_flag && d.country_code
      ? `${flag(d.country_code)} @${d.username}`
      : `@${d.username}`;
    who.style.color = d.name_color;
  }
}

// Jis user ka appearance badla, uske sab visible bubbles turant update
export function restyleUser(uid) {
  const u = S.users.get(uid);
  if (!u) return;
  document.querySelectorAll(`#rmBody [data-uid="${uid}"]`).forEach(b => styleBubble(b, u));
}

// Kisi user ne username / font / color / flag badla
export function onUserUpdate(row) {
  if (!row?.id) return;
  if (row.id === S.me?.id) {
    applyMe({ ...S.me, ...row });
  } else if (S.users.has(row.id)) {
    cacheUser({ ...S.users.get(row.id), ...row, id: row.id });
  } else {
    return;
  }
  restyleUser(row.id);
}

export function applyMe(data) {
  S.me = data;
  cacheUser(data);
  refreshHeader();
  trackPresence();   // room mein naya username / color turant dikhe
}
