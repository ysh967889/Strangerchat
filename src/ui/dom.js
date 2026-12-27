export const APP_URL = window.location.origin + window.location.pathname;

export const $ = id => document.getElementById(id);

export function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

export const isCode = c => /^[A-Z]{2}$/.test(c || '');

export const flag = c =>
  isCode(c) ? String.fromCodePoint(...[...c].map(ch => 127397 + ch.charCodeAt(0))) : '🌐';

const regionNames = (typeof Intl !== 'undefined' && Intl.DisplayNames)
  ? new Intl.DisplayNames(['en'], { type: 'region' }) : null;

export const cname = c => {
  if (!isCode(c)) return 'Unknown';
  try { return regionNames ? regionNames.of(c) : c; } catch { return c; }
};

export const timeStr = iso =>
  new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });

// Cloudflare trace se country code (IP save nahi hota)
export async function detectCountry() {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const txt = await (await fetch('https://www.cloudflare.com/cdn-cgi/trace',
      { signal: ctrl.signal, cache: 'no-store' })).text();
    clearTimeout(timer);
    const loc = txt.split('\n').find(l => l.startsWith('loc='))?.split('=')[1];
    return isCode(loc) && loc !== 'XX' ? loc : null;
  } catch {
    return null;
  }
}

/* ---------- dialog (alert / confirm) ---------- */
let resolver = null;

export function dialog(msg, confirm = false) {
  return new Promise(res => {
    if (resolver) resolver(false);
    resolver = res;
    $('dlgMsg').textContent = msg;
    $('dlgCancel').classList.toggle('hidden', !confirm);
    $('dlg').classList.remove('hidden');
    $('dlgOk').focus();
  });
}
export const alertMsg = msg => dialog(msg, false);
export const confirmMsg = msg => dialog(msg, true);

export function wireDialog() {
  const close = result => {
    $('dlg').classList.add('hidden');
    const r = resolver; resolver = null;
    if (r) r(result);
  };
  $('dlgOk').onclick = () => close(true);
  $('dlgCancel').onclick = () => close(false);
  $('dlg').addEventListener('click', e => { if (e.target.id === 'dlg') close(false); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !$('dlg').classList.contains('hidden')) close(false);
  });
}