// Lag PDF av bilder (mobilbilder av ark, skjermbilder, skanninger). Én side per bilde.
import { PDFDocument } from 'pdf-lib';
import { el, modal, button, field, select, toast, icon, basename } from '../ui.js';
import { openOcr } from './ocr.js';

const IMAGE_RE = /\.(jpe?g|png|webp|gif|bmp|heic|avif|tiff?)$/i;
export const isImageName = (n) => IMAGE_RE.test(n);

const MM = 72 / 25.4;
const PAPER = { A4: [210, 297], A5: [148, 210], Letter: [215.9, 279.4] };

// sources: [{ name, blob }] (slupne filer) – ellers velger brukeren bilder.
export async function openImagesToPdf(app, sources = []) {
  const s = app.settings.images || {};
  const items = [...sources];
  const m = modal({ title: 'Lag PDF av bilder', wide: true });
  const list = el('div', { class: 'image-grid' });
  const size = select([['A4', 'A4'], ['A5', 'A5'], ['Letter', 'Letter'], ['image', 'Samme størrelse som bildet']], s.size || 'A4');
  const margin = select([['0', 'Ingen'], ['5', 'Smal (5 mm)'], ['15', 'Vanlig (15 mm)']], s.margin ?? '5');
  const docMode = el('input', { type: 'checkbox', checked: !!s.docMode });
  const count = el('span', { class: 'muted' });
  let dragIdx = null;

  async function addFiles() {
    const picked = await window.api.openImagesDialog();
    for (const p of picked) {
      try { items.push({ name: basename(p), blob: new Blob([await window.api.peekFile(p)]) }); } catch (err) { toast(err.message, { type: 'error' }); }
    }
    render();
  }

  function render() {
    list.replaceChildren();
    if (!items.length) list.append(el('div', { class: 'file-list-empty' }, 'Legg til bilder, eller dra dem hit.'));
    items.forEach((it, i) => {
      it.url ||= URL.createObjectURL(it.blob);
      const card = el('div', { class: 'image-card', draggable: 'true', title: it.name },
        el('img', { src: it.url, alt: '' }),
        el('span', { class: 'image-num' }, String(i + 1)),
        el('button', { class: 'icon-btn image-remove', title: 'Fjern', html: icon('x', 14), onclick: () => { URL.revokeObjectURL(it.url); items.splice(i, 1); render(); } }));
      card.addEventListener('dragstart', (e) => { dragIdx = i; e.dataTransfer.setData('text/x-image', '1'); });
      card.addEventListener('dragover', (e) => { if (dragIdx != null) e.preventDefault(); });
      card.addEventListener('drop', (e) => {
        if (dragIdx == null) return;
        e.preventDefault(); e.stopPropagation();
        const [x] = items.splice(dragIdx, 1);
        items.splice(i, 0, x);
        dragIdx = null;
        render();
      });
      list.append(card);
    });
    count.textContent = items.length ? `${items.length} bilde${items.length === 1 ? '' : 'r'} – dra for å endre rekkefølgen` : '';
    go.disabled = !items.length;
  }
  list.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  list.addEventListener('drop', (e) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault(); e.stopPropagation();
    for (const f of e.dataTransfer.files) if (isImageName(f.name) || f.type.startsWith('image/')) items.push({ name: f.name, blob: f });
    render();
  });

  const go = button('Lag PDF', run, { primary: true });
  m.body.append(
    el('div', { class: 'row-actions' }, button('Legg til bilder …', addFiles), count),
    list,
    el('div', { class: 'form-grid' },
      field('Sidestørrelse', size),
      field('Marg', margin),
      el('label', { class: 'check span2' }, docMode, 'Dokumentmodus: svart-hvitt med hvit bakgrunn og skarpere tekst (for bilder av ark)')));
  m.footer.append(button('Avbryt', () => m.close()), go);
  m.closed.then(() => { for (const it of items) if (it.url) URL.revokeObjectURL(it.url); });
  render();
  if (!items.length) addFiles();

  async function run() {
    app.set('images', { size: size.value, margin: margin.value, docMode: docMode.checked });
    go.disabled = true;
    go.textContent = 'Lager PDF …';
    try {
      const pdf = await PDFDocument.create();
      for (const it of items) {
        const { bytes, w, h, png } = await prepareImage(it.blob, docMode.checked);
        const img = png ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
        let pw, ph;
        if (size.value === 'image') {
          // 150 ppi som standard, så mobilbilder ikke blir enorme sider
          pw = (w / 150) * 72; ph = (h / 150) * 72;
        } else {
          [pw, ph] = PAPER[size.value].map((v) => v * MM);
          if (w > h) [pw, ph] = [ph, pw]; // liggende bilde → liggende side
        }
        const mg = size.value === 'image' ? 0 : +margin.value * MM;
        const f = Math.min((pw - 2 * mg) / w, (ph - 2 * mg) / h);
        const page = pdf.addPage([pw, ph]);
        page.drawImage(img, { x: (pw - w * f) / 2, y: (ph - h * f) / 2, width: w * f, height: h * f });
      }
      const bytes = await pdf.save();
      m.close();
      const tab = await app.openBytes(bytes, { name: items.length === 1 ? items[0].name.replace(/\.[^.]+$/, '') + '.pdf' : 'Bilder.pdf', dirty: true });
      toast('PDF-en er laget. Vil du gjøre teksten søkbar?', {
        type: 'success', timeout: 10000, action: { label: 'Gjenkjenn tekst', run: () => openOcr(app, tab || app.active) },
      });
    } catch (err) {
      console.error(err);
      toast(`Kunne ikke lage PDF: ${err.message}`, { type: 'error', timeout: 8000 });
      go.disabled = false;
      go.textContent = 'Lag PDF';
    }
  }
}

// Leser bildet med riktig retning (EXIF fra mobilen), begrenser størrelsen og koder som JPEG
// (PNG for bilder med gjennomsiktighet, f.eks. skjermbilder med logoer).
async function prepareImage(blob, docMode) {
  let bmp;
  try { bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch {
    throw new Error('Bildeformatet støttes ikke (prøv JPG eller PNG).');
  }
  const MAX = 3000;
  const k = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: docMode });
  const isPng = /png/i.test(blob.type || '');
  if (!isPng || docMode) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); }
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  if (docMode) enhanceDocument(ctx, w, h);
  const usePng = isPng && !docMode;
  const out = await new Promise((r) => c.toBlob(r, usePng ? 'image/png' : 'image/jpeg', 0.85));
  c.width = c.height = 0;
  return { bytes: new Uint8Array(await out.arrayBuffer()), w, h, png: usePng };
}

// Gråtoner, jevn ut belysningen (skygger fra mobilen) og strekk kontrasten.
function enhanceDocument(ctx, w, h) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const gray = new Float32Array(w * h);
  for (let i = 0, p = 0; p < gray.length; i += 4, p++) gray[p] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  // Bakgrunn: grovt nedskalert lysstyrke (maks i blokker), så ujevn belysning kan deles bort.
  const B = Math.max(16, Math.round(Math.max(w, h) / 40));
  const bw = Math.ceil(w / B), bh = Math.ceil(h / B);
  const bg = new Float32Array(bw * bh);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const vals = [];
      for (let y = by * B; y < Math.min(h, (by + 1) * B); y += 2) for (let x = bx * B; x < Math.min(w, (bx + 1) * B); x += 2) vals.push(gray[y * w + x]);
      vals.sort((a, b) => a - b);
      bg[by * bw + bx] = vals[Math.floor(vals.length * 0.9)] || 255; // lyse piksler = papiret
    }
  }
  const bgAt = (x, y) => {
    // Bilineær interpolasjon mellom blokkene
    const fx = Math.min(bw - 1, Math.max(0, x / B - 0.5)), fy = Math.min(bh - 1, Math.max(0, y / B - 0.5));
    const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(bw - 1, x0 + 1), y1 = Math.min(bh - 1, y0 + 1);
    const tx = fx - x0, ty = fy - y0;
    const a = bg[y0 * bw + x0] * (1 - tx) + bg[y0 * bw + x1] * tx;
    const b = bg[y1 * bw + x0] * (1 - tx) + bg[y1 * bw + x1] * tx;
    return a * (1 - ty) + b * ty;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      let v = (gray[p] / Math.max(40, bgAt(x, y))) * 255; // papiret blir hvitt
      v = (v - 60) * (255 / 175); // mørkere tekst
      v = Math.max(0, Math.min(255, v));
      if (v > 225) v = 255;
      const i = p * 4;
      d[i] = d[i + 1] = d[i + 2] = v;
    }
  }
  ctx.putImageData(img, 0, 0);
}
