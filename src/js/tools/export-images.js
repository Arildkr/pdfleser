// Lagre sider som bilder (PNG eller JPG), f.eks. til lysbilder eller en nettside.
import { el, modal, button, field, select, toast, parseRanges, joinPath, safeFileName, stripPdf, dirname, progressDialog } from '../ui.js';
import { renderPageToCanvas, pdfjsLib } from '../pdfjs.js';

export async function openExportImages(app, tab) {
  const s = app.settings.exportImages || {};
  const m = modal({ title: `Lagre sider som bilder – ${tab.name}` });
  const pagesSel = select([['current', `Denne siden (${tab.currentPage})`], ['all', `Alle sider (${tab.pageCount})`], ['range', 'Velg sider …']], 'current');
  const range = el('input', { type: 'text', placeholder: 'f.eks. 1-3, 7', class: 'range-input', hidden: true });
  pagesSel.addEventListener('change', () => { range.hidden = pagesSel.value !== 'range'; });
  const format = select([['png', 'PNG (skarp tekst)'], ['jpg', 'JPG (mindre filer, til bilder)']], s.format || 'png');
  const dpi = select([['96', 'Skjerm (96 ppi)'], ['150', 'Middels (150 ppi)'], ['300', 'Høy (300 ppi)']], s.dpi || '150');
  const web = window.api.isWeb && !window.showDirectoryPicker;
  m.body.append(el('div', { class: 'form-grid' },
    field('Sider', el('div', { class: 'inline' }, pagesSel, range)),
    field('Format', format),
    field('Oppløsning', dpi),
    web ? el('p', { class: 'muted span2' }, 'Bildene lastes ned til nedlastingsmappen.') : null));
  const go = button('Lagre …', run, { primary: true });
  m.footer.append(button('Avbryt', () => m.close()), go);

  async function run() {
    let pages;
    try {
      pages = pagesSel.value === 'current' ? [tab.currentPage]
        : pagesSel.value === 'all' ? Array.from({ length: tab.pageCount }, (_, i) => i + 1)
          : parseRanges(range.value, tab.pageCount);
    } catch (err) { return toast(err.message, { type: 'error' }); }
    app.set('exportImages', { format: format.value, dpi: dpi.value });
    const ext = format.value;
    const base = safeFileName(stripPdf(tab.name));
    let targets;
    if (pages.length === 1) {
      const name = `${base} - side ${pages[0]}.${ext}`;
      const t = await window.api.saveImageDialog(tab.path && !window.api.isWeb ? joinPath(dirname(tab.path), name) : name, ext);
      if (!t) return;
      targets = [t];
    } else {
      const dir = web ? window.api.defaultFolder() : await window.api.folderDialog('Velg mappe for bildene');
      if (!dir) return;
      targets = pages.map((n) => joinPath(dir, `${base} - side ${n}.${ext}`));
    }
    m.close();
    const prog = progressDialog('Lagrer bilder');
    try {
      for (let k = 0; k < pages.length; k++) {
        if (prog.cancelled) break;
        prog.set(`Side ${pages[k]} …`, k / pages.length);
        const page = await tab.doc.getPage(pages[k]);
        const canvas = await renderPageToCanvas(page, { scale: +dpi.value / 72, annotationMode: pdfjsLib.AnnotationMode.ENABLE_STORAGE, intent: 'print' });
        const blob = await new Promise((r) => canvas.toBlob(r, ext === 'png' ? 'image/png' : 'image/jpeg', 0.9));
        canvas.width = canvas.height = 0;
        await window.api.writeFile(targets[k], new Uint8Array(await blob.arrayBuffer()));
      }
      prog.done();
      toast(pages.length === 1 ? 'Bildet er lagret' : `${pages.length} bilder er lagret`, { type: 'success' });
    } catch (err) {
      prog.done();
      toast(`Kunne ikke lagre bildene: ${err.message}`, { type: 'error', timeout: 8000 });
    }
  }
}
