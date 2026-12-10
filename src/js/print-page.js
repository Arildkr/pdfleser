// Skjult utskriftsvindu: renderer sidene som bilder i full papirstørrelse.
import { loadPdf, renderPageToCanvas, destroyPdf } from './pdfjs.js';

const PAPER_MM = { A3: [297, 420], A4: [210, 297], A5: [148, 210], Letter: [215.9, 279.4], Legal: [215.9, 355.6] };
const MARGIN_MM = 5; // de fleste skrivere kan ikke trykke helt ut til kanten
const PT_TO_MM = 25.4 / 72;

window.api.onPrintLoad(async ({ id, data, options }) => {
  let pdf;
  try {
    const [pw, ph] = PAPER_MM[options.pageSize] || PAPER_MM.A4;
    document.getElementById('page-style').textContent =
      `@page { size: ${pw}mm ${ph}mm; margin: 0; } .sheet { width: ${pw}mm; height: ${ph}mm; }`;

    pdf = await loadPdf(data).promise;
    const pages = options.pages?.length ? options.pages : Array.from({ length: pdf.numPages }, (_, i) => i + 1);
    const host = document.getElementById('sheets');
    const scale = (options.dpi || 300) / 72;

    for (const n of pages) {
      const page = await pdf.getPage(n);
      let canvas = await renderPageToCanvas(page, { scale, intent: 'print' });
      const vp = page.getViewport({ scale: 1 });
      let wMm = vp.width * PT_TO_MM;
      let hMm = vp.height * PT_TO_MM;

      // Liggende side på stående ark (eller omvendt): roter 90°.
      if (options.autoRotate && (wMm > hMm) !== (pw > ph)) {
        canvas = rotate90(canvas);
        [wMm, hMm] = [hMm, wMm];
      }

      const img = new Image();
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.95));
      img.src = URL.createObjectURL(blob);
      canvas.width = canvas.height = 0;

      const availW = pw - 2 * MARGIN_MM, availH = ph - 2 * MARGIN_MM;
      let f = 1;
      if (options.fit === 'fit') f = Math.min(availW / wMm, availH / hMm);
      else if (options.fit === 'shrink') f = Math.min(1, availW / wMm, availH / hMm);
      img.style.width = `${wMm * f}mm`;
      img.style.height = `${hMm * f}mm`;

      const sheet = document.createElement('div');
      sheet.className = 'sheet';
      sheet.append(img);
      host.append(sheet);
      await img.decode();
      page.cleanup();
    }
    window.api.printRendered(id);
  } catch (err) {
    console.error(err);
    window.api.printRendered(id, String(err.message || err));
  } finally {
    await destroyPdf(pdf);
  }
});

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
