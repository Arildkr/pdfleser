// OCR: gjør skannede sider søkbare. Originalsiden beholdes uendret; et usynlig
// tekstlag fra Tesseract legges oppå, slik at tekst kan merkes, kopieres og søkes i.
import { PDFDocument, degrees } from 'pdf-lib';
import { loadPdf, renderPageToCanvas, destroyPdf } from '../pdfjs.js';
import { loadLib } from './pages.js';
import { el, modal, button, field, select, toast, progressDialog, parseRanges } from '../ui.js';

const LANGS = [
  ['nor+eng', 'Norsk + engelsk'],
  ['nor', 'Norsk'],
  ['eng', 'Engelsk'],
  ['dan+nor', 'Dansk + norsk'],
  ['swe+nor', 'Svensk + norsk'],
  ['deu+eng', 'Tysk + engelsk'],
  ['fra+eng', 'Fransk + engelsk'],
  ['spa+eng', 'Spansk + engelsk'],
  ['nor+eng+deu+fra+spa', 'Flere språk (tregere)'],
];

export async function openOcr(app, tab) {
  const s = app.settings.ocr || {};
  const m = modal({ title: `Gjenkjenn tekst (OCR) – ${tab.name}` });
  const lang = select(LANGS, s.lang || 'nor+eng');
  const dpi = select([['200', 'Rask (200 dpi)'], ['300', 'Standard (300 dpi)'], ['400', 'Liten skrift (400 dpi)']], s.dpi || '300');
  const scope = select([['all', `Alle sider (${tab.pageCount})`], ['current', `Bare denne siden (${tab.currentPage})`], ['range', 'Velg sider …']], 'all');
  const range = el('input', { type: 'text', placeholder: 'f.eks. 1-5, 8', class: 'range-input wide', hidden: true });
  scope.addEventListener('change', () => { range.hidden = scope.value !== 'range'; if (!range.hidden) range.focus(); });
  const skip = el('input', { type: 'checkbox', checked: s.skip !== false });

  m.body.append(
    el('p', { class: 'muted' }, 'Gjør skannede sider søkbare og lar deg merke og kopiere teksten. Sidene ser helt like ut som før.'),
    field('Språk i dokumentet', lang, 'Språkdata lastes ned første gang (ca. 10–20 MB per språk) og lagres for senere.'),
    field('Kvalitet', dpi),
    field('Sider', el('div', {}, scope, range)),
    el('label', { class: 'check' }, skip, 'Hopp over sider som allerede har tekst'));
  m.footer.append(button('Avbryt', () => m.close()), button('Start OCR', run, { primary: true }));

  async function run() {
    let pages;
    try {
      if (scope.value === 'all') pages = Array.from({ length: tab.pageCount }, (_, i) => i + 1);
      else if (scope.value === 'current') pages = [tab.currentPage];
      else pages = parseRanges(range.value, tab.pageCount);
    } catch (err) { toast(err.message, { type: 'error' }); return; }
    app.set('ocr', { lang: lang.value, dpi: dpi.value, skip: skip.checked });
    m.close();
    await runOcr(app, tab, { pages, lang: lang.value, dpi: +dpi.value, skipText: skip.checked });
  }
}

async function runOcr(app, tab, { pages, lang, dpi, skipText }) {
  const prog = progressDialog('Gjenkjenner tekst');
  const off = window.api.onOcrProgress((msg) => {
    if (/loading|load|initializ/i.test(msg.status) && msg.status !== 'recognizing text') {
      prog.set(statusText(msg), msg.progress);
    }
  });
  let pdf;
  try {
    const bytes = await tab.getBytes();
    const out = await loadLib(bytes, tab.name, tab.password);
    pdf = await loadPdf(bytes).promise;

    prog.set('Starter OCR-motoren …', 0);
    await window.api.ocrInit(lang);

    let done = 0, skipped = 0, failed = 0;
    for (let i = 0; i < pages.length; i++) {
      if (prog.cancelled) break;
      const n = pages[i];
      prog.set(`Side ${n} (${i + 1} av ${pages.length}) …`, i / pages.length);
      const page = await pdf.getPage(n);

      if (skipText) {
        const tc = await page.getTextContent();
        const chars = tc.items.reduce((a, it) => a + (it.str ? it.str.trim().length : 0), 0);
        if (chars > 25) { skipped++; continue; }
      }

      // Først slik siden vises (med /Rotate). Er resultatet dårlig, er skannet
      // trolig lagt inn på skrå/sidelengs: prøv de andre retningene og velg den beste.
      let best = null;
      try {
        for (const extra of [0, 90, 270, 180]) {
          if (prog.cancelled) break;
          if (extra) prog.set(`Side ${n}: prøver å snu siden ${extra}° …`, i / pages.length);
          const rotation = (page.rotate + extra) % 360;
          const canvas = await renderPageToCanvas(page, { scale: dpi / 72, rotation });
          const png = new Uint8Array(await (await new Promise((r) => canvas.toBlob(r, 'image/png'))).arrayBuffer());
          canvas.width = canvas.height = 0;
          const r = await window.api.ocrPage(png, dpi);
          if (!best || r.confidence > best.confidence) best = { ...r, rotation };
          if (r.confidence >= 70 && r.text?.trim()) break;
        }
      } catch (err) {
        console.warn('OCR feilet på side', n, err);
        failed++;
        continue;
      }
      if (!best?.text?.trim() || best.confidence < 30) continue;

      const ocrDoc = await PDFDocument.load(best.pdf);
      const [emb] = await out.embedPdf(ocrDoc, [0]);
      overlay(out.getPage(n - 1), emb, best.rotation);
      done++;
    }

    if (done === 0) {
      prog.done();
      const why = prog.cancelled ? 'Avbrutt.' : skipped ? `Alle valgte sider hadde allerede tekst (${skipped} hoppet over).` : 'Fant ingen tekst.';
      toast(why, { type: prog.cancelled ? 'info' : 'error', timeout: 7000 });
      return;
    }
    prog.set('Bygger dokumentet …', 1);
    const result = await out.save();
    await tab.replaceBytes(result);
    prog.done();
    const extra = [skipped && `${skipped} hoppet over`, failed && `${failed} feilet`, prog.cancelled && 'avbrutt'].filter(Boolean).join(', ');
    toast(`Tekst gjenkjent på ${done} side${done === 1 ? '' : 'r'}${extra ? ` (${extra})` : ''}. Lagre for å beholde.`, {
      type: 'success', timeout: 9000, action: { label: 'Lagre som …', run: () => tab.saveAs() },
    });
  } catch (err) {
    prog.done();
    console.error(err);
    const offline = /fetch|network|ENOTFOUND|getaddrinfo/i.test(err.message);
    toast(offline ? 'Kunne ikke laste ned språkdata. Sjekk internettforbindelsen (trengs bare første gang per språk).' : `OCR feilet: ${err.message}`, { type: 'error', timeout: 10000 });
  } finally {
    off();
    await destroyPdf(pdf);
  }
}

function statusText(msg) {
  const s = msg.status || '';
  if (/traineddata/i.test(s)) return `Laster språkdata … ${msg.progress ? Math.round(msg.progress * 100) + ' %' : ''}`;
  if (/core/i.test(s)) return 'Laster OCR-motoren …';
  if (/initializ/i.test(s)) return 'Gjør klar …';
  return s;
}

// Legg tekstlaget over den synlige delen av siden (CropBox), rotert tilbake
// slik at det treffer innholdet når PDF-leseren bruker sidens /Rotate.
// `R` er rotasjonen bildet ble rendret med (sidens /Rotate pluss evt. ekstra).
function overlay(page, emb, rotation) {
  const crop = page.getCropBox();
  const { x: x0, y: y0, width: W, height: H } = crop;
  const R = ((rotation % 360) + 360) % 360;
  const swap = R === 90 || R === 270;
  const dw = swap ? H : W;
  const dh = swap ? W : H;
  const pos = {
    0: [x0, y0],
    90: [x0 + W, y0],
    180: [x0 + W, y0 + H],
    270: [x0, y0 + H],
  }[R] || [x0, y0];
  page.drawPage(emb, { x: pos[0], y: pos[1], width: dw, height: dh, rotate: degrees(R) });
}
