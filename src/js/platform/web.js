// Nettversjonen: samme app, men window.api er laget med nettleserfunksjoner i stedet for Electron.
//
// Filer får «virtuelle stier» (web\<nr>\<navn>.pdf) slik at resten av appen kan jobbe med
// stier som før. I Chrome og Edge brukes File System Access API, så «Lagre» skriver tilbake
// til samme fil og «Velg mappe» lagrer filer i en mappe. Andre nettlesere laster ned i stedet.
// Alt skjer lokalt i nettleseren: ingen filer sendes til noen server.
import { renderSheets, SHEET_CSS } from '../print-render.js';
import { el, modal, button } from '../ui.js';

const FS = typeof window.showOpenFilePicker === 'function';
const PDF_TYPES = [{ description: 'PDF', accept: { 'application/pdf': ['.pdf'] } }];
const DOCX_TYPES = [{ description: 'Word-dokument', accept: { 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'] } }];

const files = new Map(); // sti → { handle?, file?, bytes? }
const dirs = new Map(); // mappesti → { handle? } (handle mangler: last ned i stedet)
let seq = 0;
const nameOf = (p) => String(p).split(/[\\/]/).pop();
const register = (entry, name) => { const p = `web\\${++seq}\\${name}`; files.set(p, entry); return p; };

// ---------- Innstillinger og nylige filer (localStorage + IndexedDB for filhåndtak) ----------
const LS = 'pdfleser:settings';
const loadSettings = () => { try { return JSON.parse(localStorage.getItem(LS)) || {}; } catch { return {}; } };
const saveSettings = (s) => localStorage.setItem(LS, JSON.stringify(s));

function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('pdfleser', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('handles');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbDo(mode, fn) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction('handles', mode);
    const req = fn(tx.objectStore('handles'));
    tx.oncomplete = () => res(req?.result);
    tx.onerror = () => rej(tx.error);
  });
}
const idbGet = (k) => idbDo('readonly', (s) => s.get(k)).catch(() => null);
const idbPut = (k, v) => idbDo('readwrite', (s) => s.put(v, k)).catch(() => {});

// Filer åpnet med håndtak lagres i IndexedDB under en fast nøkkel (recent\<id>\<navn>), slik at
// de kan åpnes igjen fra «Nylige filer» (nettleseren spør om lov første gang etter omstart).
async function openHandle(h) {
  const key = `recent\\${await handleKey(h)}\\${h.name}`;
  files.set(key, { handle: h });
  await idbPut(key, h);
  return key;
}
async function handleKey(h) {
  // Samme fil skal gi samme nøkkel: finn et eksisterende håndtak som peker på samme fil.
  for (const [k, v] of await idbAll()) {
    if (typeof v?.isSameEntry !== 'function') continue;
    try { if (await v.isSameEntry(h)) return k.split('\\')[1]; } catch { /* ignorer */ }
  }
  return 'h' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}
// Nettlesere uten filhåndtak (Firefox, Safari): en kopi av filen lagres i IndexedDB, så den kan
// åpnes igjen fra «Nylig åpnet» og når fanene gjenopprettes. Id-en starter med «b» (blob).
const MAX_STORED = 150 * 1024 * 1024;
const isStored = (p) => /^recent\\b/.test(String(p));
// Oversikt over lagrede kopier (navn, størrelse, endret), så samme fil gjenbruker samme nøkkel.
const storedIndex = new Map();
idbAll().then((all) => { for (const [k, v] of all) if (v?.blob) storedIndex.set(k, `${v.name}|${v.size}|${v.lastModified}`); }).catch(() => {});
const sig = (f) => `${f.name}|${f.size}|${f.lastModified}`;
function storedKeyFor(file) {
  for (const [k, v] of storedIndex) if (v === sig(file)) return k;
  return `recent\\b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}\\${file.name}`;
}
function storeCopy(key, file) {
  storedIndex.set(key, sig(file));
  return idbPut(key, { blob: file, name: file.name, size: file.size, lastModified: file.lastModified });
}
async function openFileObj(file) {
  if (file.size > MAX_STORED) return register({ file }, file.name);
  const key = storedKeyFor(file);
  files.set(key, { file });
  await storeCopy(key, file);
  return key;
}
async function idbAll() {
  const db = await idb();
  return new Promise((res) => {
    const out = [];
    const c = db.transaction('handles').objectStore('handles').openCursor();
    c.onsuccess = () => { const cur = c.result; if (!cur) return res(out); out.push([cur.key, cur.value]); cur.continue(); };
    c.onerror = () => res(out);
  });
}
function addRecent(p) {
  if (!String(p).startsWith('recent\\')) return;
  const s = loadSettings();
  s.recent = [p, ...(s.recent || []).filter((x) => x !== p)].slice(0, 15);
  saveSettings(s);
  pruneStored();
}
// Fjern lagrede kopier som verken står i «Nylig åpnet», er åpne nå eller skal gjenopprettes.
async function pruneStored() {
  const s = loadSettings();
  const keep = new Set([...(s.recent || []), ...(s.session?.paths || []), ...files.keys()]);
  const stale = (await idbAll()).filter(([k, v]) => v?.blob && !keep.has(k)).map(([k]) => k);
  for (const k of stale) storedIndex.delete(k);
  if (stale.length) await idbDo('readwrite', (st) => { for (const k of stale) st.delete(k); }).catch(() => {});
}

async function fileFromRecent(p) {
  const h = await idbGet(p);
  if (!h) return null;
  if (h.blob) { files.set(p, { file: h.blob }); return files.get(p); }
  let perm = await h.queryPermission({ mode: 'readwrite' });
  if (perm !== 'granted') perm = await h.requestPermission({ mode: 'readwrite' }).catch(() => 'denied');
  if (perm !== 'granted' && (await h.queryPermission({ mode: 'read' })) !== 'granted') {
    throw new Error('Nettleseren fikk ikke lov til å åpne filen. Åpne den på nytt med «Åpne …».');
  }
  files.set(p, { handle: h });
  return files.get(p);
}

async function entryFor(p) {
  return files.get(p) || (String(p).startsWith('recent\\') ? fileFromRecent(p) : null);
}

async function readBytes(p) {
  const f = await entryFor(p);
  if (!f) throw new Error(`Fant ikke filen ${nameOf(p)}. Åpne den på nytt.`);
  if (f.bytes) return f.bytes.slice();
  const file = f.file || (await f.handle.getFile());
  return new Uint8Array(await file.arrayBuffer());
}

// ---------- Fildialoger ----------
function pickWithInput({ multiple = true, accept = '.pdf,application/pdf' } = {}) {
  return new Promise((resolve) => {
    const input = el('input', { type: 'file', accept, multiple, style: 'display:none' });
    let done = false;
    input.addEventListener('change', () => { done = true; resolve([...input.files]); input.remove(); });
    // Avbryt: «cancel» finnes i nyere nettlesere; ellers får vi fokus tilbake uten endring.
    input.addEventListener('cancel', () => { if (!done) { done = true; resolve([]); } input.remove(); });
    document.body.append(input);
    input.click();
  });
}

function download(name, data, type = 'application/pdf') {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = el('a', { href: url, download: name, style: 'display:none' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function saveTo(defaultPath, types, remember = false) {
  const name = nameOf(defaultPath || 'dokument.pdf');
  if (FS && window.showSaveFilePicker) {
    try {
      const handle = await window.showSaveFilePicker({ suggestedName: name, types });
      return register({ handle }, handle.name);
    } catch (err) {
      if (err?.name === 'AbortError') return null;
      // Andre feil (f.eks. blokkert av policy): last ned i stedet.
    }
  }
  if (remember) {
    const key = `recent\\b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}\\${name}`;
    files.set(key, {});
    return key;
  }
  return `download\\${++seq}\\${name}`;
}

async function writeTo(p, data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const str = String(p);
  const ext = (str.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
  const type = {
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  }[ext] || 'application/pdf';
  if (str.startsWith('download\\')) { download(nameOf(str), bytes, type); return; }
  // Fil i en valgt mappe
  for (const [d, info] of dirs) {
    if (str.startsWith(d + '\\')) {
      const name = str.slice(d.length + 1);
      if (!info.handle) { download(name, bytes, type); return; }
      const fh = await info.handle.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      await w.write(bytes);
      await w.close();
      return;
    }
  }
  const f = await entryFor(p);
  if (f?.handle) {
    if ((await f.handle.queryPermission({ mode: 'readwrite' })) !== 'granted') {
      const perm = await f.handle.requestPermission({ mode: 'readwrite' });
      if (perm !== 'granted') throw new Error('Nettleseren fikk ikke lov til å lagre i filen.');
    }
    const w = await f.handle.createWritable();
    await w.write(bytes);
    await w.close();
    f.bytes = null; f.file = null;
    return;
  }
  // Uten filhåndtak: last ned en kopi, og husk den nye versjonen i nettleseren.
  download(nameOf(str), bytes, type);
  if (f) { f.bytes = bytes; f.file = null; }
  if (isStored(str) && bytes.length <= MAX_STORED) {
    const blob = new File([bytes], nameOf(str), { type });
    if (f) f.file = blob;
    else files.set(str, { file: blob });
    await storeCopy(str, blob);
    addRecent(str);
  }
}

// ---------- Bekreftelse (som Electron sin meldingsboks) ----------
function confirmDialog({ message, detail, buttons = ['OK', 'Avbryt'] }) {
  const m = modal({ title: 'PDF-leser' });
  m.body.append(el('p', {}, message), detail ? el('p', { class: 'muted' }, detail) : null);
  buttons.forEach((label, i) => m.footer.append(button(label, () => m.close(i), { primary: i === 0 })));
  return m.closed.then((v) => (v == null ? buttons.length - 1 : v));
}

// ---------- Utskrift: arkene tegnes i en skjult iframe, og nettleserens utskrift åpnes ----------
async function printJob({ data, name, options }) {
  const frame = el('iframe', { style: 'position:fixed;right:0;bottom:0;width:0;height:0;border:0', title: 'utskrift' });
  document.body.append(frame);
  try {
    const doc = frame.contentDocument;
    doc.open();
    doc.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${name.replace(/[<>&]/g, '')}</title><style>${SHEET_CSS}</style><style id="page-style"></style></head><body><div id="sheets"></div></body></html>`);
    doc.close();
    await renderSheets(doc, data, options);
    const copies = Math.max(1, options.copies || 1);
    if (copies > 1) {
      const sheets = [...doc.querySelectorAll('.sheet')];
      for (let c = 1; c < copies; c++) for (const s of sheets) doc.getElementById('sheets').append(s.cloneNode(true));
    }
    await new Promise((r) => setTimeout(r, 100));
    frame.contentWindow.focus();
    frame.contentWindow.print();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  } finally {
    setTimeout(() => frame.remove(), 1000);
  }
}

// ---------- MuPDF (sladding og Word-eksport) i en egen tråd ----------
let mupdfWorker = null;
let mupdfSeq = 0;
const mupdfWaiting = new Map();
function mupdfCall(op, ...args) {
  if (!mupdfWorker) {
    mupdfWorker = new Worker(new URL('./mupdf-worker.js', import.meta.url), { type: 'module' });
    mupdfWorker.onmessage = ({ data }) => {
      const w = mupdfWaiting.get(data.id);
      if (!w) return;
      mupdfWaiting.delete(data.id);
      data.error ? w.reject(new Error(data.error)) : w.resolve(data.result);
    };
    mupdfWorker.onerror = (e) => { for (const w of mupdfWaiting.values()) w.reject(new Error(e.message || 'Feil i MuPDF')); mupdfWaiting.clear(); mupdfWorker = null; };
  }
  const id = ++mupdfSeq;
  return new Promise((resolve, reject) => {
    mupdfWaiting.set(id, { resolve, reject });
    mupdfWorker.postMessage({ id, op, args });
  });
}

// ---------- OCR (tesseract.js i nettleseren) ----------
let ocrWorker = null;
let ocrLangs = null;
const ocrListeners = new Set();

// ---------- Hurtigtaster (i Electron kommer de fra menyen) ----------
const KEYS = {
  'ctrl+o': ['open'], 'ctrl+s': ['save'], 'ctrl+shift+s': ['save-as'], 'ctrl+p': ['print'], 'ctrl+shift+p': ['batch-print'],
  'ctrl+d': ['properties'], 'ctrl+f': ['find'], 'ctrl+g': ['goto'],
  'ctrl+=': ['zoom-in'], 'ctrl++': ['zoom-in'], 'ctrl+-': ['zoom-out'], 'ctrl+0': ['zoom', 1],
  'ctrl+2': ['zoom', 'page-width'], 'ctrl+1': ['zoom', 'page-fit'],
  'ctrl+r': ['rotate', 90], 'ctrl+shift+r': ['rotate', -90],
  'f4': ['toggle-sidebar'], 'f5': ['presentation'], 'f1': ['shortcuts'],
  'ctrl+shift+o': ['organize'], 'ctrl+shift+m': ['merge'], 'ctrl+shift+u': ['read-aloud'],
};
let commandHandler = null;
window.addEventListener('keydown', (e) => {
  if (!commandHandler) return;
  const k = `${e.ctrlKey || e.metaKey ? 'ctrl+' : ''}${e.shiftKey ? 'shift+' : ''}${e.key.toLowerCase()}`;
  const hit = KEYS[k];
  if (!hit) return;
  // Ikke stjel Ctrl+F/Ctrl+G osv. fra skrivefelt i dialoger, bortsett fra lagring/utskrift.
  const typing = e.target.closest?.('input, textarea, [contenteditable="true"]');
  if (typing && !['save', 'save-as', 'print', 'open'].includes(hit[0])) return;
  e.preventDefault();
  e.stopPropagation();
  commandHandler(hit[0], hit[1]);
}, true);

const launched = [];
// Frakoblet bruk: service worker lagrer appen (bare i bygget, ikke under utvikling).
if ('serviceWorker' in navigator && !import.meta.env.DEV) {
  navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('Service worker ble ikke registrert', err));
}

if ('launchQueue' in window) {
  window.launchQueue.setConsumer(async (params) => {
    for (const h of params.files || []) if (h.kind === 'file') launched.push(await openHandle(h));
  });
}

let beforeClose = null;
let dirtyCheck = () => false;
window.addEventListener('beforeunload', (e) => { if (dirtyCheck()) { e.preventDefault(); e.returnValue = ''; } });

window.api = {
  isWeb: true,
  canSaveInPlace: FS,

  async openDialog() {
    if (FS) {
      try {
        const handles = await window.showOpenFilePicker({ multiple: true, types: PDF_TYPES });
        const out = [];
        for (const h of handles) out.push(await openHandle(h));
        return out;
      } catch (err) {
        if (err?.name === 'AbortError') return [];
      }
    }
    return Promise.all((await pickWithInput()).map(openFileObj));
  },
  async openImagesDialog() {
    const picked = await pickWithInput({ accept: 'image/*' });
    return picked.map((f) => register({ file: f }, f.name));
  },
  saveDialog: (defaultPath) => saveTo(defaultPath, PDF_TYPES, true),
  docxSaveDialog: (defaultPath) => saveTo(defaultPath, DOCX_TYPES),
  saveImageDialog: (defaultPath, ext) => saveTo(defaultPath, [ext === 'jpg'
    ? { description: 'JPG-bilde', accept: { 'image/jpeg': ['.jpg', '.jpeg'] } }
    : { description: 'PNG-bilde', accept: { 'image/png': ['.png'] } }]),
  async folderDialog() {
    if (window.showDirectoryPicker) {
      try {
        const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
        // Lesbar «sti» i mappefeltet; usynlige tegn (word joiner) gjør den unik.
        const d = `${handle.name}${'⁠'.repeat(++seq)}`;
        dirs.set(d, { handle });
        return d;
      } catch (err) {
        if (err?.name === 'AbortError') return null;
      }
    }
    return window.api.defaultFolder();
  },
  defaultFolder() {
    if (!dirs.has('Nedlastinger')) dirs.set('Nedlastinger', {});
    return 'Nedlastinger';
  },
  confirm: confirmDialog,
  async readFile(p) { const b = await readBytes(p); addRecent(p); return b; },
  peekFile: readBytes,
  writeFile: writeTo,
  async stat(p) {
    const f = await entryFor(p).catch(() => null);
    const file = f?.file || (f?.handle && (await f.handle.getFile().catch(() => null)));
    if (!file) return null;
    return { size: file.size, mtime: file.lastModified, mtimeMs: file.lastModified };
  },
  watchFiles() {},
  onFileChanged() {},
  async exists(p) {
    if (files.has(p)) return true;
    if (!String(p).startsWith('recent\\')) return false;
    return !!(await idbGet(p));
  },
  reveal() {},
  openFolder() {},
  openPath() {},
  // Slupne filer: synkront svar kreves, så kopien lagres i bakgrunnen.
  pathForFile(file) {
    if (file.size > MAX_STORED) return register({ file }, file.name);
    const key = storedKeyFor(file);
    files.set(key, { file });
    storeCopy(key, file);
    return key;
  },
  // Tekst under filnavnet i «Nylig åpnet» (stien er intern).
  displayFolder: (p) => (isStored(p) ? 'Lagret i nettleseren' : String(p).startsWith('recent\\') ? 'På denne PC-en' : ''),
  async getSettings() {
    const s = loadSettings();
    // Faner gjenopprettes bare for filer med kopi i nettleseren. Filhåndtak (Chrome/Edge) krever
    // at brukeren gir lov per fil, og det går ikke uten et klikk.
    const paths = (s.session?.paths || []).filter(isStored);
    return { ...s, session: s.session ? { ...s.session, paths } : undefined, recent: s.recent || [] };
  },
  setSetting(k, v) { const s = loadSettings(); s[k] = v; saveSettings(s); },
  setRecent(list) {
    const s = loadSettings();
    s.recent = (Array.isArray(list) ? list : []).filter((p) => String(p).startsWith('recent\\')).slice(0, 15);
    saveSettings(s);
    pruneStored();
  },
  setTitle(t) { document.title = t; },
  setFullScreen(on) {
    if (on && !document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
    if (!on && document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  },
  async pendingFiles() {
    // Filer åpnet via «Åpne med» når nettversjonen er installert som app (launchQueue).
    await new Promise((r) => setTimeout(r, 150));
    return launched.splice(0);
  },
  closeOk() {},
  onBeforeClose(fn) { beforeClose = fn; },
  setDirtyCheck(fn) { dirtyCheck = fn; },
  onCommand(fn) { commandHandler = fn; },

  printers: async () => [],
  printJob,

  redactSearch: (bytes, term, opts) => mupdfCall('search', bytes, term, opts || {}),
  redactApply: (bytes, items, opts) => mupdfCall('apply', bytes, items, opts || {}),
  pdfTool: (op, bytes, opts) => mupdfCall(`tool:${op}`, bytes, opts || {}),
  async docxExport(bytes, target, opts) {
    const { data, stats } = await mupdfCall('docx', bytes, opts || {});
    await writeTo(target, data);
    return { stats };
  },

  async ocrInit(langs) {
    if (ocrWorker && ocrLangs === langs) return true;
    if (ocrWorker) { await ocrWorker.terminate(); ocrWorker = null; }
    const { createWorker } = await import('tesseract.js');
    ocrWorker = await createWorker(langs.split('+'), 1, {
      logger: (m) => { for (const fn of ocrListeners) fn(m); },
    });
    ocrLangs = langs;
    return true;
  },
  async ocrPage(png, dpi) {
    if (!ocrWorker) throw new Error('OCR er ikke startet');
    await ocrWorker.setParameters({ user_defined_dpi: String(dpi || 300) });
    const blob = new Blob([png], { type: 'image/png' });
    const { data } = await ocrWorker.recognize(blob, { pdfTitle: 'OCR', pdfTextOnly: true }, { pdf: true, text: true });
    return { pdf: Uint8Array.from(data.pdf), text: data.text, confidence: data.confidence };
  },
  async ocrEnd() {
    if (ocrWorker) { await ocrWorker.terminate(); ocrWorker = null; ocrLangs = null; }
    return true;
  },
  onOcrProgress(fn) { ocrListeners.add(fn); return () => ocrListeners.delete(fn); },
};
