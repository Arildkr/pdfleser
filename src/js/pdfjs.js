// Felles oppsett av pdf.js: worker og ressursstier.
import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

const base = new URL('./pdfjs/', location.href).href;

export function loadPdf(bytes, { password } = {}) {
  // pdf.js overtar bufferet; send alltid en kopi så vi beholder originalen.
  return pdfjsLib.getDocument({
    data: bytes.slice(),
    password,
    cMapUrl: base + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: base + 'standard_fonts/',
    wasmUrl: base + 'wasm/',
    iccUrl: base + 'iccs/',
    enableXfa: true,
    isEvalSupported: false,
  });
}

// Åpner et dokument og spør etter passord ved behov.
export async function openPdf(bytes, name, askPassword) {
  let password;
  for (;;) {
    const task = loadPdf(bytes, { password });
    try {
      return { doc: await task.promise, password };
    } catch (err) {
      if (err?.name === 'PasswordException' && askPassword) {
        password = await askPassword(name, err.code === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD);
        if (password == null) throw new Error('Avbrutt: dokumentet er passordbeskyttet.');
        continue;
      }
      throw err;
    }
  }
}

// Render én side til et lerret med gitt skala (brukes av miniatyrer, OCR og utskrift).
export async function renderPageToCanvas(page, { scale = 1, rotation, canvas, background = 'white', annotationMode, intent = 'display' } = {}) {
  const viewport = page.getViewport({ scale, rotation: rotation ?? page.rotate });
  canvas ||= document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, canvasContext: ctx, viewport, background, intent, annotationMode: annotationMode ?? pdfjsLib.AnnotationMode.ENABLE }).promise;
  return canvas;
}

// pdf.js 6 rydder opp via lastejobben, ikke via dokumentet.
export function destroyPdf(doc) {
  return doc?.loadingTask?.destroy().catch(() => {});
}

export { pdfjsLib };
