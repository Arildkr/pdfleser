// Tegner sidene som bilder på ark i full papirstørrelse, klare for utskrift.
// Brukes av utskriftsvinduet i skrivebordsappen og av nettversjonen (skjult iframe).
import { loadPdf, renderPageToCanvas, destroyPdf } from './pdfjs.js';

const PAPER_MM = { A3: [297, 420], A4: [210, 297], A5: [148, 210], Letter: [215.9, 279.4], Legal: [215.9, 355.6] };
const MARGIN_MM = 5; // de fleste skrivere kan ikke trykke helt ut til kanten
const PT_TO_MM = 25.4 / 72;

export const SHEET_CSS = `
  html, body { margin: 0; padding: 0; background: white; }
  .sheet { box-sizing: border-box; display: flex; align-items: center; justify-content: center; overflow: hidden; break-after: page; page-break-after: always; }
  .sheet:last-child { break-after: auto; page-break-after: auto; }
  .sheet img { display: block; }
`;

// doc: dokumentet arkene legges i (må ha #page-style og #sheets).
export async function renderSheets(doc, data, options, onProgress) {
  let pdf;
  try {
    let [pw, ph] = PAPER_MM[options.pageSize] || PAPER_MM.A4;
    if (options.landscape) [pw, ph] = [ph, pw];
    doc.getElementById('page-style').textContent =
      `@page { size: ${pw}mm ${ph}mm; margin: 0; } .sheet { width: ${pw}mm; height: ${ph}mm; }` +
      (options.color === false ? ' .sheet img { filter: grayscale(1); }' : '');

    pdf = await loadPdf(data).promise;
    const pages = options.pages?.length ? options.pages : Array.from({ length: pdf.numPages }, (_, i) => i + 1);
    const host = doc.getElementById('sheets');
    const scale = (options.dpi || 300) / 72;

    for (let k = 0; k < pages.length; k++) {
      const page = await pdf.getPage(pages[k]);
      let canvas = await renderPageToCanvas(page, { scale, intent: 'print' });
      const vp = page.getViewport({ scale: 1 });
      let wMm = vp.width * PT_TO_MM;
      let hMm = vp.height * PT_TO_MM;

      // Liggende side på stående ark (eller omvendt): roter 90°.
      if (options.autoRotate && (wMm > hMm) !== (pw > ph)) {
        canvas = rotate90(canvas);
        [wMm, hMm] = [hMm, wMm];
      }

      const img = doc.createElement('img');
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.95));
      img.src = URL.createObjectURL(blob);
      canvas.width = canvas.height = 0;

      const availW = pw - 2 * MARGIN_MM, availH = ph - 2 * MARGIN_MM;
      let f = 1;
      if (options.fit === 'fit') f = Math.min(availW / wMm, availH / hMm);
      else if (options.fit === 'shrink') f = Math.min(1, availW / wMm, availH / hMm);
      img.style.width = `${wMm * f}mm`;
      img.style.height = `${hMm * f}mm`;

      const sheet = doc.createElement('div');
      sheet.className = 'sheet';
      sheet.append(img);
      host.append(sheet);
      await img.decode();
      page.cleanup();
      onProgress?.(k + 1, pages.length);
    }
  } finally {
    await destroyPdf(pdf);
  }
}

function rotate90(src) {
  const c = document.createElement('canvas');
  c.width = src.height;
  c.height = src.width;
  const ctx = c.getContext('2d');
  ctx.translate(c.width, 0);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(src, 0, 0);
  src.width = src.height = 0;
  return c;
}
