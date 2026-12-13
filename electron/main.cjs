// Electron-hovedprosess: vinduer, meny, filtilgang, utskrift og OCR.
const { app, BrowserWindow, Menu, dialog, ipcMain, shell, nativeTheme } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');

const DEV_URL = process.env.PDFLESER_DEV_URL;
const isMac = process.platform === 'darwin';

let mainWindow = null;
let pendingFiles = [];
let allowClose = false;

// ---------- Innstillinger og nylige filer (enkel JSON i userData) ----------
const storePath = () => path.join(app.getPath('userData'), 'innstillinger.json');
let store = { recent: [], settings: {} };
function loadStore() {
  try { store = { recent: [], settings: {}, ...JSON.parse(fsSync.readFileSync(storePath(), 'utf8')) }; } catch { /* første oppstart */ }
  const seen = new Set();
  store.recent = store.recent.map((f) => path.resolve(f)).filter((f) => !seen.has(f.toLowerCase()) && seen.add(f.toLowerCase()));
}
function saveStore() {
  try { fsSync.writeFileSync(storePath(), JSON.stringify(store, null, 2)); } catch (e) { console.error('Kunne ikke lagre innstillinger', e); }
}
function addRecent(file) {
  file = path.resolve(file);
  const same = (f) => path.resolve(f).toLowerCase() === file.toLowerCase();
  store.recent = [file, ...store.recent.filter((f) => !same(f))].slice(0, 15);
  saveStore();
  buildMenu();
}

function pdfArgs(argv) {
  return argv.filter((a) => /\.pdf$/i.test(a) && fsSync.existsSync(a)).map((a) => path.resolve(a));
}

// ---------- Vindu ----------
function rendererUrl(page) {
  if (DEV_URL) return { url: DEV_URL + page };
  return { file: path.join(__dirname, '..', 'dist', page) };
}
function loadPage(win, page) {
  const t = rendererUrl(page);
  return t.url ? win.loadURL(t.url) : win.loadFile(t.file);
}

function createWindow() {
  const b = store.settings.windowBounds || { width: 1300, height: 900 };
  mainWindow = new BrowserWindow({
    ...b,
    minWidth: 720,
    minHeight: 480,
    title: 'PDF-leser',
    icon: path.join(__dirname, '..', 'dist', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1e1f22' : '#f3f3f4',
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      spellcheck: false,
    },
  });
  if (store.settings.maximized) mainWindow.maximize();
  loadPage(mainWindow, 'index.html');

  // Lenker i PDF-er åpnes i standardnettleseren, aldri i appen.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:|^mailto:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (DEV_URL && url.startsWith(DEV_URL)) return;
    e.preventDefault();
    if (/^https?:|^mailto:/i.test(url)) shell.openExternal(url);
  });

  const rememberBounds = () => {
    if (!mainWindow) return;
    store.settings.maximized = mainWindow.isMaximized();
    if (!mainWindow.isMaximized() && !mainWindow.isFullScreen()) store.settings.windowBounds = mainWindow.getBounds();
  };
  mainWindow.on('close', (e) => {
    rememberBounds();
    saveStore();
    if (allowClose) return;
    e.preventDefault();
    mainWindow.webContents.send('app:before-close');
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

function send(cmd, arg) {
  if (mainWindow) mainWindow.webContents.send('cmd', cmd, arg);
}

// ---------- Meny ----------
function buildMenu() {
  const recent = store.recent.length
    ? [...store.recent.map((f) => ({ label: f, click: () => send('open-paths', [f]) })),
       { type: 'separator' },
       { label: 'Tøm listen', click: () => { store.recent = []; saveStore(); buildMenu(); } }]
    : [{ label: '(ingen)', enabled: false }];

  const template = [
    {
      label: '&Fil',
      submenu: [
        { label: 'Åpne …', accelerator: 'CmdOrCtrl+O', click: () => send('open') },
        { label: 'Nylige filer', submenu: recent },
        { type: 'separator' },
        { label: 'Lagre', accelerator: 'CmdOrCtrl+S', click: () => send('save') },
        { label: 'Lagre som …', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('save-as') },
        { label: 'Eksporter til Word (.docx) …', click: () => send('export-docx') },
        { type: 'separator' },
        { label: 'Skriv ut …', accelerator: 'CmdOrCtrl+P', click: () => send('print') },
        { label: 'Masseutskrift …', accelerator: 'CmdOrCtrl+Shift+P', click: () => send('batch-print') },
        { type: 'separator' },
        { label: 'Dokumentegenskaper', accelerator: 'CmdOrCtrl+D', click: () => send('properties') },
        { label: 'Vis i Utforsker', click: () => send('reveal') },
        { type: 'separator' },
        { label: 'Lukk fane', accelerator: 'CmdOrCtrl+W', click: () => send('close-tab') },
        { role: 'quit', label: 'Avslutt' },
      ],
    },
    {
      label: '&Rediger',
      submenu: [
        { label: 'Angre', accelerator: 'CmdOrCtrl+Z', registerAccelerator: false, click: () => send('undo') },
        { label: 'Gjør om', accelerator: 'CmdOrCtrl+Y', registerAccelerator: false, click: () => send('redo') },
        { type: 'separator' },
        { role: 'copy', label: 'Kopier' },
        { role: 'selectAll', label: 'Merk alt', registerAccelerator: false },
        { type: 'separator' },
        { label: 'Søk …', accelerator: 'CmdOrCtrl+F', click: () => send('find') },
        { label: 'Gå til side …', accelerator: 'CmdOrCtrl+G', click: () => send('goto') },
      ],
    },
    {
      label: '&Vis',
      submenu: [
        { label: 'Zoom inn', accelerator: 'CmdOrCtrl+=', click: () => send('zoom-in') },
        { label: 'Zoom ut', accelerator: 'CmdOrCtrl+-', click: () => send('zoom-out') },
        { label: 'Faktisk størrelse', accelerator: 'CmdOrCtrl+0', click: () => send('zoom', 1) },
        { label: 'Tilpass bredde', accelerator: 'CmdOrCtrl+2', click: () => send('zoom', 'page-width') },
        { label: 'Hel side', accelerator: 'CmdOrCtrl+1', click: () => send('zoom', 'page-fit') },
        { type: 'separator' },
        { label: 'Roter med klokka', accelerator: 'CmdOrCtrl+R', click: () => send('rotate', 90) },
        { label: 'Roter mot klokka', accelerator: 'CmdOrCtrl+Shift+R', click: () => send('rotate', -90) },
        { type: 'separator' },
        { label: 'Sidepanel', accelerator: 'F4', click: () => send('toggle-sidebar') },
        { label: 'Presentasjon', accelerator: 'F5', click: () => send('presentation') },
        { label: 'Les høyt', accelerator: 'CmdOrCtrl+Shift+U', click: () => send('read-aloud') },
        { label: 'Leselinjal', click: () => send('ruler') },
        { label: 'Fullskjerm', accelerator: 'F11', click: () => mainWindow && mainWindow.setFullScreen(!mainWindow.isFullScreen()) },
        { type: 'separator' },
        { role: 'toggleDevTools', label: 'Utviklerverktøy' },
      ],
    },
    {
      label: '&Verktøy',
      submenu: [
        { label: 'Organiser sider …', accelerator: 'CmdOrCtrl+Shift+O', click: () => send('organize') },
        { label: 'Slå sammen PDF-er …', accelerator: 'CmdOrCtrl+Shift+M', click: () => send('merge') },
        { label: 'Del opp PDF …', click: () => send('split') },
        { label: 'Trekk ut sider …', click: () => send('extract') },
        { label: 'Beskjær sider …', click: () => send('crop') },
        { label: 'Lag PDF av bilder …', click: () => send('images-to-pdf') },
        { label: 'Sidetall, topptekst og vannmerke …', click: () => send('stamp') },
        { type: 'separator' },
        { label: 'Gjenkjenn tekst (OCR) …', click: () => send('ocr') },
        { label: 'Eksporter til Word (.docx) …', click: () => send('export-docx') },
        { label: 'Lagre sider som bilder …', click: () => send('export-images') },
        { label: 'Gjør filen mindre …', click: () => send('compress') },
        { type: 'separator' },
        { label: 'Sladd (fjern innhold permanent)', click: () => send('redact') },
        { label: 'Passord og beskyttelse …', click: () => send('security') },
        { label: 'Flat ut merknader og skjema', click: () => send('flatten') },
      ],
    },
    {
      label: '&Hjelp',
      submenu: [
        { label: 'Hurtigtaster', accelerator: 'F1', click: () => send('shortcuts') },
        { label: `Om PDF-leser ${app.getVersion()}`, click: () => send('about') },
      ],
    },
  ];
  if (isMac) template.unshift({ role: 'appMenu' });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- IPC: filer ----------
ipcMain.handle('dialog:open', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: 'Åpne PDF',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'PDF', extensions: ['pdf'] }, { name: 'Alle filer', extensions: ['*'] }],
  });
  return r.canceled ? [] : r.filePaths;
});

ipcMain.handle('dialog:open-images', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: 'Velg bilder',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Bilder', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif'] }],
  });
  return r.canceled ? [] : r.filePaths;
});

ipcMain.handle('dialog:save', async (_e, defaultPath) => {
  const r = await dialog.showSaveDialog(mainWindow, {
    title: 'Lagre PDF',
    defaultPath,
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  return r.canceled ? null : r.filePath;
});

ipcMain.handle('dialog:save-image', async (_e, defaultPath, ext) => {
  const r = await dialog.showSaveDialog(mainWindow, {
    title: 'Lagre bilde',
    defaultPath,
    filters: [ext === 'jpg' ? { name: 'JPG-bilde', extensions: ['jpg', 'jpeg'] } : { name: 'PNG-bilde', extensions: ['png'] }],
  });
  return r.canceled ? null : r.filePath;
});

ipcMain.handle('dialog:folder', async (_e, title) => {
  const r = await dialog.showOpenDialog(mainWindow, { title: title || 'Velg mappe', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('dialog:confirm', async (_e, { message, detail, buttons }) => {
  const r = await dialog.showMessageBox(mainWindow, {
    type: 'question', message, detail, buttons, defaultId: 0, cancelId: buttons.length - 1, noLink: true,
  });
  return r.response;
});

ipcMain.handle('fs:read', async (_e, file) => {
  const buf = await fs.readFile(file);
  addRecent(file);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
});

// Les uten å legge filen øverst i «Nylig åpnet» (forsidebilder på startskjermen).
ipcMain.handle('fs:peek', async (_e, file) => {
  const buf = await fs.readFile(file);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
});

ipcMain.handle('fs:write', async (_e, file, data) => {
  // Skriv til midlertidig fil først, så en feil midt i ikke ødelegger originalen.
  const tmp = file + '.lagrer-' + process.pid;
  await fs.writeFile(tmp, Buffer.from(data));
  await fs.rename(tmp, file);
  try { ownWrites.set(path.resolve(file).toLowerCase(), (await fs.stat(file)).mtimeMs); } catch { /* ignorer */ }
  addRecent(file);
  return true;
});

// ---------- Overvåk åpne filer for endringer fra andre programmer ----------
const watched = new Map(); // nøkkel (små bokstaver) → { file, timer }
const ownWrites = new Map(); // nøkkel → mtime etter vår egen lagring
function onWatchedChange(key, curr, prev) {
  const w = watched.get(key);
  if (!w || curr.mtimeMs === prev.mtimeMs) return;
  if (curr.mtimeMs && ownWrites.get(key) === curr.mtimeMs) return;
  clearTimeout(w.timer);
  // Vent litt: andre programmer skriver ofte filen i flere omganger.
  w.timer = setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('file-changed', w.file, !fsSync.existsSync(w.file));
  }, 700);
}
ipcMain.on('fs:watch', (_e, files) => {
  const want = new Map((Array.isArray(files) ? files : []).map((f) => [path.resolve(f).toLowerCase(), f]));
  for (const [key, w] of watched) {
    if (!want.has(key)) { fsSync.unwatchFile(w.file, w.listener); clearTimeout(w.timer); watched.delete(key); }
  }
  for (const [key, file] of want) {
    if (watched.has(key)) continue;
    const listener = (curr, prev) => onWatchedChange(key, curr, prev);
    watched.set(key, { file, listener, timer: null });
    fsSync.watchFile(file, { interval: 1200, persistent: false }, listener);
  }
});

ipcMain.handle('fs:stat', async (_e, file) => {
  const s = await fs.stat(file);
  return { size: s.size, mtime: s.mtimeMs, ctime: s.birthtimeMs };
});

ipcMain.handle('fs:exists', (_e, file) => fsSync.existsSync(file));
ipcMain.on('shell:reveal', (_e, file) => shell.showItemInFolder(file));
ipcMain.on('shell:open-folder', (_e, dir) => shell.openPath(dir));

ipcMain.handle('store:get', () => ({ ...store.settings, recent: store.recent }));
ipcMain.on('store:set', (_e, key, value) => { store.settings[key] = value; saveStore(); });
ipcMain.on('store:recent', (_e, list) => { store.recent = Array.isArray(list) ? list.slice(0, 15) : []; saveStore(); buildMenu(); });
ipcMain.on('window:title', (_e, title) => mainWindow && mainWindow.setTitle(title));
ipcMain.on('window:fullscreen', (_e, on) => mainWindow && mainWindow.setFullScreen(on));
ipcMain.on('app:close-ok', () => { allowClose = true; mainWindow && mainWindow.close(); });
ipcMain.handle('app:pending-files', () => { const f = pendingFiles; pendingFiles = []; return f; });

// ---------- IPC: utskrift ----------
ipcMain.handle('print:printers', async () => {
  if (!mainWindow) return [];
  const list = await mainWindow.webContents.getPrintersAsync();
  return list.map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: !!p.isDefault }));
});

let printJobId = 0;
// Én jobb = ett dokument. Rendres i et skjult vindu og sendes rett til skriveren.
ipcMain.handle('print:job', async (_e, { data, name, options }) => {
  const id = ++printJobId;
  const win = new BrowserWindow({
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true },
  });
  try {
    await loadPage(win, 'print.html');
    const ready = new Promise((resolve, reject) => {
      const onReady = (ev, jobId, err) => {
        if (jobId !== id || ev.sender !== win.webContents) return;
        ipcMain.removeListener('print:rendered', onReady);
        err ? reject(new Error(err)) : resolve();
      };
      ipcMain.on('print:rendered', onReady);
    });
    win.webContents.send('print:load', { id, data, name, options });
    await ready;
    await new Promise((resolve, reject) => {
      win.webContents.print({
        silent: !options.showDialog,
        deviceName: options.showDialog ? undefined : options.deviceName,
        printBackground: true,
        color: options.color !== false,
        copies: options.copies || 1,
        collate: true,
        duplexMode: options.duplex || 'simplex',
        pageSize: options.pageSize || 'A4',
        landscape: !!options.landscape,
        margins: { marginType: 'none' },
      }, (ok, reason) => (ok || reason === 'Print job canceled' || reason === 'cancelled') ? resolve() : reject(new Error(reason || 'Utskrift feilet')));
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  } finally {
    win.destroy();
  }
});

// ---------- IPC: OCR (tesseract.js i Node) ----------
let ocrWorker = null;
let ocrLangs = null;
ipcMain.handle('ocr:init', async (e, langs) => {
  const { createWorker } = require('tesseract.js');
  if (ocrWorker && ocrLangs === langs) return true;
  if (ocrWorker) { await ocrWorker.terminate(); ocrWorker = null; }
  const cachePath = path.join(app.getPath('userData'), 'ocr-sprak');
  await fs.mkdir(cachePath, { recursive: true });
  ocrWorker = await createWorker(langs.split('+'), 1, {
    cachePath,
    logger: (m) => { if (!e.sender.isDestroyed()) e.sender.send('ocr:progress', m); },
  });
  ocrLangs = langs;
  return true;
});

ipcMain.handle('ocr:page', async (_e, png, dpi) => {
  if (!ocrWorker) throw new Error('OCR er ikke startet');
  await ocrWorker.setParameters({ user_defined_dpi: String(dpi || 300) });
  const { data } = await ocrWorker.recognize(Buffer.from(png), { pdfTitle: 'OCR', pdfTextOnly: true }, { pdf: true, text: true });
  return { pdf: Uint8Array.from(data.pdf), text: data.text, confidence: data.confidence };
});

ipcMain.handle('ocr:end', async () => {
  if (ocrWorker) { await ocrWorker.terminate(); ocrWorker = null; ocrLangs = null; }
  return true;
});

// ---------- IPC: sladding (MuPDF, lastes ved behov) ----------
let redactMod = null;
const redact = async () => (redactMod ||= await import('./redact.mjs'));
ipcMain.handle('redact:search', async (_e, bytes, term, opts) => (await redact()).search(bytes, term, opts || {}));
let docxMod = null;
ipcMain.handle('docx:save-dialog', async (_e, defaultPath) => {
  const r = await dialog.showSaveDialog(mainWindow, {
    title: 'Eksporter til Word',
    defaultPath,
    filters: [{ name: 'Word-dokument', extensions: ['docx'] }],
  });
  return r.canceled ? null : r.filePath;
});
ipcMain.handle('docx:export', async (_e, bytes, target, opts) => {
  docxMod ||= await import('./docx-export.mjs');
  const { data, stats } = await docxMod.exportDocx(bytes, opts || {});
  await fs.writeFile(target, data);
  return { stats };
});
// Andre MuPDF-verktøy (gjør mindre, bak inn merknader, passord)
let toolsMod = null;
const PDF_TOOLS = new Set(['info', 'flatten', 'unlock', 'protect', 'compress']);
ipcMain.handle('pdf:tool', async (_e, op, bytes, opts) => {
  if (!PDF_TOOLS.has(op)) throw new Error(`Ukjent operasjon: ${op}`);
  toolsMod ||= await import('./pdf-tools.mjs');
  return toolsMod[op](bytes, opts || {});
});
ipcMain.handle('redact:apply', async (_e, bytes, items, opts) => (await redact()).apply(bytes, items, opts || {}));

// ---------- Automatisk oppdatering (bare installasjonen fra GitHub) ----------
// Microsoft Store-versjonen oppdateres av Store. Ny versjon lastes ned i bakgrunnen og
// installeres når appen lukkes, eller med en gang hvis brukeren velger det.
function setupAutoUpdate() {
  if (!app.isPackaged || process.windowsStore || process.env.PDFLESER_NO_UPDATE) return;
  let autoUpdater;
  try { ({ autoUpdater } = require('electron-updater')); } catch { return; }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-downloaded', (info) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update:ready', info.version);
  });
  autoUpdater.on('error', (err) => console.warn('Oppdatering feilet', err?.message || err));
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  setTimeout(check, 15000);
  setInterval(check, 6 * 60 * 60 * 1000);
  ipcMain.on('update:install', () => {
    allowClose = true;
    autoUpdater.quitAndInstall(true, true);
  });
}

// ---------- Oppstart ----------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const files = pdfArgs(argv.slice(1));
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      if (files.length) send('open-paths', files);
    }
  });
  app.on('open-file', (e, file) => { // macOS
    e.preventDefault();
    if (mainWindow) send('open-paths', [file]); else pendingFiles.push(file);
  });

  app.whenReady().then(() => {
    loadStore();
    pendingFiles.push(...pdfArgs(process.argv.slice(1)));
    buildMenu();
    createWindow();
    setupAutoUpdate();
    app.on('activate', () => { if (!mainWindow) createWindow(); });
  });
  app.on('window-all-closed', async () => {
    if (ocrWorker) await ocrWorker.terminate().catch(() => {});
    if (!isMac) app.quit();
  });
}
