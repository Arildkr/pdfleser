// Små hjelpere for DOM, dialoger, varsler og sideintervaller.

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') node.innerHTML = v;
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function basename(p) {
  return String(p).split(/[\\/]/).pop();
}
export function dirname(p) {
  const parts = String(p).split(/[\\/]/);
  parts.pop();
  return parts.join('\\');
}
export function stripPdf(name) {
  return name.replace(/\.pdf$/i, '');
}
export function joinPath(dir, name) {
  return dir.replace(/[\\/]+$/, '') + '\\' + name;
}
export function safeFileName(s) {
  return String(s).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120) || 'uten navn';
}

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} kB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// ---------- Varsler ----------
export function toast(message, { type = 'info', timeout = 3500, action } = {}) {
  let host = $('#toasts');
  const t = el('div', { class: `toast toast-${type}` }, el('span', {}, message));
  if (action) t.append(el('button', { class: 'link', onclick: () => { action.run(); t.remove(); } }, action.label));
  host.append(t);
  if (timeout) setTimeout(() => t.classList.add('fade'), timeout);
  if (timeout) setTimeout(() => t.remove(), timeout + 400);
  return t;
}

// ---------- Modal dialog ----------
// Returnerer { root, body, footer, close, closed }. Esc og klikk utenfor lukker.
export function modal({ title, wide = false, className = '', onClose } = {}) {
  const backdrop = el('div', { class: 'modal-backdrop' });
  const body = el('div', { class: 'modal-body' });
  const footer = el('div', { class: 'modal-footer' });
  let resolveClosed;
  const closed = new Promise((r) => (resolveClosed = r));
  const close = (value) => {
    if (!backdrop.isConnected) return;
    if (onClose && onClose(value) === false) return;
    backdrop.remove();
    document.removeEventListener('keydown', onKey, true);
    resolveClosed(value);
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(null); }
  };
  const box = el('div', { class: `modal ${wide ? 'modal-wide' : ''} ${className}`, role: 'dialog', 'aria-label': title },
    el('div', { class: 'modal-header' },
      el('h2', {}, title),
      el('button', { class: 'icon-btn', title: 'Lukk (Esc)', onclick: () => close(null), html: icon('x') })),
    body, footer);
  backdrop.append(box);
  backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) close(null); });
  document.addEventListener('keydown', onKey, true);
  document.body.append(backdrop);
  return { root: box, body, footer, close, closed };
}

export function button(label, onclick, { primary = false, danger = false, title, disabled } = {}) {
  return el('button', { class: `btn ${primary ? 'btn-primary' : ''} ${danger ? 'btn-danger' : ''}`, onclick, title, disabled }, label);
}

export function field(label, control, hint) {
  return el('label', { class: 'field' }, el('span', { class: 'field-label' }, label), control, hint ? el('span', { class: 'field-hint' }, hint) : null);
}

export function select(options, value) {
  const s = el('select');
  for (const [v, label] of options) s.append(el('option', { value: v, selected: String(v) === String(value) }, label));
  return s;
}

export function prompt(title, label, value = '', { type = 'text' } = {}) {
  const m = modal({ title });
  const input = el('input', { type, value, autocomplete: type === 'password' ? 'current-password' : 'off' });
  m.body.append(field(label, input));
  m.footer.append(button('Avbryt', () => m.close(null)), button('OK', () => m.close(input.value), { primary: true }));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') m.close(input.value); });
  setTimeout(() => { input.focus(); input.select(); });
  return m.closed;
}

// ---------- Fremdrift ----------
export function progressDialog(title) {
  let cancelled = false;
  const m = modal({ title, onClose: (v) => { if (v !== 'done') { cancelled = true; } } });
  const label = el('div', { class: 'progress-label' }, 'Starter …');
  const bar = el('div', { class: 'progress-fill' });
  m.body.append(label, el('div', { class: 'progress' }, bar));
  const cancelBtn = button('Avbryt', () => { cancelled = true; label.textContent = 'Avbryter …'; cancelBtn.disabled = true; });
  m.footer.append(cancelBtn);
  return {
    get cancelled() { return cancelled; },
    set(text, fraction) {
      if (text != null) label.textContent = text;
      if (fraction != null) bar.style.width = `${Math.max(0, Math.min(1, fraction)) * 100}%`;
    },
    done() { m.close('done'); },
  };
}

// ---------- Sideintervaller ----------
// "1-3, 5, 8-" → [[1,3],[5,5],[8,total]]. Kaster feil med norsk melding ved ugyldig input.
export function parseRangeGroups(text, total) {
  const groups = [];
  const parts = String(text).split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) throw new Error('Skriv inn minst én side eller ett intervall.');
  for (const part of parts) {
    const m = part.match(/^(\d*)\s*[-–]\s*(\d*)$/) || part.match(/^(\d+)$/);
    if (!m) throw new Error(`Forstår ikke «${part}». Bruk f.eks. 1-3, 5, 8-`);
    let a, b;
    if (m.length === 2) { a = b = +m[1]; } else { a = m[1] ? +m[1] : 1; b = m[2] ? +m[2] : total; }
    if (a < 1 || b < 1 || a > total || b > total) throw new Error(`«${part}» er utenfor dokumentet (1–${total}).`);
    groups.push(a <= b ? [a, b] : [b, a]);
  }
  return groups;
}
export function parseRanges(text, total) {
  const pages = [];
  for (const [a, b] of parseRangeGroups(text, total)) for (let i = a; i <= b; i++) pages.push(i);
  return pages;
}

// ---------- Ikoner (inline SVG, Lucide-stil) ----------
const ICONS = {
  volume: '<path d="M11 4.7a.7.7 0 0 0-1.2-.5L6.4 7.6A1.4 1.4 0 0 1 5.4 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.4a1.4 1.4 0 0 1 1 .4l3.4 3.4a.7.7 0 0 0 1.2-.5z"/><path d="M16 9a5 5 0 0 1 0 6"/><path d="M19.4 18.4a9 9 0 0 0 0-12.8"/>',
  pause: '<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>',
  play: '<path d="M6 4l14 8-14 8z"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
  open: '<path d="M6 14l1.5-2.9A2 2 0 0 1 9.2 10H20a2 2 0 0 1 1.9 2.5l-1.5 6A2 2 0 0 1 18.5 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.7.9l.8 1.2a2 2 0 0 0 1.7.9H18a2 2 0 0 1 2 2v2"/>',
  save: '<path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7"/><path d="M7 3v4a1 1 0 0 0 1 1h7"/>',
  print: '<path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><path d="M6 9V3h12v6"/><rect x="6" y="14" width="12" height="8" rx="1"/>',
  sidebar: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>',
  chevLeft: '<path d="m15 18-6-6 6-6"/>',
  chevRight: '<path d="m9 18 6-6-6-6"/>',
  chevDown: '<path d="m6 9 6 6 6-6"/>',
  chevUp: '<path d="m18 15-6-6-6 6"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  minus: '<path d="M5 12h14"/>',
  rotateCw: '<path d="M21 12a9 9 0 1 1-9-9c2.5 0 4.8 1 6.5 2.8L21 8"/><path d="M21 3v5h-5"/>',
  rotateCcw: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.7 2.7L3 8"/><path d="M3 3v5h5"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  cursor: '<path d="M4.04 4.6a.5.5 0 0 1 .56-.56l15 6a.5.5 0 0 1-.1.95l-6.13 1.6a2 2 0 0 0-1.44 1.43l-1.6 6.14a.5.5 0 0 1-.94.1z"/>',
  highlighter: '<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>',
  pen: '<path d="M21.2 6.8a1 1 0 0 0-4-4L3.8 16.2a2 2 0 0 0-.5.8l-1.3 4.4a.5.5 0 0 0 .6.6l4.4-1.3a2 2 0 0 0 .8-.5z"/>',
  text: '<path d="M4 7V4h16v3"/><path d="M9 20h6"/><path d="M12 4v16"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
  view: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  tools: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z"/>',
  layers: '<path d="m12.8 2.2a2 2 0 0 0-1.6 0L2.6 6.1a1 1 0 0 0 0 1.8l8.6 3.9a2 2 0 0 0 1.6 0l8.6-3.9a1 1 0 0 0 0-1.8z"/><path d="m2 12 9.2 4.2a2 2 0 0 0 1.6 0L22 12"/><path d="m2 17 9.2 4.2a2 2 0 0 0 1.6 0L22 17"/>',
  merge: '<path d="m8 6 4-4 4 4"/><path d="M12 2v10.3a4 4 0 0 1-1.2 2.9L4 22"/><path d="m20 22-5-5"/>',
  split: '<path d="M16 3h5v5"/><path d="M8 3H3v5"/><path d="M12 22v-8.3a4 4 0 0 0-1.2-2.9L3 3"/><path d="m15 9 6-6"/>',
  scan: '<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><path d="M7 8h8"/><path d="M7 12h10"/><path d="M7 16h6"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
  grip: '<circle cx="9" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="18" r="1"/>',
  maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',
  presentation: '<path d="M2 3h20"/><path d="M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3"/><path d="m7 21 5-5 5 5"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  stamp: '<path d="M5 22h14"/><path d="M19.27 13.73A2.5 2.5 0 0 0 17.5 13h-11A2.5 2.5 0 0 0 4 15.5V17a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-1.5c0-.66-.26-1.3-.73-1.77Z"/><path d="M14 13V8.5C14 7 15 7 15 5a3 3 0 0 0-6 0c0 2 1 2 1 3.5V13"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  bookmark: '<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/>',
  redact: '<path d="M3 5h18"/><rect x="3" y="10" width="14" height="5" rx="1" fill="currentColor"/><path d="M3 20h10"/>',
  note: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 9h8"/><path d="M8 13h5"/>',
  fitWidth: '<path d="M3 12h18"/><path d="m7 8-4 4 4 4"/><path d="m17 8 4 4-4 4"/>',
  fitPage: '<rect x="6" y="3" width="12" height="18" rx="2"/><path d="M12 7v10"/><path d="m9.5 9.5 2.5-2.5 2.5 2.5"/><path d="m9.5 14.5 2.5 2.5 2.5-2.5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  grid: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
};
export function icon(name, size = 18) {
  return `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

// Liten nedtrekksmeny knyttet til en knapp.
export function popupMenu(anchor, items) {
  // Klikk på knappen mens menyen er åpen: musetrykket lukket den nettopp, så ikke åpne den igjen.
  if (anchor.getBoundingClientRect && Date.now() - (anchor._menuClosedAt || 0) < 500) { anchor._menuClosedAt = 0; return; }
  closePopups();
  const menu = el('div', { class: 'popup-menu' });
  for (const it of items) {
    if (it === '-') { menu.append(el('div', { class: 'popup-sep' })); continue; }
    if (it.header) { menu.append(el('div', { class: 'popup-header' }, it.header)); continue; }
    menu.append(el('button', {
      class: `popup-item ${it.checked ? 'checked' : ''}`,
      disabled: it.disabled,
      onclick: () => { closePopups(); it.run(); },
    }, el('span', { class: 'popup-check' }, it.checked ? '✓' : ''), el('span', {}, it.label), it.hint ? el('span', { class: 'popup-hint' }, it.hint) : null));
  }
  document.body.append(menu);
  // `anchor` er enten en knapp eller et punkt { x, y } (høyreklikk).
  const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };
  const left = Math.min(r.left, window.innerWidth - menu.offsetWidth - 8);
  const isButton = !!anchor.getBoundingClientRect;
  const below = r.bottom + (isButton ? 4 : 0);
  const above = (isButton ? r.top - 4 : r.top) - menu.offsetHeight;
  let top = below;
  if (below + menu.offsetHeight > window.innerHeight - 8) {
    if (above >= 8) top = above;
    else if (isButton) {
      // Får ikke plass over eller under: legg den under knappen og la den rulle, så knappen ikke dekkes.
      menu.style.maxHeight = `${window.innerHeight - below - 8}px`;
      menu.style.overflowY = 'auto';
    } else top = Math.max(8, window.innerHeight - 8 - menu.offsetHeight);
  }
  menu.style.left = `${Math.max(8, left)}px`;
  menu.style.top = `${top}px`;
  setTimeout(() => document.addEventListener('mousedown', outside, true));
  document.addEventListener('keydown', escape, true);
  menu.tabIndex = -1;
  function escape(e) { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); closePopups(); } }
  function outside(e) {
    if (menu.contains(e.target)) return;
    if (anchor.contains?.(e.target)) anchor._menuClosedAt = Date.now();
    closePopups();
  }
  menu._outside = outside;
  menu._escape = escape;
}
export function closePopups() {
  for (const m of $$('.popup-menu')) {
    document.removeEventListener('mousedown', m._outside, true);
    document.removeEventListener('keydown', m._escape, true);
    m.remove();
  }
}
