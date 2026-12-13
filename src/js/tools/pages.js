// Sideverktøy: organiser (flytt/roter/slett/sett inn), slå sammen, del opp, trekk ut.
import { PDFDocument, PDFName, PDFNumber, PDFHexString, PDFArray, degrees } from 'pdf-lib';
import { loadPdf, renderPageToCanvas, destroyPdf } from '../pdfjs.js';
import {
  el, modal, button, field, toast, icon, progressDialog, parseRanges, parseRangeGroups,
  basename, dirname, stripPdf, joinPath, safeFileName,
} from '../ui.js';

// ---------- Felles ----------
// Samme bytes, men uten kryptering (til verktøy som også viser sidene med pdf.js).
export async function plainBytes(bytes, name, password) {
  const lib = await loadLib(bytes, name, password);
  return lib.unlockedBytes || bytes;
}

// Krypterte (låste) PDF-er låses opp med MuPDF først; resultatet lagres uten kryptering.
export async function loadLib(bytes, name = 'dokumentet', password = null) {
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (err) {
    if (!/encrypt/i.test(err.message)) throw err;
    let open;
    try { open = await window.api.pdfTool('unlock', bytes, { password: password || undefined }); } catch {
      throw new Error(`«${name}» er passordbeskyttet. Åpne filen med passordet først.`);
    }
    const doc = await PDFDocument.load(open, { updateMetadata: false });
    doc.unlockedBytes = open;
    return doc;
  }
}

function showError(err) {
  console.error(err);
  toast(err.message || String(err), { type: 'error', timeout: 9000 });
}

// Legg til en flat bokmerkeliste (outline) i et pdf-lib-dokument.
export function addOutline(doc, entries) {
  if (!entries.length) return;
  const ctx = doc.context;
  const pages = doc.getPages();
  const outlineRef = ctx.nextRef();
  const refs = entries.map(() => ctx.nextRef());
  entries.forEach((e, i) => {
    const page = pages[e.pageIndex];
    const dict = ctx.obj({});
    dict.set(PDFName.of('Title'), PDFHexString.fromText(e.title));
    dict.set(PDFName.of('Parent'), outlineRef);
    if (i > 0) dict.set(PDFName.of('Prev'), refs[i - 1]);
    if (i < refs.length - 1) dict.set(PDFName.of('Next'), refs[i + 1]);
    const dest = PDFArray.withContext(ctx);
    dest.push(page.ref);
    dest.push(PDFName.of('Fit'));
    dict.set(PDFName.of('Dest'), dest);
    ctx.assign(refs[i], dict);
  });
  const outline = ctx.obj({});
  outline.set(PDFName.of('Type'), PDFName.of('Outlines'));
  outline.set(PDFName.of('First'), refs[0]);
  outline.set(PDFName.of('Last'), refs[refs.length - 1]);
  outline.set(PDFName.of('Count'), PDFNumber.of(refs.length));
  ctx.assign(outlineRef, outline);
  doc.catalog.set(PDFName.of('Outlines'), outlineRef);
  doc.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'));
}

async function copyRange(src, pageIndexes, { title } = {}) {
  const out = await PDFDocument.create();
  const pages = await out.copyPages(src, pageIndexes);
  for (const p of pages) out.addPage(p);
  if (title) out.setTitle(title);
  const a = src.getAuthor(); if (a) out.setAuthor(a);
  out.setProducer('PDF-leser');
  return out;
}

// Finn sideindeks (0-basert) for et bokmerke fra pdf.js.
async function outlinePageIndex(doc, item) {
  try {
    let dest = item.dest;
    if (typeof dest === 'string') dest = await doc.getDestination(dest);
    if (!Array.isArray(dest)) return null;
    const ref = dest[0];
    if (typeof ref === 'number') return ref;
    return await doc.getPageIndex(ref);
  } catch { return null; }
}

// ---------- Organiser sider ----------
export async function openOrganizer(app, tab) {
  let bytes;
  try { bytes = await plainBytes(await tab.getBytes(), tab.name, tab.password); } catch (err) { return showError(err); }

  // Kilder: 0 = dette dokumentet, flere kommer fra «Sett inn fra fil».
  const sources = [{ name: tab.name, bytes, pdf: await loadPdf(bytes).promise }];
  let items = [];
  let keySeq = 0;
  for (let i = 0; i < sources[0].pdf.numPages; i++) items.push({ key: ++keySeq, src: 0, index: i, rot: 0 });
  const selected = new Set();
  let anchor = null;
  let thumbWidth = app.settings.organizerThumb || 150;
  let changed = false;

  let confirmedDiscard = false;
  const m = modal({ title: `Organiser sider – ${tab.name}`, className: 'organizer', onClose: (v) => {
    if (v === 'apply' || !changed || confirmedDiscard) { cleanup(); return true; }
    window.api.confirm({ message: 'Forkaste endringene i sideoppsettet?', buttons: ['Forkast', 'Fortsett å redigere'] })
      .then((r) => { if (r === 0) { confirmedDiscard = true; m.close(null); } });
    return false;
  } });
  const grid = el('div', { class: 'org-grid' });
  const info = el('span', { class: 'org-info' });
  const sizeInput = el('input', { type: 'range', min: 90, max: 320, value: thumbWidth, title: 'Miniatyrstørrelse' });
  sizeInput.addEventListener('input', () => { thumbWidth = +sizeInput.value; grid.style.setProperty('--org-w', `${thumbWidth}px`); });
  sizeInput.addEventListener('change', () => app.set('organizerThumb', thumbWidth));
  grid.style.setProperty('--org-w', `${thumbWidth}px`);

  const tbtn = (ic, label, fn, needsSel = true) => el('button', { class: `btn btn-tool ${needsSel ? 'needs-sel' : ''}`, title: label, onclick: fn, html: icon(ic, 16) + `<span>${label}</span>` });
  const bar = el('div', { class: 'org-bar' },
    tbtn('rotateCcw', 'Roter venstre', () => rotateSel(-90)),
    tbtn('rotateCw', 'Roter høyre', () => rotateSel(90)),
    tbtn('copy', 'Dupliser', duplicateSel),
    tbtn('trash', 'Slett', deleteSel),
    el('span', { class: 'tb-sep' }),
    tbtn('plus', 'Sett inn fra fil …', insertFromFile, false),
    tbtn('file', 'Sett inn tom side', insertBlank, false),
    tbtn('split', 'Lagre valgte som ny fil …', extractSel),
    el('span', { class: 'tb-spacer' }),
    tbtn('grid', 'Merk alle', () => { items.forEach((it) => selected.add(it.key)); render(); }, false),
    el('label', { class: 'org-size', title: 'Miniatyrstørrelse' }, el('span', { html: icon('image', 14) }), sizeInput));
  m.body.append(bar, grid);
  m.footer.append(info, el('span', { class: 'tb-spacer' }),
    button('Avbryt', () => m.close(null)),
    button('Bruk endringer', apply, { primary: true }));

  const observer = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) drawThumb(e.target);
  }, { root: grid, rootMargin: '300px' });
  const thumbCache = new Map();
  function cleanup() { observer.disconnect(); for (const s of sources) destroyPdf(s.pdf); }

  async function drawThumb(card) {
    const it = items.find((x) => x.key === +card.dataset.key);
    if (!it || card.dataset.drawn) return;
    card.dataset.drawn = '1';
    const cacheKey = `${it.src}:${it.index}`;
    let url = thumbCache.get(cacheKey);
    if (!url) {
      const page = await sources[it.src].pdf.getPage(it.index + 1);
      const vp = page.getViewport({ scale: 1 });
      const canvas = await renderPageToCanvas(page, { scale: 320 / Math.max(vp.width, vp.height) * 1.5 });
      url = canvas.toDataURL('image/jpeg', 0.85);
      thumbCache.set(cacheKey, url);
    }
    const img = card.querySelector('img');
    img.src = url;
  }

  function render() {
    observer.disconnect();
    grid.replaceChildren();
    items.forEach((it, i) => {
      const card = el('div', {
        class: `org-card ${selected.has(it.key) ? 'selected' : ''}`, 'data-key': it.key, draggable: 'true',
        title: it.src ? `Fra ${sources[it.src].name}, side ${it.index + 1}` : `Opprinnelig side ${it.index + 1}`,
      },
      el('div', { class: 'org-thumb' }, el('img', { alt: '', style: { transform: `rotate(${it.rot}deg)` } })),
      el('div', { class: 'org-label' }, el('span', {}, String(i + 1)), it.src ? el('span', { class: 'org-src' }, stripPdf(sources[it.src].name)) : null, it.rot ? el('span', { class: 'org-rot' }, `${it.rot}°`) : null));
      card.addEventListener('click', (e) => onSelect(e, it, i));
      card.addEventListener('dblclick', () => { tab.viewer.currentPageNumber = it.src === 0 ? it.index + 1 : 1; });
      card.addEventListener('dragstart', (e) => {
        if (!selected.has(it.key)) { selected.clear(); selected.add(it.key); markSel(); }
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/x-org', '1');
      });
      card.addEventListener('dragover', (e) => {
        if (!e.dataTransfer.types.includes('text/x-org')) return;
        e.preventDefault();
        const r = card.getBoundingClientRect();
        const after = e.clientX > r.left + r.width / 2;
        clearDropMarks();
        card.classList.add(after ? 'drop-after' : 'drop-before');
      });
      card.addEventListener('drop', (e) => {
        if (!e.dataTransfer.types.includes('text/x-org')) return;
        e.preventDefault(); e.stopPropagation();
        const after = card.classList.contains('drop-after');
        clearDropMarks();
        moveSelected(it.key, after);
      });
      grid.append(card);
      observer.observe(card);
    });
    updateInfo();
  }
  function clearDropMarks() { for (const c of grid.querySelectorAll('.drop-before, .drop-after')) c.classList.remove('drop-before', 'drop-after'); }
  grid.addEventListener('dragleave', (e) => { if (!grid.contains(e.relatedTarget)) clearDropMarks(); });

  function markSel() {
    for (const c of grid.children) c.classList.toggle('selected', selected.has(+c.dataset.key));
    updateInfo();
  }
  function updateInfo() {
    info.textContent = `${items.length} sider${selected.size ? ` · ${selected.size} valgt` : ''}${changed ? ' · endret' : ''}`;
    for (const b of bar.querySelectorAll('.needs-sel')) b.disabled = selected.size === 0;
  }
  function onSelect(e, it, i) {
    if (e.shiftKey && anchor != null) {
      const a = items.findIndex((x) => x.key === anchor);
      if (!e.ctrlKey) selected.clear();
      for (let j = Math.min(a, i); j <= Math.max(a, i); j++) selected.add(items[j].key);
    } else if (e.ctrlKey) {
      selected.has(it.key) ? selected.delete(it.key) : selected.add(it.key);
      anchor = it.key;
    } else {
      selected.clear(); selected.add(it.key); anchor = it.key;
    }
    markSel();
  }
  function touch() { changed = true; render(); }
  function moveSelected(targetKey, after) {
    if (selected.has(targetKey)) return;
    const moving = items.filter((x) => selected.has(x.key));
    const rest = items.filter((x) => !selected.has(x.key));
    let at = rest.findIndex((x) => x.key === targetKey) + (after ? 1 : 0);
    rest.splice(at, 0, ...moving);
    items = rest;
    touch();
  }
  function rotateSel(d) {
    for (const it of items) if (selected.has(it.key)) it.rot = ((it.rot + d) % 360 + 360) % 360;
    touch();
  }
  function deleteSel() {
    if (selected.size === items.length) { toast('Dokumentet må ha minst én side', { type: 'error' }); return; }
    items = items.filter((x) => !selected.has(x.key));
    selected.clear();
    touch();
  }
  function duplicateSel() {
    const out = [];
    for (const it of items) {
      out.push(it);
      if (selected.has(it.key)) out.push({ ...it, key: ++keySeq });
    }
    items = out;
    touch();
  }
  function insertIndex() {
    const idxs = items.map((x, i) => (selected.has(x.key) ? i : -1)).filter((i) => i >= 0);
    return idxs.length ? Math.max(...idxs) + 1 : items.length;
  }
  async function insertFromFile() {
    const paths = await window.api.openDialog();
    if (!paths.length) return;
    let at = insertIndex();
    for (const p of paths) {
      try {
        const b = await window.api.readFile(p);
        await loadLib(b, basename(p));
        const pdf = await loadPdf(b).promise;
        sources.push({ name: basename(p), bytes: b, pdf });
        const srcId = sources.length - 1;
        const added = [];
        for (let i = 0; i < pdf.numPages; i++) added.push({ key: ++keySeq, src: srcId, index: i, rot: 0 });
        items.splice(at, 0, ...added);
        at += added.length;
      } catch (err) { showError(err); }
    }
    touch();
  }
  async function insertBlank() {
    // En tom side på størrelse med første side i dokumentet.
    if (!sources.blank) {
      const first = await sources[0].pdf.getPage(1);
      const [x0, y0, x1, y1] = first.view;
      const d = await PDFDocument.create();
      d.addPage([x1 - x0, y1 - y0]);
      const b = await d.save();
      sources.push({ name: 'Tom side', bytes: b, pdf: await loadPdf(b).promise });
      sources.blank = sources.length - 1;
    }
    items.splice(insertIndex(), 0, { key: ++keySeq, src: sources.blank, index: 0, rot: 0 });
    touch();
  }

  async function build(list) {
    const libs = [];
    for (const s of sources) libs.push(await loadLib(s.bytes, s.name));
    // Gjenbruk originaldokumentet for å beholde metadata, skjemaer og bokmerker der det går.
    const out = libs[0];
    const original = out.getPages();
    const used = new Set();
    const newPages = [];
    for (const it of list) {
      let page;
      if (it.src === 0 && !used.has(it.index)) {
        page = original[it.index];
        used.add(it.index);
      } else {
        [page] = await out.copyPages(libs[it.src], [it.index]);
      }
      newPages.push({ page, rot: it.rot });
    }
    for (let i = out.getPageCount() - 1; i >= 0; i--) out.removePage(i);
    for (const { page, rot } of newPages) {
      if (rot) page.setRotation(degrees((page.getRotation().angle + rot) % 360));
      out.addPage(page);
    }
    pruneOutline(out);
    return out.save();
  }

  async function apply() {
    if (!changed) { m.close('apply'); return; }
    try {
      const result = await build(items);
      await tab.replaceBytes(result);
      m.close('apply');
      toast('Sidene er endret. Husk å lagre.', { type: 'success' });
    } catch (err) { showError(err); }
  }

  async function extractSel() {
    const list = items.filter((x) => selected.has(x.key));
    const target = await window.api.saveDialog(joinPath(tab.path ? dirname(tab.path) : '', `${stripPdf(tab.name)} - utdrag.pdf`));
    if (!target) return;
    try {
      const libs = [];
      for (const s of sources) libs.push(await loadLib(s.bytes, s.name));
      const out = await PDFDocument.create();
      for (const it of list) {
        const [p] = await out.copyPages(libs[it.src], [it.index]);
        if (it.rot) p.setRotation(degrees((p.getRotation().angle + it.rot) % 360));
        out.addPage(p);
      }
      await window.api.writeFile(target, await out.save());
      toast(`Lagret ${basename(target)}`, { type: 'success', action: { label: 'Åpne', run: () => app.openPaths([target]) } });
    } catch (err) { showError(err); }
  }

  // Tastatur i rutenettet.
  m.root.addEventListener('keydown', (e) => {
    if (e.target.closest('input')) return;
    if (e.key === 'Delete' && selected.size) { e.preventDefault(); deleteSel(); }
    if (e.ctrlKey && e.key.toLowerCase() === 'a') { e.preventDefault(); items.forEach((it) => selected.add(it.key)); markSel(); }
    if (e.ctrlKey && e.key.toLowerCase() === 'r') { e.preventDefault(); rotateSel(e.shiftKey ? -90 : 90); }
  });
  m.root.tabIndex = -1;
  m.root.focus();
  render();
}

// ---------- Slå sammen ----------
export async function openMerge(app) {
  const files = []; // { name, path?, bytes, pages, range }
  const m = modal({ title: 'Slå sammen PDF-er', wide: true });
  const list = el('div', { class: 'file-list' });
  const empty = el('div', { class: 'file-list-empty' }, 'Legg til filer, eller dra PDF-er hit. Dra radene for å endre rekkefølgen.');
  const bookmarks = el('input', { type: 'checkbox', checked: true });
  const openAfter = el('input', { type: 'checkbox', checked: true });

  async function addPath(p) {
    try {
      const bytes = await window.api.readFile(p);
      const lib = await loadLib(bytes, basename(p));
      files.push({ name: basename(p), path: p, bytes, pages: lib.getPageCount(), range: '' });
    } catch (err) { showError(err); }
  }
  async function addTab(t) {
    try {
      const lib = await loadLib(await t.getBytes(), t.name, t.password);
      const bytes = lib.unlockedBytes || await t.getBytes();
      files.push({ name: t.name, path: t.path, bytes, pages: lib.getPageCount(), range: '' });
    } catch (err) { showError(err); }
  }

  let dragIdx = null;
  function render() {
    list.replaceChildren();
    if (!files.length) list.append(empty);
    files.forEach((f, i) => {
      const range = el('input', { type: 'text', value: f.range, placeholder: `alle (1–${f.pages})`, class: 'range-input', title: 'Sider, f.eks. 1-3, 5' });
      range.addEventListener('input', () => { f.range = range.value; });
      const row = el('div', { class: 'file-row', draggable: 'true' },
        el('span', { class: 'drag-handle', html: icon('grip', 16) }),
        el('span', { class: 'file-idx' }, `${i + 1}.`),
        el('span', { class: 'file-name', title: f.path || f.name }, f.name),
        el('span', { class: 'file-pages' }, `${f.pages} s.`),
        range,
        el('button', { class: 'icon-btn', title: 'Fjern', onclick: () => { files.splice(i, 1); render(); }, html: icon('x', 16) }));
      row.addEventListener('dragstart', (e) => { dragIdx = i; e.dataTransfer.setData('text/x-row', '1'); });
      row.addEventListener('dragover', (e) => { if (dragIdx != null) { e.preventDefault(); row.classList.add('drop-target'); } });
      row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
      row.addEventListener('drop', (e) => {
        if (dragIdx == null) return;
        e.preventDefault(); e.stopPropagation();
        const [f2] = files.splice(dragIdx, 1);
        files.splice(i, 0, f2);
        dragIdx = null;
        render();
      });
      list.append(row);
    });
    total.textContent = files.length ? `${files.length} filer` : '';
  }
  // Slipp filer fra Utforsker rett i listen.
  list.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  list.addEventListener('drop', async (e) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault(); e.stopPropagation();
    for (const f of e.dataTransfer.files) { const p = window.api.pathForFile(f); if (/\.pdf$/i.test(p)) await addPath(p); }
    render();
  });

  const total = el('span', { class: 'muted' });
  m.body.append(
    el('div', { class: 'row-actions' },
      button('Legg til filer …', async () => { for (const p of await window.api.openDialog()) await addPath(p); render(); }),
      app.tabs.length ? button('Legg til åpne faner', async () => { for (const t of app.tabs) await addTab(t); render(); }) : null),
    list,
    el('label', { class: 'check' }, bookmarks, 'Lag bokmerke for hver fil'),
    el('label', { class: 'check' }, openAfter, 'Åpne resultatet etterpå'));
  m.footer.append(total, el('span', { class: 'tb-spacer' }), button('Avbryt', () => m.close()), button('Slå sammen …', run, { primary: true }));
  render();

  async function run() {
    if (files.length < 1) { toast('Legg til minst én fil', { type: 'error' }); return; }
    let plans;
    try {
      plans = files.map((f) => ({ f, pages: f.range.trim() ? parseRanges(f.range, f.pages) : null }));
    } catch (err) { return showError(err); }
    const first = files[0];
    const target = await window.api.saveDialog(joinPath(first.path ? dirname(first.path) : '', 'Sammenslått.pdf'));
    if (!target) return;
    const prog = progressDialog('Slår sammen');
    try {
      const out = await PDFDocument.create();
      const marks = [];
      for (let i = 0; i < plans.length; i++) {
        if (prog.cancelled) throw new Error('Avbrutt');
        const { f, pages } = plans[i];
        prog.set(`Legger til ${f.name} …`, i / plans.length);
        const src = await loadLib(f.bytes, f.name);
        const idx = pages ? pages.map((n) => n - 1) : src.getPageIndices();
        marks.push({ title: stripPdf(f.name), pageIndex: out.getPageCount() });
        const copied = await out.copyPages(src, idx);
        for (const p of copied) out.addPage(p);
      }
      if (bookmarks.checked) addOutline(out, marks);
      out.setTitle(stripPdf(basename(target)));
      out.setProducer('PDF-leser');
      prog.set('Skriver fil …', 1);
      await window.api.writeFile(target, await out.save());
      prog.done();
      m.close();
      toast(`Lagret ${basename(target)} (${out.getPageCount()} sider)`, { type: 'success' });
      if (openAfter.checked) app.openPaths([target]);
    } catch (err) {
      prog.done();
      if (err.message !== 'Avbrutt') showError(err);
    }
  }
}

// ---------- Del opp ----------
export async function openSplit(app, tab) {
  const total = tab.pageCount;
  const m = modal({ title: `Del opp – ${tab.name}` });
  const mode = (value, label, extra) => {
    const r = el('input', { type: 'radio', name: 'split-mode', value, checked: value === 'each' });
    r.addEventListener('change', updatePreview);
    return el('label', { class: 'radio' }, r, el('span', {}, label), extra || null);
  };
  const everyN = el('input', { type: 'number', min: 1, max: total, value: Math.min(2, total), class: 'num-input' });
  const ranges = el('input', { type: 'text', placeholder: `f.eks. 1-3, 4-10, 11-${total}`, class: 'range-input wide' });
  everyN.addEventListener('input', updatePreview);
  ranges.addEventListener('input', updatePreview);
  everyN.addEventListener('focus', () => { m.body.querySelector('input[value=n]').checked = true; updatePreview(); });
  ranges.addEventListener('focus', () => { m.body.querySelector('input[value=ranges]').checked = true; updatePreview(); });

  // Bokmerker på øverste nivå → startsider.
  const marks = [];
  if (tab.outline?.length) {
    for (const item of tab.outline) {
      const idx = await outlinePageIndex(tab.doc, item);
      if (idx != null) marks.push({ title: item.title, start: idx });
    }
    marks.sort((a, b) => a.start - b.start);
  }

  // Nettversjonen: filene lastes ned, med mindre brukeren velger en mappe (Chrome/Edge).
  const startDir = window.api.isWeb ? window.api.defaultFolder() : (tab.path ? dirname(tab.path) : '');
  const folder = el('input', { type: 'text', value: startDir, class: 'wide', placeholder: 'Velg mappe', readOnly: !!window.api.isWeb });
  const pattern = el('input', { type: 'text', value: `${stripPdf(tab.name)} - del {n}`, class: 'wide' });
  const preview = el('p', { class: 'muted preview' });

  m.body.append(
    el('div', { class: 'radio-group' },
      mode('each', `Hver side som egen fil (${total} filer)`),
      mode('n', 'Hver', el('span', { class: 'inline' }, everyN, ' sider')),
      mode('ranges', 'Etter intervaller:', ranges),
      marks.length ? mode('bookmarks', `Etter bokmerker (${marks.length} kapitler)`) : null),
    // Nettlesere uten mappevelger (Firefox, Safari) laster ned filene; da gir «Bla gjennom» ingen mening.
    window.api.isWeb && !window.showDirectoryPicker
      ? field('Mappe', folder, 'Filene lastes ned til nedlastingsmappen.')
      : field('Mappe', el('div', { class: 'input-with-btn' }, folder, button('Bla gjennom …', async () => { const d = await window.api.folderDialog('Velg mappe for filene'); if (d) folder.value = d; }))),
    field('Filnavn', pattern, '{n} = delnummer, {fra}/{til} = sidetall, {tittel} = bokmerke'),
    preview);
  m.footer.append(button('Avbryt', () => m.close()), button('Del opp', run, { primary: true }));

  function groups() {
    const v = m.body.querySelector('input[name=split-mode]:checked').value;
    if (v === 'each') return Array.from({ length: total }, (_, i) => ({ from: i + 1, to: i + 1 }));
    if (v === 'n') {
      const n = Math.max(1, parseInt(everyN.value, 10) || 1);
      const g = [];
      for (let i = 1; i <= total; i += n) g.push({ from: i, to: Math.min(total, i + n - 1) });
      return g;
    }
    if (v === 'ranges') return parseRangeGroups(ranges.value, total).map(([from, to]) => ({ from, to }));
    return marks.map((mk, i) => ({ from: mk.start + 1, to: i + 1 < marks.length ? marks[i + 1].start : total, title: mk.title }))
      .filter((g) => g.to >= g.from);
  }
  function updatePreview() {
    try {
      const g = groups();
      preview.textContent = `Gir ${g.length} filer: ${g.slice(0, 4).map((x) => x.from === x.to ? `s. ${x.from}` : `s. ${x.from}–${x.to}`).join(', ')}${g.length > 4 ? ' …' : ''}`;
      preview.classList.remove('error');
    } catch (err) {
      preview.textContent = err.message;
      preview.classList.add('error');
    }
  }
  updatePreview();

  async function run() {
    let g;
    try { g = groups(); } catch (err) { return showError(err); }
    if (!folder.value) { const d = await window.api.folderDialog('Velg mappe for filene'); if (!d) return; folder.value = d; }
    const prog = progressDialog('Deler opp');
    try {
      const src = await loadLib(await tab.getBytes(), tab.name, tab.password);
      const width = String(g.length).length;
      for (let i = 0; i < g.length; i++) {
        if (prog.cancelled) break;
        const part = g[i];
        prog.set(`Lager del ${i + 1} av ${g.length} …`, i / g.length);
        const idx = [];
        for (let p = part.from; p <= part.to; p++) idx.push(p - 1);
        const name = safeFileName(pattern.value
          .replaceAll('{n}', String(i + 1).padStart(width, '0'))
          .replaceAll('{fra}', part.from).replaceAll('{til}', part.to)
          .replaceAll('{tittel}', part.title || `del ${i + 1}`));
        const out = await copyRange(src, idx, { title: part.title || name });
        await window.api.writeFile(joinPath(folder.value, `${name}.pdf`), await out.save());
      }
      prog.done();
      m.close();
      const dir = folder.value;
      toast(`Laget ${g.length} filer`, { type: 'success', timeout: 8000, action: window.api.isWeb ? undefined : { label: 'Åpne mappe', run: () => window.api.openFolder(dir) } });
    } catch (err) {
      prog.done();
      showError(err);
    }
  }
}

// ---------- Trekk ut sider ----------
export async function openExtract(app, tab) {
  const m = modal({ title: `Trekk ut sider – ${tab.name}` });
  const ranges = el('input', { type: 'text', value: String(tab.currentPage), class: 'range-input wide' });
  const separate = el('input', { type: 'checkbox' });
  const openAfter = el('input', { type: 'checkbox', checked: true });
  m.body.append(
    field('Sider', ranges, `F.eks. 1-3, 7, 10- (dokumentet har ${tab.pageCount} sider)`),
    el('label', { class: 'check' }, separate, 'Én fil per side'),
    el('label', { class: 'check' }, openAfter, 'Åpne resultatet etterpå (gjelder én fil)'));
  m.footer.append(button('Avbryt', () => m.close()), button('Trekk ut …', run, { primary: true }));
  setTimeout(() => { ranges.focus(); ranges.select(); });
  ranges.addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });

  async function run() {
    let pages;
    try { pages = parseRanges(ranges.value, tab.pageCount); } catch (err) { return showError(err); }
    try {
      const src = await loadLib(await tab.getBytes(), tab.name, tab.password);
      const base = stripPdf(tab.name);
      if (separate.checked) {
        const dir = await window.api.folderDialog('Velg mappe for sidene');
        if (!dir) return;
        for (const p of pages) {
          const out = await copyRange(src, [p - 1]);
          await window.api.writeFile(joinPath(dir, safeFileName(`${base} - side ${p}`) + '.pdf'), await out.save());
        }
        m.close();
        toast(`Lagret ${pages.length} filer`, { type: 'success', action: window.api.isWeb ? undefined : { label: 'Åpne mappe', run: () => window.api.openFolder(dir) } });
      } else {
        const target = await window.api.saveDialog(joinPath(tab.path ? dirname(tab.path) : '', `${base} - sider ${ranges.value.replace(/\s+/g, '').replace(/[,;]/g, '_')}.pdf`));
        if (!target) return;
        const out = await copyRange(src, pages.map((n) => n - 1));
        await window.api.writeFile(target, await out.save());
        m.close();
        toast(`Lagret ${basename(target)}`, { type: 'success' });
        if (openAfter.checked) app.openPaths([target]);
      }
    } catch (err) { showError(err); }
  }
}


// ---------- Bokmerker som peker på slettede sider ----------
// Fjerner bokmerker (rekursivt) hvis målsiden ikke lenger finnes i dokumentet.
export function pruneOutline(doc) {
  const ctx = doc.context;
  // Les sidetreet direkte: doc.getPages() er bufret og kan være utdatert etter removePage.
  const live = new Set();
  doc.catalog.Pages().traverse((node, ref) => { if (node.get?.(PDFName.of('Type'))?.toString() === '/Page') live.add(ref.toString()); });
  const root = ctx.lookup(doc.catalog.get(PDFName.of('Outlines')));
  if (!root) return;
  const N = (n) => PDFName.of(n);
  const targetRef = (item) => {
    let dest = item.get(N('Dest'));
    const action = ctx.lookup(item.get(N('A')));
    if (!dest && action) dest = action.get(N('D'));
    dest = ctx.lookup(dest);
    if (dest instanceof PDFArray) return dest.get(0);
    return undefined; // navngitte mål o.l.: behold
  };
  const prune = (parent) => {
    let ref = parent.get(N('First'));
    const kept = [];
    while (ref) {
      const item = ctx.lookup(ref);
      const next = item.get(N('Next'));
      prune(item);
      const t = targetRef(item);
      const dead = t && t.toString && !live.has(t.toString()) && !item.get(N('First'));
      if (!dead) kept.push(ref);
      ref = next;
    }
    if (!kept.length) { parent.delete(N('First')); parent.delete(N('Last')); parent.delete(N('Count')); return; }
    kept.forEach((r, i) => {
      const it = ctx.lookup(r);
      if (i > 0) it.set(N('Prev'), kept[i - 1]); else it.delete(N('Prev'));
      if (i < kept.length - 1) it.set(N('Next'), kept[i + 1]); else it.delete(N('Next'));
    });
    parent.set(N('First'), kept[0]);
    parent.set(N('Last'), kept[kept.length - 1]);
    const c = parent.get(N('Count'));
    if (c) parent.set(N('Count'), PDFNumber.of(Math.sign(c.asNumber() || 1) * kept.length));
  };
  prune(root);
}

// ---------- Raske sideoperasjoner (fra miniatyrene) ----------
export async function pageOp(app, tab, op, n, target) {
  try {
    const doc = await loadLib(await tab.getBytes(), tab.name, tab.password);
    const page = doc.getPage(n - 1);
    if (op === 'rotate-cw' || op === 'rotate-ccw') {
      page.setRotation(degrees((page.getRotation().angle + (op === 'rotate-cw' ? 90 : 270)) % 360));
    } else if (op === 'delete') {
      if (doc.getPageCount() === 1) throw new Error('Dokumentet må ha minst én side.');
      doc.removePage(n - 1);
      pruneOutline(doc);
    } else if (op === 'move') {
      // target = ny plassering (0-basert) i den ferdige rekkefølgen.
      if (target === n - 1) return;
      doc.removePage(n - 1);
      doc.insertPage(target, page);
    } else if (op === 'blank-after') {
      const { width, height } = page.getSize();
      doc.insertPage(n, [width, height]);
    } else if (op === 'duplicate') {
      const [copy] = await doc.copyPages(doc, [n - 1]);
      doc.insertPage(n, copy);
    } else if (op === 'extract') {
      const target = await window.api.saveDialog(joinPath(tab.path ? dirname(tab.path) : '', `${stripPdf(tab.name)} - side ${n}.pdf`));
      if (!target) return;
      const out = await copyRange(doc, [n - 1]);
      await window.api.writeFile(target, await out.save());
      toast(`Lagret ${basename(target)}`, { type: 'success', action: { label: 'Åpne', run: () => app.openPaths([target]) } });
      return;
    }
    await tab.replaceBytes(await doc.save());
    if (op === 'delete' && n > tab.pageCount) tab.viewer.currentPageNumber = tab.pageCount;
    if (op === 'move') { tab.viewer.currentPageNumber = target + 1; tab.markCurrentThumb(target + 1); }
  } catch (err) { showError(err); }
}

// ---------- Stryk over / understrek / fjern merknad ----------
// `lines` er per side: { pageIndex, boxes: [{ quad: [x1..y4], rect, a: [x,y], b: [x,y], width }] }
export async function addTextMarkup(tab, kind, lines, color = [0.85, 0.1, 0.1]) {
  try {
    const doc = await loadLib(await tab.getBytes(), tab.name, tab.password);
    const ctx = doc.context;
    for (const { pageIndex, boxes } of lines) {
      if (!boxes.length) continue;
      const page = doc.getPage(pageIndex);
      const xs = boxes.flatMap((b) => [b.rect[0], b.rect[2]]);
      const ys = boxes.flatMap((b) => [b.rect[1], b.rect[3]]);
      const rect = [Math.min(...xs) - 1, Math.min(...ys) - 1, Math.max(...xs) + 1, Math.max(...ys) + 1];
      const f = (v) => v.toFixed(2);
      const ops = [`${color.map(f).join(' ')} RG 1 J`];
      for (const b of boxes) ops.push(`${f(b.width)} w ${f(b.a[0])} ${f(b.a[1])} m ${f(b.b[0])} ${f(b.b[1])} l S`);
      const ap = ctx.stream(ops.join('\n'), {
        Type: 'XObject', Subtype: 'Form', BBox: rect, Resources: {},
      });
      const annot = ctx.obj({
        Type: 'Annot',
        Subtype: kind === 'strike' ? 'StrikeOut' : 'Underline',
        Rect: rect,
        QuadPoints: boxes.flatMap((b) => b.quad),
        C: color,
        F: 4,
        CA: 1,
        M: PDFHexString.fromText(pdfDateNow()),
        T: PDFHexString.fromText('PDF-leser'),
        AP: { N: ctx.register(ap) },
      });
      const ref = ctx.register(annot);
      const annots = page.node.lookup(PDFName.of('Annots'));
      if (annots instanceof PDFArray) annots.push(ref);
      else page.node.set(PDFName.of('Annots'), ctx.obj([ref]));
    }
    await tab.replaceBytes(await doc.save());
  } catch (err) { showError(err); }
}

export async function removeAnnotation(tab, pageIndex, annotId) {
  try {
    const doc = await loadLib(await tab.getBytes(), tab.name, tab.password);
    const page = doc.getPage(pageIndex);
    const annots = page.node.lookup(PDFName.of('Annots'));
    const m = String(annotId).match(/^(\d+)R(\d*)$/);
    if (!(annots instanceof PDFArray) || !m) throw new Error('Fant ikke merknaden.');
    let removed = false;
    for (let i = annots.size() - 1; i >= 0; i--) {
      const r = annots.get(i);
      if (r?.objectNumber === +m[1] && (m[2] === '' || r.generationNumber === +m[2])) {
        const a = doc.context.lookup(r);
        const popup = a?.get?.(PDFName.of('Popup'));
        annots.remove(i);
        if (popup) for (let j = annots.size() - 1; j >= 0; j--) if (annots.get(j) === popup) annots.remove(j);
        removed = true;
      }
    }
    if (!removed) throw new Error('Fant ikke merknaden.');
    await tab.replaceBytes(await doc.save());
  } catch (err) { showError(err); }
}

function pdfDateNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
