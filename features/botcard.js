/* Bot popup: help, safety, aur admin ke mod tools. */
import { S } from '../core/state.js';
import { openBugs } from './bugs.js';
import { openAdminTab } from './admin/panel.js';
import { openChats } from './profile.js';
import { $, el, alertMsg } from '../ui/dom.js';

let root = null;
const close = () => root?.classList.add('hidden');

// Sawaal room mein bhejta hai, bot wahin jawab deta hai
function ask(question) {
  close();
  if (S.screen !== 'room') return alertMsg('Pehle koi room join karo, phir bot se poochho.');
  const input = $('rmInput');
  input.value = `@${S.bot.username} ${question}`;
  if (question) $('rmSend').click(); else input.focus();
}

// Fixed jawab: inpar API ka paisa nahi lagta
const info = text => () => { close(); alertMsg(text); };

function sections() {
  const list = [
    ['🤖 Bot se poochho', [
      ['✍️ Apna sawaal likho', () => ask('')],
      ['🎲 Ice breaker', () => ask('baat shuru karne ke liye ek mazedaar sawaal do')],
      ['😂 Joke sunao', () => ask('ek saaf-suthra joke sunao')],
      ['🧠 Quiz', () => ask('ek chhota quiz sawaal poochho')],
      ['📝 Chat summary', () => ask('abhi ki baat cheet ka summary do')],
    ]],
    ['🛡️ Safety aur help', [
      ['📜 Rules', () => window.open('/rules.html', '_blank', 'noopener')],
      ['🚩 Report kaise karein', info('Kisi message ke neeche "report" par click karo. Khatra ho to 112 par call karo.')],
      ['🚫 Block kaise karein', info('User ke naam par click karke profile kholo. Block ka option private chat mein milta hai.')],
      ['🔒 Safety tips', info('OTP, password, phone number, address ya paise kisi ko mat do.\nAnjaan link soch samajh kar kholo.')],
      ['🧹 Chat clear', info('Room chat har 25 minute mein clear hoti hai. Admin history dekh sakta hai. Private chat clear nahi hoti.')],
    ]],
    ['⚙️ Shortcuts', [
      ['💬 Private chats', () => { close(); openChats(); }],
      ['🐞 Bug report', () => { close(); openBugs('report'); }],
      ['✅ Fixed bugs', () => { close(); openBugs('resolved'); }],
    ]],
  ];
  if (S.isAdmin) {
    const tab = (label, key) => [label, () => { close(); openAdminTab(key); }];
    list.push(['👮 Mod tools (sirf admin)', [
      tab('🚩 Reports', 'reports'),
      tab('👥 Users / Ban', 'users'),
      tab('🕘 Chat history', 'history'),
      tab('🐞 Bugs', 'bugs'),
      tab('🗑️ Account deletion', 'deletions'),
    ]]);
  }
  return list;
}

export function openBotCard() {
  if (!S.bot) return;
  if (!root) {
    root = el('div', 'botOverlay');
    root.onclick = e => { if (e.target === root) close(); };
    document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
    document.body.append(root);
  }
  const card = el('div', 'botCard');
  const x = el('button', 'light', '✕');
  x.onclick = close;
  const head = el('div', 'bar');
  head.append(el('span', null, `🤖 @${S.bot.username}`), x);
  const body = el('div', 'pad');
  body.append(el('div', 'muted small', 'AI bot hai, insaan nahi. 24x7 help aur moderation.'));
  for (const [title, items] of sections()) {
    const grid = el('div', 'botGrid');
    for (const [label, run] of items) {
      const b = el('button', 'light', label);
      b.type = 'button';
      b.onclick = run;
      grid.append(b);
    }
    body.append(el('div', 'botSec', title), grid);
  }
  card.append(head, body);
  root.replaceChildren(card);
  root.classList.remove('hidden');
}
