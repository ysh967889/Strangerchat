export const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
export const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const USERNAME_RE = /^[a-z0-9_]{3,20}$/;
export const INTERESTS = ['Music', 'Movies', 'Study', 'Sports', 'Coding', 'Travel', 'Gaming', 'Books', 'Food', 'Art', 'Fitness', 'Startups'];

// Font keys SQL ke check constraint se match honi chahiye (supabase/sql/01_setup.sql)
export const FONTS = [
  { key: 'tahoma',    label: 'Tahoma (default)', css: 'Tahoma, Verdana, sans-serif' },
  { key: 'verdana',   label: 'Verdana',          css: 'Verdana, Geneva, sans-serif' },
  { key: 'georgia',   label: 'Georgia (serif)',  css: 'Georgia, "Times New Roman", serif' },
  { key: 'palatino',  label: 'Palatino',         css: '"Palatino Linotype", Palatino, serif' },
  { key: 'trebuchet', label: 'Trebuchet',        css: '"Trebuchet MS", Helvetica, sans-serif' },
  { key: 'courier',   label: 'Courier (mono)',   css: '"Courier New", Courier, monospace' },
  { key: 'impact',    label: 'Impact (bold)',    css: 'Impact, "Arial Narrow", sans-serif' },
  { key: 'comic',     label: 'Comic Sans',       css: '"Comic Sans MS", "Comic Neue", cursive' },
];

// Name color presets (SQL mein hex format check hota hai)
export const NAME_COLORS = ['#05689a', '#c0392b', '#27ae60', '#8e44ad', '#d35400', '#2c3e50'];

export const DEFAULT_APPEARANCE = { font_key: 'tahoma', name_color: NAME_COLORS[0], show_flag: true };

// Ye settings is device par save hoti hain (localStorage)
export const PREF_KEY = 'stranger_prefs_v1';
export const DEFAULT_PREFS = { showTime: true, compact: false, sound: true };

export const CONTACT_EMAIL = import.meta.env.VITE_CONTACT_EMAIL || '';   // account-delete mails yahin aayengi
export const REACTIONS = ['👍', '😂', '❤️', '😮', '😢'];            // SQL check constraint se match
export const TYPING_IDLE_MS = 3000;
export const SEND_GAP_MS = 400;     // spam se bachne ke liye min gap between sends
export const ROOM_MSG_MAX = 300;
export const HISTORY_LIMIT = 100;
