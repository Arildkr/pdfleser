// Sidetall, topp-/bunntekst og vannmerke på sidene (tegnes inn i sideinnholdet med pdf-lib).
import { StandardFonts, rgb, degrees } from 'pdf-lib';
import { el, modal, button, field, select, toast, parseRanges, stripPdf } from '../ui.js';
import { loadLib } from './pages.js';

const MM = 72 / 25.4;

const NUMBER_FORMATS = [
  ['n', '1'], ['side-n', 'Side 1'], ['n-av', '1 av 12'], ['side-n-av', 'Side 1 av 12'], ['n/N', '1 / 12'],
];
const POSITIONS = [
  ['bottom-center', 'Nederst i midten'], ['bottom-right', 'Nederst til høyre'], ['bottom-left', 'Nederst til venstre'],
  ['top-center', 'Øverst i midten'], ['top-right', 'Øverst til høyre'], ['top-left', 'Øverst til venstre'],
  ['outside', 'Nederst, ytterkant (for tosidig)'],
];

export async function openStamp(app, tab) {
  const s = app.settings.stamp || {};
  const m = modal({ title: `Sidetall, topptekst og vannmerke – ${tab.name}`, wide: true });

  // Sidetall
  const numOn = el('input', { type: 'checkbox', checked: s.numOn !== false });
  const numFormat = select(NUMBER_FORMATS, s.numFormat || 'n');
  const numPos = select(POSITIONS, s.numPos || 'bottom-center');
  const numStart = el('input', { type: 'number', min: 0, value: s.numStart ?? 1, class: 'num-input' });
  const skipFirst = el('input', { type: 'checkbox', checked: !!s.skipFirst });
  // Topp- og bunntekst
  const hdrOn = el('input', { type: 'checkbox', checked: !!s.hdrOn });
  const hdrText = el('input', { type: 'text', class: 'wide', value: s.hdrText ?? stripPdf(tab.name), placeholder: 'f.eks. Norsk 9B – Novelle' });
  const hdrPos = select([['top-left', 'Øverst til venstre'], ['top-center', 'Øverst i midten'], ['top-right', 'Øverst til høyre'],
    ['bottom-left', 'Nederst til venstre'], ['bottom-center', 'Nederst i midten'], ['bottom-right', 'Nederst til høyre']], s.hdrPos || 'top-left');
  // Vannmerke
  const wmOn = el('input', { type: 'checkbox', checked: !!s.wmOn });
  const wmText = el('input', { type: 'text', class: 'wide', value: s.wmText ?? 'UTKAST' });
  const wmColor = select([['gray', 'Grå'], ['red', 'Rød'], ['blue', 'Blå']], s.wmColor || 'gray');
  const wmOpacity = select([['0.12', 'Svak'], ['0.22', 'Middels'], ['0.35', 'Tydelig']], s.wmOpacity || '0.22');
  // Felles
  const size = select([['8', '8 pt'], ['9', '9 pt'], ['10', '10 pt'], ['11', '11 pt'], ['12', '12 pt'], ['14', '14 pt']], s.size || '10');
  const pagesSel = select([['all', `Alle sider (${tab.pageCount})`], ['range', 'Velg sider …']], 'all');
  const range = el('input', { type: 'text', placeholder: 'f.eks. 2-10', class: 'range-input', hidden: true });
  pagesSel.addEventListener('change', () => { range.hidden = pagesSel.value !== 'range'; });

  const section = (cb, title, ...rows) => {
    const body = el('div', { class: 'form-grid stamp-body' }, ...rows);
    const sync = () => body.classList.toggle('disabled', !cb.checked);
    cb.addEventListener('change', sync); sync();
    return el('div', { class: 'stamp-section' }, el('label', { class: 'check stamp-head' }, cb, el('strong', {}, title)), body);
  };
  m.body.append(
    section(numOn, 'Sidetall',
      field('Format', numFormat), field('Plassering', numPos),
      field('Første nummer', numStart),
      el('label', { class: 'check span2' }, skipFirst, 'Ikke sidetall på første side (forside)')),
    section(hdrOn, 'Topp- eller bunntekst',
      el('div', { class: 'span2' }, field('Tekst', hdrText, 'Du kan bruke {dato} og {fil}.')),
      field('Plassering', hdrPos)),
    section(wmOn, 'Vannmerke',
      el('div', { class: 'span2' }, field('Tekst', wmText)),
      field('Farge', wmColor), field('Styrke', wmOpacity)),
    el('div', { class: 'form-grid' },
      field('Skriftstørrelse', size),
      field('Sider', el('div', { class: 'inline' }, pagesSel, range))));
  const go = button('Legg til', run, { primary: true });
  m.footer.append(button('Avbryt', () => m.close()), go);

  async function run() {
    const opts = {
      numOn: numOn.checked, numFormat: numFormat.value, numPos: numPos.value, numStart: parseInt(numStart.value, 10) || 0, skipFirst: skipFirst.checked,
      hdrOn: hdrOn.checked, hdrText: hdrText.value, hdrPos: hdrPos.value,
      wmOn: wmOn.checked, wmText: wmText.value, wmColor: wmColor.value, wmOpacity: wmOpacity.value, size: size.value,
    };
    if (!opts.numOn && !(opts.hdrOn && opts.hdrText.trim()) && !(opts.wmOn && opts.wmText.trim())) {
      return toast('Velg minst én ting å legge til.', { type: 'error' });
    }
    let pages = null;
    try { if (pagesSel.value === 'range') pages = parseRanges(range.value, tab.pageCount); } catch (err) { return toast(err.message, { type: 'error' }); }
    app.set('stamp', opts);
    go.disabled = true;
    try {
      const doc = await loadLib(await tab.getBytes(), tab.name, tab.password);
      await stampDoc(doc, { ...opts, pages, fileName: stripPdf(tab.name) });
      m.close();
      await tab.replaceBytes(await doc.save());
      toast('Lagt til. Ctrl+Z angrer.', { type: 'success' });
    } catch (err) {
      console.error(err);
      toast(`Kunne ikke legge til: ${err.message}`, { type: 'error', timeout: 8000 });
      go.disabled = false;
    }
  }
}

export async function stampDoc(doc, o) {
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const all = doc.getPages();
  const chosen = new Set((o.pages || all.map((_, i) => i + 1)).map((n) => n - 1));
  const total = all.length;
  const size = +o.size || 10;
  const date = new Date().toLocaleDateString('nb-NO', { day: 'numeric', month: 'long', year: 'numeric' });

  all.forEach((page, i) => {
    if (!chosen.has(i)) return;
    const box = page.getCropBox();
    const rot = ((page.getRotation().angle % 360) + 360) % 360;
    const turned = rot === 90 || rot === 270;
    const W = turned ? box.height : box.width, H = turned ? box.width : box.height; // slik siden vises
    // Visningskoordinater (y opp) → sidens egne koordinater, og tekstvinkel.
    const toPage = (vx, vy) => {
      switch (rot) {
        case 90: return [box.x + box.width - vy, box.y + vx];
        case 180: return [box.x + box.width - vx, box.y + box.height - vy];
        case 270: return [box.x + vy, box.y + box.height - vx];
        default: return [box.x + vx, box.y + vy];
      }
    };
    const draw = (text, vx, vy, { f = font, sz = size, color = rgb(0.2, 0.2, 0.2), opacity = 1, angle = 0 } = {}) => {
      const [x, y] = toPage(vx, vy);
      page.drawText(text, { x, y, size: sz, font: f, color, opacity, rotate: degrees(rot + angle) });
    };
    const margin = 10 * MM;
    const place = (text, pos, f = font) => {
      const tw = f.widthOfTextAtSize(text, size);
      let p = pos;
      if (p === 'outside') p = (i % 2 === 0) ? 'bottom-right' : 'bottom-left'; // side 1 er en høyreside
      const [v, h] = p.split('-');
      const vy = v === 'top' ? H - margin - size * 0.75 : margin;
      const vx = h === 'left' ? margin : h === 'right' ? W - margin - tw : (W - tw) / 2;
      draw(text, vx, vy, { f });
    };

    if (o.numOn && !(o.skipFirst && i === 0)) {
      // Forsiden telles med (som i Word), den får bare ikke tallet skrevet på seg.
      const n = i + o.numStart;
      const last = total - 1 + o.numStart;
      const label = {
        n: `${n}`, 'side-n': `Side ${n}`, 'n-av': `${n} av ${last}`, 'side-n-av': `Side ${n} av ${last}`, 'n/N': `${n} / ${last}`,
      }[o.numFormat] || `${n}`;
      place(safe(label, font), o.numPos);
    }
    if (o.hdrOn && o.hdrText.trim()) {
      place(safe(o.hdrText.replaceAll('{dato}', date).replaceAll('{fil}', o.fileName || ''), font), o.hdrPos);
    }
    if (o.wmOn && o.wmText.trim()) {
      const text = safe(o.wmText.trim(), bold);
      const angle = (Math.atan2(H, W) * 180) / Math.PI; // langs diagonalen
      const a = (angle * Math.PI) / 180;
      const diag = Math.hypot(W, H);
      const sz = Math.min(160, (diag * 0.7) / Math.max(1, bold.widthOfTextAtSize(text, 1)));
      const tw = bold.widthOfTextAtSize(text, sz), th = sz * 0.7;
      // Midten av teksten skal ligge midt på siden.
      const vx = W / 2 - Math.cos(a) * tw / 2 + Math.sin(a) * th / 2;
      const vy = H / 2 - Math.sin(a) * tw / 2 - Math.cos(a) * th / 2;
      const color = { gray: rgb(0.45, 0.45, 0.45), red: rgb(0.85, 0.1, 0.1), blue: rgb(0.15, 0.35, 0.85) }[o.wmColor] || rgb(0.45, 0.45, 0.45);
      draw(text, vx, vy, { f: bold, sz, color, opacity: +o.wmOpacity || 0.22, angle });
    }
  });
}

// Standardfontene kan bare skrive tegn i WinAnsi (norske bokstaver går fint); andre tegn fjernes.
function safe(text, font) {
  let out = '';
  for (const ch of text) {
    try { font.encodeText(ch); out += ch; } catch { /* tegnet støttes ikke */ }
  }
  return out;
}
