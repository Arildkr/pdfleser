// Beskjær sider: dra et utsnitt på forhåndsvisningen, eller finn de hvite margene automatisk.
// Setter CropBox (det synlige området); innholdet utenfor blir skjult, ikke slettet.
import { el, modal, button, field, select, toast, parseRanges } from '../ui.js';
import { renderPageToCanvas } from '../pdfjs.js';
import { loadLib } from './pages.js';

const MM = 72 / 25.4;
const SIDES = ['top', 'right', 'bottom', 'left'];
const LABELS = { top: 'Topp', right: 'Høyre', bottom: 'Bunn', left: 'Venstre' };

export async function openCrop(app, tab) {
  const m = modal({ title: `Beskjær sider – ${tab.name}`, wide: true, className: 'crop-modal' });
  const pageNo = tab.currentPage;
  const page = await tab.doc.getPage(pageNo);
  const vp1 = page.getViewport({ scale: 1 }); // slik siden vises (med rotasjon), i punkter
  const scale = Math.min(420 / vp1.height, 380 / vp1.width);
  const canvas = await renderPageToCanvas(page, { scale: scale * devicePixelRatio });
  Object.assign(canvas.style, { width: `${vp1.width * scale}px`, height: `${vp1.height * scale}px` });
  const frame = el('div', { class: 'crop-frame' });
  const stage = el('div', { class: 'crop-stage' }, canvas, frame);

  // Marger i mm, slik siden vises.
  const margins = { top: 0, right: 0, bottom: 0, left: 0 };
  const inputs = Object.fromEntries(SIDES.map((s) => [s, el('input', { type: 'number', min: 0, step: 1, value: 0, class: 'num-input' })]));
  for (const s of SIDES) inputs[s].addEventListener('input', () => { margins[s] = Math.max(0, +inputs[s].value || 0); draw(); });
  const wMm = vp1.width / MM, hMm = vp1.height / MM;
  function draw(fromDrag = false) {
    const k = scale * MM; // mm → px
    Object.assign(frame.style, {
      left: `${margins.left * k}px`, top: `${margins.top * k}px`,
      width: `${Math.max(0, (wMm - margins.left - margins.right) * k)}px`, height: `${Math.max(0, (hMm - margins.top - margins.bottom) * k)}px`,
    });
    if (fromDrag) for (const s of SIDES) inputs[s].value = Math.round(margins[s]);
  }

  // Dra et nytt utsnitt
  stage.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    const k = scale * MM;
    const x0 = e.clientX - r.left, y0 = e.clientY - r.top;
    stage.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const x1 = Math.min(r.width, Math.max(0, ev.clientX - r.left)), y1 = Math.min(r.height, Math.max(0, ev.clientY - r.top));
      margins.left = Math.min(x0, x1) / k; margins.top = Math.min(y0, y1) / k;
      margins.right = (r.width - Math.max(x0, x1)) / k; margins.bottom = (r.height - Math.max(y0, y1)) / k;
      draw(true);
    };
    const up = () => { stage.removeEventListener('pointermove', move); stage.removeEventListener('pointerup', up); };
    stage.addEventListener('pointermove', move);
    stage.addEventListener('pointerup', up);
  });

  const pagesSel = select([['current', `Denne siden (${pageNo})`], ['all', `Alle sider (${tab.pageCount})`], ['range', 'Velg sider …']], tab.pageCount > 1 ? 'all' : 'current');
  const range = el('input', { type: 'text', placeholder: 'f.eks. 2-10', class: 'range-input', hidden: true });
  pagesSel.addEventListener('change', () => { range.hidden = pagesSel.value !== 'range'; });
  const autoEach = el('input', { type: 'checkbox' });

  m.body.append(el('div', { class: 'crop-layout' },
    el('div', {}, stage, el('p', { class: 'muted crop-tip' }, 'Dra på siden for å velge området som skal være igjen.')),
    el('div', {},
      el('div', { class: 'form-grid' }, ...SIDES.map((s) => field(`${LABELS[s]} (mm)`, inputs[s]))),
      el('div', { class: 'row-actions' },
        button('Finn margene automatisk', async () => { Object.assign(margins, await detectMargins(page)); draw(true); }),
        button('Nullstill', () => { for (const s of SIDES) margins[s] = 0; draw(true); })),
      field('Gjelder', el('div', { class: 'inline' }, pagesSel, range)),
      el('label', { class: 'check' }, autoEach, 'Finn margene automatisk for hver side'),
      el('p', { class: 'muted' }, 'Innholdet utenfor blir skjult, ikke slettet. Ctrl+Z angrer.'))));
  const reset = button('Fjern beskjæring', () => apply(true));
  const go = button('Beskjær', () => apply(false), { primary: true });
  m.footer.append(reset, el('span', { class: 'tb-spacer' }), button('Avbryt', () => m.close()), go);
  draw(true);

  async function apply(clear) {
    let pages;
    try {
      pages = pagesSel.value === 'current' ? [pageNo] : pagesSel.value === 'all'
        ? Array.from({ length: tab.pageCount }, (_, i) => i + 1) : parseRanges(range.value, tab.pageCount);
    } catch (err) { return toast(err.message, { type: 'error' }); }
    go.disabled = reset.disabled = true;
    try {
      const doc = await loadLib(await tab.getBytes(), tab.name, tab.password);
      for (const n of pages) {
        const p = doc.getPage(n - 1);
        if (clear) {
          const mb = p.getMediaBox();
          p.setCropBox(mb.x, mb.y, mb.width, mb.height);
          continue;
        }
        const mg = autoEach.checked ? await detectMargins(await tab.doc.getPage(n)) : margins;
        cropPage(p, mg);
      }
      m.close();
      await tab.replaceBytes(await doc.save());
      toast(clear ? 'Beskjæringen er fjernet.' : `Beskåret ${pages.length === 1 ? 'siden' : `${pages.length} sider`}. Ctrl+Z angrer.`, { type: 'success' });
    } catch (err) {
      toast(`Kunne ikke beskjære: ${err.message}`, { type: 'error', timeout: 8000 });
      go.disabled = reset.disabled = false;
    }
  }
}

// Marger (mm, slik siden vises) → ny CropBox i sidens egne koordinater.
function cropPage(p, mg) {
  const box = p.getCropBox();
  const rot = ((p.getRotation().angle % 360) + 360) % 360;
  // Hvilken kant i sidens egne koordinater (y opp) hver synlige kant tilsvarer.
  const map = {
    0: { top: 'top', right: 'right', bottom: 'bottom', left: 'left' },
    90: { top: 'left', right: 'top', bottom: 'right', left: 'bottom' },
    180: { top: 'bottom', right: 'left', bottom: 'top', left: 'right' },
    270: { top: 'right', right: 'bottom', bottom: 'left', left: 'top' },
  }[rot];
  const u = { top: 0, right: 0, bottom: 0, left: 0 };
  for (const s of SIDES) u[map[s]] = (mg[s] || 0) * MM;
  const w = box.width - u.left - u.right, h = box.height - u.top - u.bottom;
  if (w < 20 || h < 20) throw new Error('Utsnittet er for lite.');
  p.setCropBox(box.x + u.left, box.y + u.bottom, w, h);
}

// Finn innholdet på siden (ikke-hvite piksler) og gi margene rundt det, med litt luft.
async function detectMargins(page) {
  const vp = page.getViewport({ scale: 1 });
  const s = Math.min(1, 900 / Math.max(vp.width, vp.height));
  const c = await renderPageToCanvas(page, { scale: s });
  const { data, width, height } = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height);
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (data[i] < 235 || data[i + 1] < 235 || data[i + 2] < 235) {
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  c.width = c.height = 0;
  if (x1 < 0) return { top: 0, right: 0, bottom: 0, left: 0 };
  const pad = 4; // mm luft rundt innholdet
  const toMm = (px) => px / s / MM;
  return {
    left: Math.max(0, toMm(x0) - pad), top: Math.max(0, toMm(y0) - pad),
    right: Math.max(0, toMm(width - 1 - x1) - pad), bottom: Math.max(0, toMm(height - 1 - y1) - pad),
  };
}
