// Utskrift av ett dokument og masseutskrift av mange filer.
import { el, modal, button, field, select, toast, icon, parseRanges, basename } from '../ui.js';
import { renderPageToCanvas, pdfjsLib } from '../pdfjs.js';
import { PDFDocument } from 'pdf-lib';
import { impose, LAYOUTS, layoutLandscape } from '../imposition.js';
import { loadPdf, destroyPdf } from '../pdfjs.js';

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
  const layout = select(LAYOUTS, s.layout || '1');
  const layoutHint = el('p', { class: 'muted span2 layout-hint' });
  let duplexBeforeBooklet = null;
  const syncLayout = () => {
    const l = layout.value;
    layoutHint.hidden = l !== 'booklet';
    layoutHint.textContent = isWeb()
      ? 'Velg tosidig utskrift og «vend på kortsiden» i nettleserens utskriftsvindu. Brett arkene på midten og legg dem inni hverandre.'
      : 'Skrives ut tosidig, vendt på kortsiden. Brett arkene på midten og legg dem inni hverandre.';
    // Hefte må skrives ut tosidig med vending på kortsiden.
    if (l === 'booklet' && duplex.value !== 'shortEdge') { duplexBeforeBooklet = duplex.value; duplex.value = 'shortEdge'; }
    else if (l !== 'booklet' && duplexBeforeBooklet) { duplex.value = duplexBeforeBooklet; duplexBeforeBooklet = null; }
    fit.disabled = autoRotate.disabled = l !== '1';
  };
  layout.addEventListener('change', syncLayout);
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
  syncLayout();

  const node = el('div', { class: 'form-grid' },
    isWeb() ? el('p', { class: 'muted span2' }, 'Skriver og tosidig utskrift velger du i nettleserens utskriftsvindu, som åpnes når du trykker «Skriv ut».')
      : printers.length ? field('Skriver', printer) : el('p', { class: 'error' }, 'Fant ingen skrivere. Du kan likevel bruke Windows-dialogen.'),
    withPages ? field('Sider', el('div', { class: 'inline' }, pagesSel, range)) : null,
    field('Eksemplarer', copies),
    field('Sider per ark', layout),
    isWeb() ? null : field('Tosidig', duplex),
    field('Farge', color),
    field('Papir', paper),
    layoutHint,
    field('Skalering', fit),
    field('Kvalitet', quality),
    el('label', { class: 'check span2' }, autoRotate, 'Roter liggende sider automatisk'),
    isWeb() ? null : el('label', { class: 'check span2' }, showDialog, 'Bruk Windows sin utskriftsdialog i stedet'));

  return {
    node,
    hasPrinter: printers.length > 0,
    peekLayout: () => layout.value,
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
        layout: layout.value,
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

// Flere sider per ark / hefte: bak inn merknader, legg sidene på ark, og skriv ut arkene som de er.
export async function applyLayout(data, options, password = null) {
  if (!options.layout || options.layout === '1') return { data, options };
  const flat = await window.api.pdfTool('flatten', data, { password });
  const sheets = await impose(flat, { layout: options.layout, pages: options.pages, pageSize: options.pageSize });
  return { data: sheets, options: { ...options, pages: null, fit: 'actual', autoRotate: false, landscape: layoutLandscape(options.layout) } };
}

export async function openPrint(app, tab, { page = null } = {}) {
  const m = modal({ title: `Skriv ut – ${tab.name}`, wide: true, className: 'print-modal' });
  const form = await printerForm(app, { withPages: true, tab, page });
  const preview = printPreview(tab, form);
  m.body.append(el('div', { class: 'print-layout' }, form.node, preview.node));
  form.node.addEventListener('change', preview.update);
  form.node.addEventListener('input', preview.update);
  preview.update();
  m.closed.then(() => preview.destroy());
  const go = button('Skriv ut', run, { primary: true });
  // Arkene som PDF, f.eks. til kopimaskinen.
  const saveSheets = button('Lagre arkene som PDF …', async () => {
    let options;
    try { options = form.peek(); } catch (err) { toast(err.message, { type: 'error' }); return; }
    try {
      const { data } = await applyLayout(await tab.getBytes(), options, tab.password);
      const suffix = options.layout === 'booklet' ? 'hefte' : `${options.layout} per ark`;
      const target = await window.api.saveDialog(`${tab.name.replace(/\.pdf$/i, '')} - ${suffix}.pdf`);
      if (!target) return;
      await window.api.writeFile(target, data);
      toast(`Lagret ${basename(target)}`, { type: 'success' });
    } catch (err) { toast(`Kunne ikke lagre: ${err.message}`, { type: 'error', timeout: 8000 }); }
  });
  const syncSave = () => { saveSheets.hidden = form.peekLayout() === '1'; };
  form.node.addEventListener('change', syncSave);
  syncSave();
  m.footer.append(saveSheets, el('span', { class: 'tb-spacer' }), button('Avbryt', () => m.close()), go);
  setTimeout(() => go.focus());

  async function run() {
    let options;
    try { options = form.read(); } catch (err) { toast(err.message, { type: 'error' }); return; }
    go.disabled = true;
    go.textContent = 'Klargjør …';
    try {
      const laid = await applyLayout(await tab.getBytes(), options, tab.password);
      m.close();
      const t = toast(`Skriver ut ${tab.name} …`, { timeout: 0 });
      const r = await window.api.printJob({ data: laid.data, name: tab.name, options: laid.options });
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
// Med flere sider per ark / hefte lages arkene først, og de vises som de blir skrevet ut.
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
  let src = { doc: tab.doc, imposed: false };
  let imposedKey = null;

  function go(d) { idx = Math.max(0, Math.min(pages.length - 1, idx + d)); draw(); }

  function update() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try { opts = form.peek(); } catch (err) { label.textContent = err.message; sheet.replaceChildren(); return; }
      const my = ++token;
      if (opts.layout && opts.layout !== '1') {
        const key = `${opts.layout}|${opts.pageSize}|${opts.pages || ''}`;
        if (key !== imposedKey) {
          label.textContent = 'Lager arkene …';
          try {
            const { data } = await applyLayout(await tab.getBytes(), opts, tab.password);
            const doc = await loadPdf(data).promise;
            if (my !== token) { destroyPdf(doc); return; }
            if (src.imposed) destroyPdf(src.doc);
            src = { doc, imposed: true };
            imposedKey = key;
            idx = 0;
          } catch (err) { label.textContent = `Kunne ikke lage arkene: ${err.message}`; return; }
        }
        pages = Array.from({ length: src.doc.numPages }, (_, i) => i + 1);
      } else {
        if (src.imposed) { destroyPdf(src.doc); src = { doc: tab.doc, imposed: false }; imposedKey = null; idx = 0; }
        const all = Array.from({ length: tab.pageCount }, (_, i) => i + 1);
        const keep = pages[idx];
        pages = opts.pages?.length ? opts.pages : all;
        idx = Math.max(0, pages.indexOf(keep));
      }
      draw();
    }, 120);
  }

  async function draw() {
    const my = ++token;
    const n = pages[idx];
    prev.disabled = idx <= 0;
    next.disabled = idx >= pages.length - 1;
    const back = src.imposed && opts.layout === 'booklet' ? (idx % 2 ? ' – bakside' : ' – forside') : '';
    label.textContent = !pages.length ? 'Ingen sider' : src.imposed ? `Ark ${idx + 1} av ${pages.length}${back}` : `Ark ${idx + 1} av ${pages.length} (side ${n})`;
    if (!n) return;
    let [pw, ph] = PAPER_MM[opts.pageSize] || PAPER_MM.A4;
    if (src.imposed && layoutLandscape(opts.layout)) [pw, ph] = [ph, pw];
    const page = await src.doc.getPage(n);
    const vp1 = page.getViewport({ scale: 1 });
    let wMm = vp1.width * PT_TO_MM, hMm = vp1.height * PT_TO_MM;
    let rot = 0;
    let f = 1;
    if (!src.imposed) {
      if (opts.autoRotate && (wMm > hMm) !== (pw > ph)) { rot = 90; [wMm, hMm] = [hMm, wMm]; }
      const availW = pw - 2 * MARGIN_MM, availH = ph - 2 * MARGIN_MM;
      if (opts.fit === 'fit') f = Math.min(availW / wMm, availH / hMm);
      else if (opts.fit === 'shrink') f = Math.min(1, availW / wMm, availH / hMm);
    }
    // Arket får fast størrelse i dialogen; regn mm → px.
    const pxPerMm = Math.min(330 / ph, 290 / pw);
    const canvas = await renderPageToCanvas(page, {
      scale: (wMm * f * pxPerMm * devicePixelRatio) / (rot ? vp1.height : vp1.width),
      rotation: (page.rotate + rot) % 360, intent: 'print', annotationMode: pdfjsLib.AnnotationMode.ENABLE_STORAGE,
    });
    if (my !== token) return;
    Object.assign(canvas.style, { width: `${wMm * f * pxPerMm}px`, height: `${hMm * f * pxPerMm}px`, filter: opts.color ? '' : 'grayscale(1)' });
    Object.assign(sheet.style, { width: `${pw * pxPerMm}px`, height: `${ph * pxPerMm}px` });
    sheet.style.setProperty('--margin', `${MARGIN_MM * pxPerMm}px`);
    sheet.title = src.imposed ? `${opts.pageSize}${layoutLandscape(opts.layout) ? ', liggende' : ''}` : `${opts.pageSize}, ${rot ? 'rotert, ' : ''}${Math.round(f * 100)} %`;
    sheet.replaceChildren(canvas, el('div', { class: 'pv-margin' }));
  }

  return { node, update, destroy: () => { if (src.imposed) destroyPdf(src.doc); } };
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
          const raw = f.tab && app.tabs.includes(f.tab) ? await f.tab.getBytes() : await window.api.readFile(f.path);
          const { data } = await applyLayout(raw, options, f.tab?.password);
          const src = await PDFDocument.load(data, { ignoreEncryption: true });
          for (const pg of await merged.copyPages(src, src.getPageIndices())) merged.addPage(pg);
          f.state = 'ok'; f.status = 'Med i utskriften'; ok++;
        } catch (err) {
          f.state = 'error'; f.status = `Feil: ${err.message}`; fail++;
        }
        render();
      }
      if (ok && !stop) {
        const laid = options.layout && options.layout !== '1' ? { ...options, pages: null, fit: 'actual', autoRotate: false, landscape: layoutLandscape(options.layout) } : options;
        const r = await window.api.printJob({ data: await merged.save(), name: 'Masseutskrift', options: laid });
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
        const raw = f.tab && app.tabs.includes(f.tab) ? await f.tab.getBytes() : await window.api.readFile(f.path);
        const laid = await applyLayout(raw, options, f.tab?.password);
        const r = await window.api.printJob({ data: laid.data, name: f.name, options: laid.options });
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
