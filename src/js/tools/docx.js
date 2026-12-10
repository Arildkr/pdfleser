// Eksporter til Word (.docx). Selve konverteringen skjer i hovedprosessen (MuPDF + docx).
import { el, modal, button, toast, progressDialog, stripPdf } from '../ui.js';
import { openOcr } from './ocr.js';

async function pagesWithoutText(tab) {
  const n = tab.pageCount;
  if (n > 400) return [];
  const empty = [];
  for (let i = 1; i <= n; i++) {
    const page = await tab.doc.getPage(i);
    const tc = await page.getTextContent();
    if (!tc.items.some((it) => it.str && it.str.trim())) empty.push(i);
  }
  return empty;
}

export async function openDocxExport(app, tab) {
  const s = app.settings.docx || {};
  const m = modal({ title: `Eksporter til Word – ${tab.name}` });
  const breaks = el('input', { type: 'checkbox', checked: s.pageBreaks !== false });
  const images = el('input', { type: 'checkbox', checked: s.images !== false });
  const warn = el('div', { class: 'notice', hidden: true });
  const go = button('Eksporter …', run, { primary: true });

  m.body.append(
    el('p', { class: 'muted' },
      'Lager et Word-dokument du kan redigere. Teksten flyter som vanlige avsnitt, ikke i tekstbokser. ' +
      'Overskrifter, fet og kursiv skrift, farger, punktlister og bilder tas med, og bokser og tabeller blir Word-tabeller ' +
      'med samme farge og ramme. Oppsettet blir likevel ikke helt likt PDF-en.'),
    el('label', { class: 'check' }, breaks, 'Sideskift der PDF-en har nye sider'),
    el('label', { class: 'check' }, images, 'Ta med bilder'),
    warn);
  m.footer.append(button('Avbryt', () => m.close()), go);

  // Skannede sider uten tekst: tilby OCR først.
  pagesWithoutText(tab).then((empty) => {
    if (!empty.length || !m.root.isConnected) return;
    const all = empty.length === tab.pageCount;
    warn.hidden = false;
    warn.append(
      el('strong', {}, all ? 'Dokumentet har ingen tekst. ' : `${empty.length} av ${tab.pageCount} sider har ingen tekst. `),
      all ? 'Det er sannsynligvis skannet. Kjør tekstgjenkjenning (OCR) først, ellers blir Word-dokumentet bare bilder.'
        : 'De er sannsynligvis skannet. Kjør tekstgjenkjenning (OCR) først for å få med teksten fra dem.',
      el('div', { class: 'notice-actions' }, button('Kjør OCR først', () => { m.close(); openOcr(app, tab); })));
    if (all) { go.classList.remove('btn-primary'); }
  }).catch(() => {});

  async function run() {
    app.set('docx', { pageBreaks: breaks.checked, images: images.checked });
    const defaultName = `${stripPdf(tab.name)}.docx`;
    const target = await window.api.docxSaveDialog(tab.path ? tab.path.replace(/\.pdf$/i, '') + '.docx' : defaultName);
    if (!target) return;
    m.close();
    const prog = progressDialog('Eksporterer til Word');
    prog.set('Leser dokumentet …', 0.2);
    try {
      const bytes = await tab.getBytes();
      prog.set('Bygger Word-dokumentet …', 0.6);
      const res = await window.api.docxExport(bytes, target, {
        pageBreaks: breaks.checked, images: images.checked, title: stripPdf(tab.name), password: tab.password || undefined,
      });
      prog.done();
      const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
      const parts = [n(res.stats.paragraphs, 'avsnitt', 'avsnitt'), n(res.stats.headings, 'overskrift', 'overskrifter')];
      if (res.stats.boxes) parts.push(n(res.stats.boxes, 'boks', 'bokser'));
      if (res.stats.images) parts.push(n(res.stats.images, 'bilde', 'bilder'));
      toast(`Lagret som Word-dokument (${parts.join(', ')}).`, {
        type: 'success', timeout: 9000, action: window.api.isWeb ? undefined : { label: 'Åpne', run: () => window.api.openPath(target) },
      });
    } catch (err) {
      prog.done();
      console.error(err);
      toast(`Eksport til Word feilet: ${err.message}`, { type: 'error', timeout: 9000 });
    }
  }
}
