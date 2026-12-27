/* Chhote shared UI helpers. */
import { FONTS } from '../core/config.js';
import { $, el } from './dom.js';

export function note(elm, text, ok = false) {
  elm.textContent = text;
  elm.className = `note ${ok ? 'ok' : 'err'}`;
  elm.classList.remove('hidden');
}

export function clearInfo(box) { box.querySelectorAll('.sys').forEach(n => n.remove()); }

export function info(text) { return el('div', 'sys', text); }

export const scrollDown = id => { const b = $(id); b.scrollTop = b.scrollHeight; };

export const fontCss = key => (FONTS.find(f => f.key === key) || FONTS[0]).css;

export const fmtDT = iso => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
