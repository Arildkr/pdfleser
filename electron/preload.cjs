// Trygg bro mellom brukergrensesnittet og hovedprosessen.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  openDialog: () => ipcRenderer.invoke('dialog:open'),
  openImagesDialog: () => ipcRenderer.invoke('dialog:open-images'),
  saveDialog: (defaultPath) => ipcRenderer.invoke('dialog:save', defaultPath),
  saveImageDialog: (defaultPath, ext) => ipcRenderer.invoke('dialog:save-image', defaultPath, ext),
  folderDialog: (title) => ipcRenderer.invoke('dialog:folder', title),
  confirm: (opts) => ipcRenderer.invoke('dialog:confirm', opts),
  readFile: (p) => ipcRenderer.invoke('fs:read', p),
  peekFile: (p) => ipcRenderer.invoke('fs:peek', p),
  writeFile: (p, data) => ipcRenderer.invoke('fs:write', p, data),
  stat: (p) => ipcRenderer.invoke('fs:stat', p),
  watchFiles: (paths) => ipcRenderer.send('fs:watch', paths),
  onFileChanged: (fn) => ipcRenderer.on('file-changed', (_e, p, gone) => fn(p, gone)),
  exists: (p) => ipcRenderer.invoke('fs:exists', p),
  reveal: (p) => ipcRenderer.send('shell:reveal', p),
  openFolder: (p) => ipcRenderer.send('shell:open-folder', p),
  pathForFile: (file) => webUtils.getPathForFile(file),
  getSettings: () => ipcRenderer.invoke('store:get'),
  setSetting: (k, v) => ipcRenderer.send('store:set', k, v),
  setRecent: (list) => ipcRenderer.send('store:recent', list),
  setTitle: (t) => ipcRenderer.send('window:title', t),
  setFullScreen: (on) => ipcRenderer.send('window:fullscreen', on),
  pendingFiles: () => ipcRenderer.invoke('app:pending-files'),
  closeOk: () => ipcRenderer.send('app:close-ok'),
  onBeforeClose: (fn) => ipcRenderer.on('app:before-close', () => fn()),
  onCommand: (fn) => ipcRenderer.on('cmd', (_e, cmd, arg) => fn(cmd, arg)),
  onUpdateReady: (fn) => ipcRenderer.on('update:ready', (_e, version) => fn(version)),
  installUpdate: () => ipcRenderer.send('update:install'),

  printers: () => ipcRenderer.invoke('print:printers'),
  printJob: (job) => ipcRenderer.invoke('print:job', job),
  // Brukes bare av utskriftsvinduet:
  onPrintLoad: (fn) => ipcRenderer.on('print:load', (_e, job) => fn(job)),
  printRendered: (id, err) => ipcRenderer.send('print:rendered', id, err || null),

  docxSaveDialog: (defaultPath) => ipcRenderer.invoke('docx:save-dialog', defaultPath),
  docxExport: (bytes, target, opts) => ipcRenderer.invoke('docx:export', bytes, target, opts),
  openPath: (p) => ipcRenderer.send('shell:open-folder', p),

  redactSearch: (bytes, term, opts) => ipcRenderer.invoke('redact:search', bytes, term, opts),
  redactApply: (bytes, items, opts) => ipcRenderer.invoke('redact:apply', bytes, items, opts),
  pdfTool: (op, bytes, opts) => ipcRenderer.invoke('pdf:tool', op, bytes, opts),

  ocrInit: (langs) => ipcRenderer.invoke('ocr:init', langs),
  ocrPage: (png, dpi) => ipcRenderer.invoke('ocr:page', png, dpi),
  ocrEnd: () => ipcRenderer.invoke('ocr:end'),
  onOcrProgress: (fn) => {
    const h = (_e, m) => fn(m);
    ipcRenderer.on('ocr:progress', h);
    return () => ipcRenderer.removeListener('ocr:progress', h);
  },
});
