// Utskrift av ett dokument og masseutskrift av mange filer.
import { el, modal, button, field, select, toast, icon, parseRanges, basename } from '../ui.js';
import { renderPageToCanvas, pdfjsLib } from '../pdfjs.js';
import { PDFDocument } from 'pdf-lib';

// window.api lages først etter at modulene er lastet (nettversjonen), så sjekk ved bruk.
const isWeb = () => !!window.api?.isWeb;

// Samme mål som utskriftsvinduet (print-page.js).
const PAPER_MM = { A3: [297, 420], A4: [210, 297], A5: [148, 210], Letter: [215.9, 279.4], Legal: [215.9, 355.6] };
const MARGIN_MM = 5;
const PT_TO_MM = 25.4 / 72;

const PAPERS = [['A4', 'A4'], ['A3', 'A3'], ['A5', 'A5'], ['Letter', 'Letter'], ['Legal', 'Legal']];

// Felles skjema for skriverinnstillinger. Returnerer { node, read() }.
async function printerForm(app, { withPages = false, tab = null, page = null } = {}) {
  const s = app.settings.print || {};
  const printers = await window.api.printers().catch(() => []);
  const defaultPrinter = s.deviceName && printers.some((p) => p.name === s.deviceName)
    ? s.deviceName : (printers.find((p) => p.isDefault) || printers[0])?.name;

  const printer = select(printers.map((p) => [p.name, p.displayName + (p.isDefault ? ' (standard)' : '')]), defaultPrinter);
  const copies = el('input', { type: 'number', min: 1, max: 999, value: 1, class: 'num-input' });
  const duplex = select([['simplex', 'Enkeltsidig'], ['longEdge', 'Tosidig – vend på langsiden'], ['shortEdge', 'Tosidig – vend på kortsiden']], s.duplex || 'simplex');
  const color = select([['color', 'Farger'], ['gray', 'Svart-hvitt']], s.color === false ? 'gray' : 'color');
  const paper = select(PAPERS, s.pageSize || 'A4');
  const fit = select([['fit', 'Tilpass til arket'], ['shrink', 'Bare forminsk store sider'], ['actual', 'Faktisk størrelse']], s.fit || 'fit');
  const quality = select([['150', 'Utkast (raskt)'], ['300', 'Normal'], ['450', 'Høy']], s.dpi || '300');
  const autoRotate = el('input', { type: 'checkbox', checked: s.autoRotate !== false });
  const showDialog = el('input', { type: 'checkbox', checked: !!s.showDialog });

  let pagesSel, range;
  if (withPages) {
    pagesSel = select([['all', `Alle sider (${tab.pageCount})`], ['current', `Denne siden (${page || tab.currentPage})`], ['range', 'Velg sider …']], page ? 'current' : 'all');
    range = el('input', { type: 'text', placeholder: 'f.eks. 1-3, 7', class: 'range-input', hidden: true });
    pagesSel.addEventListener('change', () => { range.hidden = pagesSel.value !== 'range'; if (!range.hidden) range.focus(); });
  }
  const syncDialog = () => { if (isWeb()) return; for (const c of [printer, copies, duplex, color, paper]) c.disabled = showDialog.checked; };
  showDialog.addEventListener('change', syncDialog);
  syncDialog();

  const node = el('div', { class: 'form-grid' },
    isWeb() ? el('p', { class: 'muted span2' }, 'Skriver og tosidig utskrift velger du i nettleserens utskriftsvindu, som åpnes når du trykker «Skriv ut».')
      : printers.length ? field('Skriver', printer) : el('p', { class: 'error' }, 'Fant ingen skrivere. Du kan likevel bruke Windows-dialogen.'),
    withPages ? field('Sider', el('div', { class: 'inline' }, pagesSel, range)) : null,
    field('Eksemplarer', copies),
    isWeb() ? null : field('Tosidig', duplex),
    field('Farge', color),
    field('Papir', paper),
    field('Skalering', fit),
    field('Kvalitet', quality),
    el('label', { class: 'check span2' }, autoRotate, 'Roter liggende sider automatisk'),
    isWeb() ? null : el('label', { class: 'check span2' }, showDialog, 'Bruk Windows sin utskriftsdialog i stedet'));

  return {
    node,
    hasPrinter: printers.length > 0,
    // Gjeldende valg uten å lagre dem (til forhåndsvisning).
    peek() {
      const options = {
        deviceName: printer.value,
        copies: Math.max(1, parseInt(copies.value, 10) || 1),
        duplex: duplex.value,
        color: color.value === 'color',
        pageSize: paper.value,
        fit: fit.value,
        dpi: +quality.value,
        autoRotate: autoRotate.checked,
        showDialog: showDialog.checked || !printers.length,
        pages: null,
      };
      if (withPages) {
        if (pagesSel.value === 'current') options.pages = [page || tab.currentPage];
        if (pagesSel.value === 'range') options.pages = parseRanges(range.value, tab.pageCount);
      }
      return options;
    },
    read() {
      const options = this.peek();
      const { pages, copies: _c, ...persist } = options;
      app.set('print', persist);
      return options;
    },
  };
}

export async function openPrint(app, tab, { page = null } = {}) {
  const m = modal({ title: `Skriv ut – ${tab.name}`, wide: true, className: 'print-modal' });
  const form = await printerForm(app, { withPages: true, tab, page });
  const preview = printPreview(tab, form);
  m.body.append(el('div', { class: 'print-layout' }, form.node, preview.node));
  form.node.addEventListener('change', preview.update);
  form.node.addEventListener('input', preview.update);
  preview.update();
  const go = button('Skriv ut', run, { primary: true });
  m.footer.append(button('Avbryt', () => m.close()), go);
  setTimeout(() => go.focus());

  async function run() {
    let options;
    try { options = form.read(); } catch (err) { toast(err.message, { type: 'error' }); return; }
    go.disabled = true;
    go.textContent = 'Klargjør …';
    try {
      const data = await tab.getBytes();
      m.close();
      const t = toast(`Skriver ut ${tab.name} …`, { timeout: 0 });
      const r = await window.api.printJob({ data, name: tab.name, options });
      t.remove();
      if (r.ok) toast(isWeb() ? 'Utskriften er sendt til nettleseren' : options.showDialog ? 'Utskrift fullført' : `Sendt til ${options.deviceName}`, { type: 'success' });
      else toast(`Utskrift feilet: ${r.error}`, { type: 'error', timeout: 9000 });
    } catch (err) {
      toast(`Utskrift feilet: ${err.message}`, { type: 'error', timeout: 9000 });
    }
  }
}

// ---------- Forhåndsvisning ----------
// Viser ett ark om gangen med samme papir, marg, skalering og rotering som utskriften.
function printPreview(tab, form) {
  const sheet = el('div', { class: 'pv-sheet' });
  const label = el('span', { class: 'pv-label' });
  const prev = el('button', { class: 'icon-btn', title: 'Forrige ark', html: icon('chevLeft', 16), onclick: () => go(-1) });
  const next = el('button', { class: 'icon-btn', title: 'Neste ark', html: icon('chevRight', 16), onclick: () => go(1) });
  const node = el('div', { class: 'pv' }, el('div', { class: 'pv-stage' }, sheet), el('div', { class: 'pv-nav' }, prev, label, next));
  let pages = [];
  let idx = 0;
  let opts = null;
  let token = 0;
  let timer = null;

  function go(d) { idx = Math.max(0, Math.min(pages.length - 1, idx + d)); draw(); }

  function update() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try { opts = form.peek(); } catch (err) { label.textContent = err.message; sheet.replaceChildren(); return; }
      const all = Array.from({ length: tab.pageCount }, (_, i) => i + 1);
      const keep = pages[idx];
      pages = opts.pages?.length ? opts.pages : all;
      idx = Math.max(0, pages.indexOf(keep));
      draw();
    }, 120);
  }

  async function draw() {
    const my = ++token;
    const n = pages[idx];
    prev.disabled = idx <= 0;
    next.disabled = idx >= pages.length - 1;
    label.textContent = pages.length ? `Ark ${idx + 1} av ${pages.length} (side ${n})` : 'Ingen sider';
    if (!n) return;
    const [pw, ph] = PAPER_MM[opts.pageSize] || PAPER_MM.A4;
    const page = await tab.doc.getPage(n);
    const vp1 = page.getViewport({ scale: 1 });
    let wMm = vp1.width * PT_TO_MM, hMm = vp1.height * PT_TO_MM;
    let rot = 0;
    if (opts.autoRotate && (wMm > hMm) !== (pw > ph)) { rot = 90; [wMm, hMm] = [hMm, wMm]; }
    const availW = pw - 2 * MARGIN_MM, availH = ph - 2 * MARGIN_MM;
    let f = 1;
    if (opts.fit === 'fit') f = Math.min(availW / wMm, availH / hMm);
    else if (opts.fit === 'shrink') f = Math.min(1, availW / wMm, availH / hMm);
    // Arket får fast høyde i dialogen; regn mm → px.
    const sheetH = 330, pxPerMm = sheetH / ph;
    const canvas = await renderPageToCanvas(page, {
      scale: (wMm * f * pxPerMm * devicePixelRatio) / (rot ? vp1.height : vp1.width),
      rotation: (page.rotate + rot) % 360, intent: 'print', annotationMode: pdfjsLib.AnnotationMode.ENABLE_STORAGE,
    });
    if (my !== token) return;
    Object.assign(canvas.style, { width: `${wMm * f * pxPerMm}px`, height: `${hMm * f * pxPerMm}px`, filter: opts.color ? '' : 'grayscale(1)' });
    Object.assign(sheet.style, { width: `${pw * pxPerMm}px`, height: `${sheetH}px` });
    sheet.style.setProperty('--margin', `${MARGIN_MM * pxPerMm}px`);
    sheet.title = `${opts.pageSize}, ${rot ? 'rotert, ' : ''}${Math.round(f * 100)} %`;
    sheet.replaceChildren(canvas, el('div', { class: 'pv-margin' }));
  }

  return { node, update };
}

// ---------- Masseutskrift ----------
export async function openBatchPrint(app) {
  const files = []; // { name, path?, tab?, status }
  const m = modal({ title: 'Masseutskrift', wide: true });
  const list = el('div', { class: 'file-list' });
  const form = await printerForm(app);
  const count = el('span', { class: 'muted' });
  let running = false;
  let stop = false;

  const addPaths = (paths) => {
    for (const p of paths) {
      if (!/\.pdf$/i.test(p)) continue;
      if (files.some((f) => f.path && f.path.toLowerCase() === p.toLowerCase())) continue;
      files.push({ name: basename(p), path: p, status: '' });
    }
    render();
  };

  let dragIdx = null;
  function render() {
    list.replaceChildren();
    if (!files.length) list.append(el('div', { class: 'file-list-empty' }, 'Legg til filer, eller dra PDF-er hit fra Utforsker.'));
    files.forEach((f, i) => {
      const row = el('div', { class: `file-row status-${f.state || 'none'}`, draggable: running ? 'false' : 'true' },
        el('span', { class: 'drag-handle', html: icon('grip', 16) }),
        el('span', { class: 'file-idx' }, `${i + 1}.`),
        el('span', { class: 'file-name', title: f.path || f.name }, f.name),
        el('span', { class: 'file-status' }, f.status),
        el('button', { class: 'icon-btn', title: 'Fjern', disabled: running, onclick: () => { files.splice(i, 1); render(); }, html: icon('x', 16) }));
      row.addEventListener('dragstart', (e) => { dragIdx = i; e.dataTransfer.setData('text/x-row', '1'); });
      row.addEventListener('dragover', (e) => { if (dragIdx != null) { e.preventDefault(); row.classList.add('drop-target'); } });
      row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
      row.addEventListener('drop', (e) => {
        if (dragIdx == null) return;
        e.preventDefault(); e.stopPropagation();
        const [x] = files.splice(dragIdx, 1);
        files.splice(i, 0, x);
        dragIdx = null;
        render();
      });
      list.append(row);
    });
    count.textContent = files.length ? `${files.length} filer i køen` : '';
  }
  list.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  list.addEventListener('drop', (e) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault(); e.stopPropagation();
    addPaths([...e.dataTransfer.files].map((f) => window.api.pathForFile(f)));
  });

  m.body.append(
    el('div', { class: 'row-actions' },
      button('Legg til filer …', async () => addPaths(await window.api.openDialog())),
      app.tabs.length ? button('Legg til åpne faner', () => {
        for (const t of app.tabs) if (!files.some((f) => f.tab === t || (t.path && f.path === t.path))) files.push({ name: t.name, tab: t, path: t.path, status: '' });
        render();
      }) : null,
      button('Tøm listen', () => { if (!running) { files.length = 0; render(); } })),
    list,
    el('h3', { class: 'section-title' }, 'Skriverinnstillinger'),
    form.node);
  const startBtn = button('Skriv ut alle', start, { primary: true });
  const closeBtn = button('Lukk', () => { if (running) { stop = true; } else m.close(); });
  m.footer.append(count, el('span', { class: 'tb-spacer' }), closeBtn, startBtn);
  render();

  async function start() {
    if (!files.length) { toast('Legg til minst én fil', { type: 'error' }); return; }
    let options;
    try { options = form.read(); } catch (err) { toast(err.message, { type: 'error' }); return; }
    running = true; stop = false;
    startBtn.disabled = true;
    closeBtn.textContent = 'Stopp';
    for (const f of files) { f.state = 'queued'; f.status = 'I kø'; }
    render();
    let ok = 0, fail = 0;
    if (isWeb()) {
      // Nettleseren kan bare åpne én utskriftsdialog om gangen: slå filene sammen til én jobb.
      const merged = await PDFDocument.create();
      for (const f of files) {
        if (stop) break;
        f.state = 'busy'; f.status = 'Legger til …'; render();
        try {
          const data = f.tab && app.tabs.includes(f.tab) ? await f.tab.getBytes() : await window.api.readFile(f.path);
          const src = await PDFDocument.load(data, { ignoreEncryption: true });
          for (const pg of await merged.copyPages(src, src.getPageIndices())) merged.addPage(pg);
          f.state = 'ok'; f.status = 'Med i utskriften'; ok++;
        } catch (err) {
          f.state = 'error'; f.status = `Feil: ${err.message}`; fail++;
        }
        render();
      }
      if (ok && !stop) {
        const r = await window.api.printJob({ data: await merged.save(), name: 'Masseutskrift', options });
        if (!r.ok) toast(`Utskrift feilet: ${r.error}`, { type: 'error', timeout: 9000 });
      }
      running = false;
      startBtn.disabled = false;
      closeBtn.textContent = 'Lukk';
      render();
      if (fail) toast(`${fail} fil${fail === 1 ? '' : 'er'} kunne ikke tas med`, { type: 'error', timeout: 8000 });
      return;
    }
    for (const f of files) {
      if (stop) { f.status = 'Stoppet'; f.state = 'none'; continue; }
      f.state = 'busy'; f.status = 'Skriver ut …'; render();
      try {
        const data = f.tab && app.tabs.includes(f.tab) ? await f.tab.getBytes() : await window.api.readFile(f.path);
        const r = await window.api.printJob({ data, name: f.name, options });
        if (!r.ok) throw new Error(r.error);
        f.state = 'ok'; f.status = 'Sendt'; ok++;
      } catch (err) {
        f.state = 'error'; f.status = `Feil: ${err.message}`; fail++;
      }
      render();
    }
    running = false;
    startBtn.disabled = false;
    closeBtn.textContent = 'Lukk';
    render();
    toast(`Masseutskrift: ${ok} sendt${fail ? `, ${fail} feilet` : ''}${stop ? ' (stoppet)' : ''}`, { type: fail ? 'error' : 'success', timeout: 8000 });
  }
}
