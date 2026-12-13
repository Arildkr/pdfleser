// Én åpen PDF: visning, sidepanel (miniatyrer/bokmerker/vedlegg), søk, lagring.
import {
  EventBus, PDFViewer, PDFLinkService, PDFFindController, LinkTarget, GenericL10n,
} from 'pdfjs-dist/web/pdf_viewer.mjs';
import { openPdf, renderPageToCanvas, pdfjsLib, destroyPdf } from './pdfjs.js';
import { el, basename, stripPdf, toast, icon } from './ui.js';
import { AnnotPanel } from './annot-panel.js';
import { pageOp } from './tools/pages.js';

const { AnnotationEditorType } = pdfjsLib;

export const HIGHLIGHT_COLORS = 'gul=#FFFF98,grønn=#53FFBC,blå=#80EBFF,rosa=#FFCBE6,rød=#FF4F5F';

let tabCounter = 0;
let versionSeq = 0;
let l10n = null; // felles norsk oversettelse av pdf.js-kontrollene

export class DocTab {
  constructor(app, { path = null, name, bytes }) {
    this.app = app;
    this.id = ++tabCounter;
    this.path = path;
    this.name = name || (path ? basename(path) : 'Uten navn.pdf');
    this.bytes = bytes; // Siste lagrede/innlastede versjon (uten ulagrede markeringer)
    this.password = null;
    this.structureDirty = false; // sider endret (organiser/OCR/egenskaper) men ikke lagret
    this.annotationsDirty = false;
    this.doc = null;
    this.thumbObserver = null;
    this.history = []; // tidligere versjoner (bytes) for Ctrl+Z
    this.redoStack = [];
    this.versionId = ++versionSeq;
    this.savedId = this.versionId;
  }

  get dirty() { return this.structureDirty || this.annotationsDirty; }
  get title() { return this.name; }
  get pageCount() { return this.doc?.numPages || 0; }
  get currentPage() { return this.viewer?.currentPageNumber || 1; }

  // ---------- Oppsett ----------
  buildDom() {
    this.thumbList = el('div', { class: 'thumb-list' });
    this.outlineList = el('div', { class: 'outline-list' });
    this.attachList = el('div', { class: 'attach-list' });
    this.sideTabs = el('div', { class: 'side-tabs' });
    this.annotPanel = new AnnotPanel(this);
    const resizer = el('div', { class: 'sidebar-resizer', title: 'Dra for å endre bredden' });
    resizer.addEventListener('pointerdown', (e) => this.app.startSidebarResize(e, this));
    this.sidebar = el('aside', { class: 'sidebar' }, this.sideTabs,
      el('div', { class: 'side-content' }, this.thumbList, this.outlineList, this.annotPanel.list, this.attachList), resizer);
    this.viewerEl = el('div', { class: 'pdfViewer' });
    this.container = el('div', { class: 'viewer-container', tabindex: '0' }, this.viewerEl);
    this.banner = el('div', { class: 'doc-banner', hidden: true });
    this.el = el('div', { class: 'doc-pane' }, this.sidebar, el('div', { class: 'viewer-wrap' }, this.banner, this.container));
    this.setSidePanel('thumbs');

    // Ctrl + musehjul = zoom rundt pekeren.
    this.container.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const steps = e.deltaY < 0 ? 1 : -1;
      this.viewer.updateScale({ steps, origin: [e.clientX, e.clientY], drawingDelay: 300 });
    }, { passive: false });
  }

  createViewer() {
    const eventBus = new EventBus();
    const linkService = new PDFLinkService({ eventBus, externalLinkTarget: LinkTarget.BLANK });
    const findController = new PDFFindController({ eventBus, linkService });
    l10n ||= new GenericL10n('nb-NO');
    const viewer = new PDFViewer({
      l10n,
      container: this.container,
      viewer: this.viewerEl,
      eventBus,
      linkService,
      findController,
      annotationEditorMode: AnnotationEditorType.NONE,
      annotationEditorHighlightColors: HIGHLIGHT_COLORS,
      imageResourcesPath: './pdfjs/images/',
      enableHighlightFloatingButton: false,
      enableAutoLinking: true,
    });
    linkService.setViewer(viewer);
    l10n.translate(this.container).catch(() => {});
    Object.assign(this, { eventBus, linkService, findController, viewer });

    eventBus.on('pagechanging', ({ pageNumber }) => {
      this.markCurrentThumb(pageNumber);
      this.app.onTabState(this);
    });
    eventBus.on('scalechanging', () => this.app.onTabState(this));
    eventBus.on('rotationchanging', () => { this.renderAllThumbsAgain(); this.app.onTabState(this); });
    eventBus.on('updatefindmatchescount', ({ matchesCount }) => this.app.onFindCount(this, matchesCount));
    eventBus.on('updatefindcontrolstate', ({ state, matchesCount }) => this.app.onFindState(this, state, matchesCount));
    eventBus.on('annotationeditorstateschanged', ({ details }) => this.app.onEditorState(this, details));
    eventBus.on('annotationeditormodechanged', ({ mode }) => this.app.onEditorModeChanged(this, mode));
    // pdf.js ber om verktøybytte (f.eks. «overstryk markert tekst» fra «Velg»-modus).
    eventBus.on('showannotationeditorui', ({ mode }) => { if (this === this.app.active) this.app.setTool(mode); });
    this.app.redactor.attach(this);
  }

  async load(bytes = this.bytes, { keepView = null } = {}) {
    if (!this.el) { this.buildDom(); this.createViewer(); }
    const { doc, password } = await openPdf(bytes, this.name, (n, wrong) => this.app.askPassword(n, wrong));
    const old = this.doc;
    this.doc = doc;
    this.password = password;
    this.bytes = bytes;
    this.annotationsDirty = false;
    this.redactions = []; // sidene kan ha endret seg

    this.annotPanel.watch(doc);
    doc.annotationStorage.onSetModified = () => { this.annotationsDirty = true; this.app.onDirtyChanged(this); };
    doc.annotationStorage.onResetModified = () => { this.annotationsDirty = false; this.app.onDirtyChanged(this); };

    const view = keepView || this.app.savedPosition(this.path);
    this.ready = false;
    const onInit = () => {
      this.eventBus.off('pagesinit', onInit);
      this.ready = true;
      // Skjult fane (åpnet i bakgrunnen): vent med å rulle til den vises.
      if (this.el.hidden) { this.pendingInit = applyView; return; }
      applyView();
    };
    const applyView = () => {
      this.viewer.currentScaleValue = view?.scale || this.app.settings.defaultZoom || 'auto';
      if (view?.rotation) this.viewer.pagesRotation = view.rotation;
      if (view?.page && view.page <= doc.numPages) this.viewer.currentPageNumber = view.page;
      this.app.applyViewSettings(this);
      this.app.applyToolToTab(this);
    };
    this.eventBus.on('pagesinit', onInit);
    this.viewer.setDocument(doc);
    this.linkService.setDocument(doc, null);
    await destroyPdf(old);

    const firstLoad = !old;
    doc.getFieldObjects().then((f) => {
      if (doc !== this.doc) return;
      this.hasForm = !!f && (f instanceof Map ? f.size : Object.keys(f).length) > 0; // pdf.js 6 gir et Map
      if (this.hasForm && firstLoad) toast(`«${this.name}» har et utfyllbart skjema. Klikk i feltene for å fylle det ut.`, { timeout: 5000 });
      this.app.onTabState(this);
    }).catch(() => {});
    this.buildThumbnails();
    this.buildOutline();
    this.buildAttachments();
    if (this === this.app.active) this.app.onEditorState(this, null); // ny visning: pdf.js sin angreliste er tom
    this.app.onDirtyChanged(this);
    return doc;
  }

  // Erstatt dokumentets innhold (etter organisering, OCR osv.). Markeres som ulagret.
  // Forrige versjon legges på angrestabelen (Ctrl+Z), med mindre history er false.
  async replaceBytes(bytes, { dirty = true, history = true } = {}) {
    if (history) {
      this.history.push({ bytes: await this.getBytes(), id: this.versionId });
      this.redoStack = [];
      this.trimHistory();
    }
    this.versionId = ++versionSeq;
    if (!dirty) this.savedId = this.versionId;
    const keepView = this.viewState();
    if (keepView.page > 0) keepView.page = Math.min(keepView.page, 99999);
    await this.load(bytes, { keepView });
    this.structureDirty = dirty;
    this.app.onDirtyChanged(this);
  }

  // Hold angrestabelen innenfor et rimelig minnebruk (store skannede filer).
  trimHistory() {
    let total = 0;
    for (let i = this.history.length - 1; i >= 0; i--) {
      total += this.history[i].bytes.length;
      if (this.history.length - i > 20 || (total > 300e6 && i < this.history.length - 1)) { this.history.splice(0, i + 1); break; }
    }
  }

  get canUndoStructure() { return this.history.length > 0; }
  get canRedoStructure() { return this.redoStack.length > 0; }

  async undoStructure() { return this.stepHistory(this.history, this.redoStack); }
  async redoStructure() { return this.stepHistory(this.redoStack, this.history); }
  async stepHistory(from, to) {
    const entry = from.pop();
    if (!entry) return false;
    to.push({ bytes: await this.getBytes(), id: this.versionId });
    const keepView = this.viewState();
    await this.load(entry.bytes, { keepView });
    this.versionId = entry.id;
    this.structureDirty = entry.id !== this.savedId;
    this.app.onDirtyChanged(this);
    return true;
  }

  // Varselstripe øverst i dokumentet. actions: [[tekst, handling, primær?]]
  showBanner(text, actions = []) {
    this.banner.replaceChildren(el('span', { class: 'doc-banner-icon', html: icon('info', 16) }), el('span', { class: 'doc-banner-text' }, text),
      ...actions.map(([label, run, primary]) => el('button', { class: `btn ${primary ? 'btn-primary' : ''}`, onclick: run }, label)),
      el('button', { class: 'icon-btn', title: 'Lukk', onclick: () => this.hideBanner(), html: icon('x', 14) }));
    this.banner.hidden = false;
  }
  hideBanner() { this.banner.hidden = true; }

  viewState() {
    if (!this.viewer?.pdfDocument) return {};
    return { page: this.viewer.currentPageNumber, scale: this.viewer.currentScaleValue, rotation: this.viewer.pagesRotation };
  }

  // Gir PDF-bytes med alle markeringer bakt inn. Endrer ikke dokumentet som vises.
  async getBytes() {
    if (this.annotationsDirty || this.doc.annotationStorage.size > 0) {
      return await this.doc.saveDocument();
    }
    return this.bytes.slice();
  }

  // ---------- Lagring ----------
  async save() {
    if (!this.path) return this.saveAs();
    return this.writeTo(this.path);
  }

  async saveAs() {
    const target = await window.api.saveDialog(this.path || this.name);
    if (!target) return false;
    return this.writeTo(target);
  }

  async writeTo(target) {
    try {
      const data = await this.getBytes();
      await window.api.writeFile(target, data);
      this.path = target;
      this.name = basename(target);
      this.structureDirty = false;
      // Last inn på nytt slik at markeringene nå er en del av filen.
      const pendingRedactions = this.redactions;
      await this.replaceBytes(data, { dirty: false, history: false });
      this.redactions = pendingRedactions; // sidene er de samme
      this.app.redactor.drawAll(this);
      toast(`Lagret ${this.name}`, { type: 'success' });
      return true;
    } catch (err) {
      console.error(err);
      toast(`Kunne ikke lagre: ${err.message}`, { type: 'error', timeout: 8000 });
      return false;
    }
  }

  // ---------- Sidepanel ----------
  setSidePanel(which) {
    this.sidePanel = which;
    this.sideTabs.replaceChildren(
      this.sideTabButton('thumbs', 'grid', 'Sider'),
      this.sideTabButton('outline', 'bookmark', 'Bokmerker'),
      this.sideTabButton('annots', 'note', 'Merknader'),
      this.hasAttachments ? this.sideTabButton('attach', 'file', 'Vedlegg') : '',
    );
    this.thumbList.hidden = which !== 'thumbs';
    this.outlineList.hidden = which !== 'outline';
    this.attachList.hidden = which !== 'attach';
    this.annotPanel.list.hidden = which !== 'annots';
    if (which === 'annots' && this.doc) this.annotPanel.render();
    if (which === 'thumbs') this.markCurrentThumb(this.currentPage);
  }
  sideTabButton(key, ic, label) {
    return el('button', { class: `side-tab ${this.sidePanel === key ? 'active' : ''}`, title: label, onclick: () => this.setSidePanel(key), html: icon(ic, 16) + `<span>${label}</span>` });
  }

  buildThumbnails() {
    this.thumbObserver?.disconnect();
    this.thumbList.replaceChildren();
    this.thumbs = [];
    const doc = this.doc;
    this.thumbObserver = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) this.renderThumb(+e.target.dataset.page);
    }, { root: this.thumbList, rootMargin: '400px 0px' });

    for (let i = 1; i <= doc.numPages; i++) {
      const canvasBox = el('div', { class: 'thumb-canvas' });
      const item = el('button', {
        class: 'thumb', 'data-page': i, title: `Side ${i} – dra for å flytte siden`, draggable: 'true',
        onclick: () => { this.viewer.currentPageNumber = i; this.container.focus(); },
      }, canvasBox, el('span', { class: 'thumb-num' }, String(i)));
      item.addEventListener('contextmenu', (e) => { e.preventDefault(); this.app.thumbMenu(e, this, i); });
      this.bindThumbDrag(item, i);
      this.thumbs.push({ item, canvasBox, rendered: false });
      this.thumbList.append(item);
      this.thumbObserver.observe(item);
    }
    // Forhåndsangi størrelse ut fra side 1, så rullefeltet blir riktig med en gang.
    doc.getPage(1).then((p) => {
      if (doc !== this.doc) return;
      const vp = p.getViewport({ scale: 1, rotation: (p.rotate + (this.viewer.pagesRotation || 0)) % 360 });
      this.thumbList.style.setProperty('--thumb-ratio', `${vp.width} / ${vp.height}`);
    });
  }

  // Dra en miniatyr opp/ned for å flytte siden.
  bindThumbDrag(item, i) {
    const clear = () => { for (const t of this.thumbList.querySelectorAll('.drop-before, .drop-after')) t.classList.remove('drop-before', 'drop-after'); };
    item.addEventListener('dragstart', (e) => {
      this.dragPage = i;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('application/x-pdfleser-page', String(i));
      item.classList.add('dragging');
    });
    item.addEventListener('dragend', () => { this.dragPage = null; item.classList.remove('dragging'); clear(); });
    item.addEventListener('dragover', (e) => {
      if (!this.dragPage) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const r = item.getBoundingClientRect();
      const after = e.clientY > r.top + r.height / 2;
      clear();
      item.classList.add(after ? 'drop-after' : 'drop-before');
    });
    item.addEventListener('drop', (e) => {
      if (!this.dragPage) return;
      e.preventDefault();
      e.stopPropagation();
      const from = this.dragPage;
      const after = item.classList.contains('drop-after');
      clear();
      this.dragPage = null;
      // Innsettingspunkt i lista før flytting → plassering etter at siden er fjernet.
      let to = i - 1 + (after ? 1 : 0);
      if (to > from - 1) to -= 1;
      if (to !== from - 1) pageOp(this.app, this, 'move', from, to);
    });
  }

  async renderThumb(n) {
    const t = this.thumbs?.[n - 1];
    if (!t || t.rendered) return;
    t.rendered = true;
    const doc = this.doc;
    try {
      const page = await doc.getPage(n);
      const rotation = (page.rotate + (this.viewer.pagesRotation || 0)) % 360;
      const vp = page.getViewport({ scale: 1, rotation });
      const scale = (Math.max(100, t.canvasBox.clientWidth || 140) * devicePixelRatio) / vp.width;
      const canvas = await renderPageToCanvas(page, { scale, rotation });
      if (doc !== this.doc) return;
      canvas.style.aspectRatio = `${vp.width} / ${vp.height}`;
      t.canvasBox.replaceChildren(canvas);
      t.canvasBox.classList.add('done');
    } catch (err) {
      t.rendered = false;
      console.warn('Miniatyr feilet', n, err);
    }
  }

  renderAllThumbsAgain() {
    if (!this.thumbs) return;
    for (const t of this.thumbs) { t.rendered = false; t.canvasBox.classList.remove('done'); t.canvasBox.replaceChildren(); }
    for (const t of this.thumbs) { this.thumbObserver.unobserve(t.item); this.thumbObserver.observe(t.item); }
  }

  markCurrentThumb(n) {
    if (!this.thumbs) return;
    for (const t of this.thumbList.querySelectorAll('.thumb.current')) t.classList.remove('current');
    const t = this.thumbs[n - 1];
    if (!t) return;
    t.item.classList.add('current');
    if (!this.thumbList.hidden) {
      const r = t.item.getBoundingClientRect(), lr = this.thumbList.getBoundingClientRect();
      if (r.top < lr.top || r.bottom > lr.bottom) t.item.scrollIntoView({ block: 'nearest' });
    }
  }

  async buildOutline() {
    const doc = this.doc;
    const outline = await doc.getOutline();
    if (doc !== this.doc) return;
    this.outline = outline;
    this.outlineList.replaceChildren();
    if (!outline?.length) {
      this.outlineList.append(el('p', { class: 'empty' }, 'Dokumentet har ingen bokmerker.'));
      return;
    }
    const build = (items, depth) => {
      const ul = el('ul', { class: 'outline-ul' });
      for (const item of items) {
        const hasKids = item.items?.length > 0;
        const li = el('li', { class: depth > 0 && hasKids ? 'collapsed' : '' });
        const toggle = hasKids
          ? el('button', { class: 'outline-toggle', onclick: () => li.classList.toggle('collapsed'), html: icon('chevDown', 14) })
          : el('span', { class: 'outline-toggle-space' });
        const label = el('button', {
          class: 'outline-item', title: item.title,
          style: { fontWeight: item.bold ? '600' : '', fontStyle: item.italic ? 'italic' : '' },
          onclick: () => this.goToOutlineItem(item),
        }, item.title);
        li.append(el('div', { class: 'outline-row' }, toggle, label));
        if (hasKids) li.append(build(item.items, depth + 1));
        ul.append(li);
      }
      return ul;
    };
    this.outlineList.append(build(outline, 0));
  }

  goToOutlineItem(item) {
    if (item.dest) this.linkService.goToDestination(item.dest);
    else if (item.url) window.open(item.url, '_blank');
    this.container.focus();
  }

  async buildAttachments() {
    const doc = this.doc;
    const att = await doc.getAttachments().catch(() => null);
    if (doc !== this.doc) return;
    this.attachList.replaceChildren();
    const entries = att ? Object.values(att) : [];
    this.hasAttachments = entries.length > 0;
    for (const a of entries) {
      this.attachList.append(el('button', {
        class: 'attach-item', title: 'Lagre vedlegget',
        onclick: async () => {
          const target = await window.api.saveDialog(a.filename);
          if (!target) return;
          await window.api.writeFile(target, a.content);
          toast(`Lagret ${basename(target)}`, { type: 'success' });
        },
      }, el('span', { html: icon('file', 16) }), el('span', {}, a.filename)));
    }
    if (!this.hasAttachments && this.sidePanel === 'attach') this.sidePanel = 'thumbs';
    this.setSidePanel(this.sidePanel);
  }

  // ---------- Søk ----------
  find(query, { type = '', caseSensitive = false, entireWord = false, highlightAll = true, findPrevious = false, matchDiacritics = false } = {}) {
    this.eventBus.dispatch('find', { source: this, type, query, caseSensitive, entireWord, highlightAll, findPrevious, matchDiacritics });
  }
  closeFind() {
    this.eventBus.dispatch('findbarclose', { source: this });
  }

  // ---------- Markert tekst → linjer i PDF-koordinater ----------
  // Brukes til stryk over / understrek. Regner i skjermkoordinater og
  // konverterer til slutt, så det blir riktig også på roterte sider.
  selectionLines(kind) {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return [];
    const range = sel.getRangeAt(0);
    if (!this.container.contains(range.commonAncestorContainer)) return [];
    const pages = [];
    for (let i = 0; i < this.pageCount; i++) {
      const pv = this.viewer.getPageView(i);
      if (pv?.div?.isConnected) pages.push({ i, pv, box: pv.div.getBoundingClientRect() });
    }
    // Bare tekstnoder gir presise bokser (elementbokser ville gitt duplikater).
    const rects = [];
    const walker = document.createTreeWalker(range.commonAncestorContainer.nodeType === 3 ? range.commonAncestorContainer.parentNode : range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
    for (let n = walker.currentNode; n; n = walker.nextNode()) {
      if (n.nodeType !== 3 || !range.intersectsNode(n) || !n.parentElement?.closest('.textLayer')) continue;
      const r = document.createRange();
      r.setStart(n, n === range.startContainer ? range.startOffset : 0);
      r.setEnd(n, n === range.endContainer ? range.endOffset : n.length);
      if (!r.toString().trim()) continue;
      for (const cr of r.getClientRects()) if (cr.width > 0.5 && cr.height > 0.5) rects.push(cr);
    }
    const byPage = new Map();
    for (const cr of rects) {
      const cx = cr.left + cr.width / 2, cy = cr.top + cr.height / 2;
      const p = pages.find(({ box }) => cx >= box.left && cx <= box.right && cy >= box.top && cy <= box.bottom);
      if (!p) continue;
      const list = byPage.get(p) || [];
      list.push({ l: cr.left - p.box.left, t: cr.top - p.box.top, r: cr.right - p.box.left, b: cr.bottom - p.box.top });
      byPage.set(p, list);
    }
    const out = [];
    for (const [p, list] of byPage) {
      const vp = p.pv.viewport;
      // Slå sammen bokser på samme linje.
      list.sort((a, b) => a.t - b.t || a.l - b.l);
      const lines = [];
      for (const r of list) {
        const h = r.b - r.t;
        const line = lines.find((L) => Math.abs((L.t + L.b) / 2 - (r.t + r.b) / 2) < h * 0.5 && r.l <= L.r + h * 1.5);
        if (line) { line.l = Math.min(line.l, r.l); line.r = Math.max(line.r, r.r); line.t = Math.min(line.t, r.t); line.b = Math.max(line.b, r.b); }
        else lines.push({ ...r });
      }
      const pt = (x, y) => vp.convertToPdfPoint(x, y);
      const boxes = lines.map((L) => {
        const h = L.b - L.t;
        const y = kind === 'strike' ? L.t + h * 0.55 : L.b - h * 0.08;
        const corners = [pt(L.l, L.t), pt(L.r, L.t), pt(L.l, L.b), pt(L.r, L.b)];
        const xs = corners.map((c) => c[0]), ys = corners.map((c) => c[1]);
        return {
          quad: corners.flat(),
          rect: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
          a: pt(L.l, y), b: pt(L.r, y),
          width: Math.max(0.6, (h / vp.scale) * 0.075),
        };
      });
      out.push({ pageIndex: p.i, boxes });
    }
    return out;
  }

  // ---------- Annet ----------
  editingAction(name) {
    this.eventBus.dispatch('editingaction', { source: this, name });
  }

  setEditorMode(mode) {
    if (!this.ready) return;
    try {
      this.viewer.annotationEditorMode = { mode };
    } catch (err) {
      console.warn('Kunne ikke bytte verktøy', err);
    }
  }

  setEditorParam(type, value) {
    this.eventBus?.dispatch('switchannotationeditorparams', { source: this, type, value });
  }

  async destroy() {
    this.thumbObserver?.disconnect();
    try { this.viewer?.setDocument(null); } catch { /* ignorer */ }
    await destroyPdf(this.doc);
    this.el?.remove();
  }

  get displayName() { return stripPdf(this.name); }
}
