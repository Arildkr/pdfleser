// App-skall: faner, verktøylinje, søk, visningsvalg, markeringsverktøy og kommandoer.
import '@fontsource-variable/inter';
import 'pdfjs-dist/web/pdf_viewer.css';
import { ScrollMode, SpreadMode } from 'pdfjs-dist/web/pdf_viewer.mjs';
import { pdfjsLib, loadPdf, renderPageToCanvas, destroyPdf } from './pdfjs.js';
import { DocTab } from './doc-tab.js';
import { el, $, icon, toast, modal, button, prompt, popupMenu, basename, closePopups } from './ui.js';
import { openOrganizer, openMerge, openSplit, openExtract, pageOp, addTextMarkup, removeAnnotation } from './tools/pages.js';
import { openOcr } from './tools/ocr.js';
import { openDocxExport } from './tools/docx.js';
import { openPrint, openBatchPrint } from './tools/print.js';
import { openProperties } from './tools/properties.js';
import { Redactor } from './tools/redact.js';
import { openCompress } from './tools/compress.js';
import { openSecurity, flattenTab } from './tools/security.js';
import { openImagesToPdf, isImageName } from './tools/images.js';
import { openStamp } from './tools/stamp.js';
import { openExportImages } from './tools/export-images.js';
import { openCrop } from './tools/crop.js';
import { ReadAloud, setReadingRuler } from './tools/read-aloud.js';

// Nettversjonen: window.api lages med nettleserfunksjoner (tas bare med i nettbygget).
if (import.meta.env.VITE_TARGET === 'web') await import('./platform/web.js');
const IS_WEB = !!window.api?.isWeb;

const { AnnotationEditorType: AET, AnnotationEditorParamsType: AEP } = pdfjsLib;

const ZOOM_PRESETS = [
  ['auto', 'Automatisk'], ['page-fit', 'Hel side'], ['page-width', 'Sidebredde'], ['page-actual', 'Faktisk størrelse'],
  ['0.5', '50 %'], ['0.75', '75 %'], ['1', '100 %'], ['1.25', '125 %'], ['1.5', '150 %'], ['2', '200 %'], ['3', '300 %'], ['4', '400 %'],
];

const TOOLS = [
  { mode: AET.NONE, key: 'select', icon: 'cursor', label: 'Velg og les', hint: 'Merk tekst, følg lenker' },
  { mode: AET.HIGHLIGHT, key: 'highlight', icon: 'highlighter', label: 'Overstrykning', hint: 'Merk tekst for å overstryke den, eller dra fritt over bilder' },
  { mode: AET.INK, key: 'ink', icon: 'pen', label: 'Tegn', hint: 'Tegn på siden med penn' },
  { mode: AET.FREETEXT, key: 'text', icon: 'text', label: 'Tekst', hint: 'Klikk på siden for å skrive en tekstboks' },
  { mode: AET.STAMP, key: 'image', icon: 'image', label: 'Bilde/stempel', hint: 'Sett inn et bilde, f.eks. en signatur' },
];

class App {
  constructor() {
    this.tabs = [];
    this.active = null;
    this.settings = {};
    this.tool = AET.NONE;
    this.toolParams = { highlightColor: '#FFFF98', highlightThickness: 12, inkColor: '#E0242B', inkThickness: 2, inkOpacity: 1, textColor: '#000000', textSize: 12 };
    this.findOpts = { caseSensitive: false, entireWord: false, highlightAll: true, matchDiacritics: false };
    this.redactor = new Redactor(this);
    this.reader = new ReadAloud(this);
  }

  async init() {
    this.settings = await window.api.getSettings();
    this.settings.positions ||= {};
    Object.assign(this.toolParams, this.settings.toolParams || {});
    this.applyTheme();
    if (this.settings.ruler) setReadingRuler(true);
    this.buildToolbar();
    this.buildFindbar();
    this.renderTabs();
    this.renderWelcome();
    this.updateUi();
    this.bindGlobalEvents();

    window.api.onCommand((cmd, arg) => this.command(cmd, arg));
    window.api.onUpdateReady?.((version) => {
      toast(`PDF-leser ${version} er lastet ned og installeres når du lukker appen.`, {
        timeout: 0,
        action: { label: 'Start på nytt nå', run: () => this.requestQuit(() => window.api.installUpdate()) },
      });
    });
    window.api.onBeforeClose(() => this.requestQuit());
    window.api.setDirtyCheck?.(() => this.tabs.some((t) => t.dirty));
    if (IS_WEB) {
      document.body.classList.add('is-web');
      // Nettleseren lukkes uten at requestQuit kjøres: lagre fanene når siden forlates.
      window.addEventListener('pagehide', () => this.saveSession());
    }
    window.api.onFileChanged((p, gone) => this.onFileChanged(p, gone));
    this.applySidebarWidth();
    const pending = await window.api.pendingFiles();
    const restore = this.settings.restoreSession !== false ? (this.settings.session?.paths || []) : [];
    const restorable = [];
    for (const p of restore) if (await window.api.exists(p)) restorable.push(p);
    const all = [...restorable, ...pending.filter((p) => !restorable.some((r) => r.toLowerCase() === p.toLowerCase()))];
    if (all.length) {
      await this.openPaths(all);
      // Ved gjenoppretting: gå til fanen som var aktiv, med mindre en ny fil ble åpnet.
      const act = this.settings.session?.active;
      if (!pending.length && act) {
        const t = this.tabs.find((x) => x.path === act);
        if (t) this.activate(t);
      }
    }
  }

  applySidebarWidth() {
    const w = Math.min(480, Math.max(160, this.settings.sidebarWidth || 250));
    document.body.style.setProperty('--sidebar-w', `${w}px`);
  }

  startSidebarResize(e, tab) {
    e.preventDefault();
    const startX = e.clientX;
    const start = this.settings.sidebarWidth || 250;
    document.body.classList.add('resizing');
    const move = (ev) => {
      this.settings.sidebarWidth = Math.min(480, Math.max(160, start + ev.clientX - startX));
      this.applySidebarWidth();
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('resizing');
      this.set('sidebarWidth', this.settings.sidebarWidth);
      for (const t of this.tabs) t.renderAllThumbsAgain();
      tab.viewer.update();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  // ---------- Innstillinger ----------
  set(key, value) {
    this.settings[key] = value;
    window.api.setSetting(key, value);
  }
  savedPosition(path) {
    return path ? this.settings.positions[path] : null;
  }
  rememberPosition(tab) {
    if (!tab?.path || !tab.viewer?.pdfDocument) return;
    const p = this.settings.positions;
    p[tab.path] = tab.viewState();
    const keys = Object.keys(p);
    if (keys.length > 200) for (const k of keys.slice(0, keys.length - 200)) delete p[k];
    window.api.setSetting('positions', p);
  }

  applyTheme() {
    const theme = this.settings.theme || 'system';
    const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.dataset.read = this.settings.readMode || 'normal';
    if ($('#btn-theme')) this.renderThemeButton();
  }

  applyViewSettings(tab) {
    if (!tab?.viewer?.pdfDocument) return;
    const sm = this.settings.scrollMode ?? ScrollMode.VERTICAL;
    const sp = this.settings.spreadMode ?? SpreadMode.NONE;
    if (!this.presenting) {
      if (tab.viewer.scrollMode !== sm) tab.viewer.scrollMode = sm;
      if (tab.viewer.spreadMode !== sp) tab.viewer.spreadMode = sp;
    }
  }

  // ---------- Åpne filer ----------
  async openDialog() {
    const paths = await window.api.openDialog();
    if (paths.length) this.openPaths(paths);
  }

  async openPaths(paths) {
    let last = null;
    for (const p of paths) {
      const existing = this.tabs.find((t) => t.path && t.path.toLowerCase() === p.toLowerCase());
      if (existing) { last = existing; continue; }
      try {
        const bytes = await window.api.readFile(p);
        last = await this.openBytes(bytes, { path: p, activate: false });
      } catch (err) {
        console.error(err);
        toast(`Kunne ikke åpne ${basename(p)}: ${err.message}`, { type: 'error', timeout: 8000 });
      }
    }
    if (last) this.activate(last);
  }

  async openBytes(bytes, { path = null, name, activate = true, dirty = false } = {}) {
    const tab = new DocTab(this, { path, name, bytes });
    try {
      await tab.load(bytes);
    } catch (err) {
      await tab.destroy();
      throw err;
    }
    tab.structureDirty = dirty;
    this.tabs.push(tab);
    $('#stage').append(tab.el);
    tab.el.hidden = true;
    if (activate) this.activate(tab); else this.renderTabs();
    return tab;
  }

  // En åpen fil er endret (eller slettet) av et annet program.
  async onFileChanged(p, gone) {
    const tab = this.tabs.find((t) => t.path && t.path.toLowerCase() === p.toLowerCase());
    if (!tab) return;
    if (gone) {
      tab.showBanner('Filen finnes ikke lenger på disken (slettet eller flyttet). Lagre den hvis du vil beholde den.', [
        ['Lagre som …', () => tab.saveAs(), true]]);
      return;
    }
    if (!tab.dirty) {
      await this.reloadFromDisk(tab);
      toast(`«${tab.name}» ble endret av et annet program og er lastet inn på nytt`);
      return;
    }
    tab.showBanner('Filen er endret av et annet program. Du har også ulagrede endringer her.', [
      ['Last inn på nytt', () => this.reloadFromDisk(tab), true],
      ['Behold min versjon', () => tab.hideBanner()]]);
  }

  async reloadFromDisk(tab) {
    try {
      const bytes = await window.api.readFile(tab.path);
      tab.hideBanner();
      await tab.replaceBytes(bytes, { dirty: false, history: false });
    } catch (err) {
      toast(`Kunne ikke laste inn på nytt: ${err.message}`, { type: 'error', timeout: 8000 });
    }
  }

  askPassword(name, wrong) {
    return prompt(wrong ? 'Feil passord' : 'Passordbeskyttet dokument', `«${name}» krever passord for å åpnes:`, '', { type: 'password' }).then((v) => v);
  }

  // ---------- Faner ----------
  activate(tab) {
    if (this.active && this.active !== tab) {
      this.rememberPosition(this.active);
      this.active.el.hidden = true;
    }
    if (this.active !== tab && this.redactor.active) this.redactor.toggle(false);
    if (this.active !== tab && this.reader.playing) this.reader.stop();
    this.active = tab;
    if (tab) {
      tab.el.hidden = false;
      if (tab.pendingInit) { const f = tab.pendingInit; tab.pendingInit = null; f(); }
      this.applyViewSettings(tab);
      this.applyToolToTab(tab);
      setTimeout(() => tab.viewer.update(), 0);
      tab.container.focus({ preventScroll: true });
      if (this.findOpen && $('#find-input').value) this.runFind('');
    }
    this.renderTabs();
    this.updateUi();
  }

  async closeTab(tab = this.active) {
    if (!tab) return true;
    if (this.reader.tab === tab) this.reader.stop();
    if (tab.dirty) {
      const r = await window.api.confirm({
        message: `Vil du lagre endringene i «${tab.name}»?`,
        detail: 'Endringene går tapt hvis du ikke lagrer.',
        buttons: ['Lagre', 'Ikke lagre', 'Avbryt'],
      });
      if (r === 2) return false;
      if (r === 0 && !(await tab.save())) return false;
    }
    this.rememberPosition(tab);
    const i = this.tabs.indexOf(tab);
    this.tabs.splice(i, 1);
    await tab.destroy();
    if (this.active === tab) {
      this.active = null;
      const next = this.tabs[Math.min(i, this.tabs.length - 1)];
      if (next) this.activate(next);
    }
    this.renderTabs();
    this.updateUi();
    return true;
  }

  saveSession() {
    this.set('session', { paths: this.tabs.filter((t) => t.path).map((t) => t.path), active: this.active?.path || null });
  }

  // Lukk alle faner (spør om ulagrede endringer), og avslutt – eller installer en oppdatering.
  async requestQuit(after = () => window.api.closeOk()) {
    this.saveSession();
    for (const tab of [...this.tabs]) {
      if (tab.dirty) this.activate(tab);
      if (!(await this.closeTab(tab))) return;
    }
    after();
  }

  renderTabs() {
    const bar = $('#tabbar');
    bar.replaceChildren();
    for (const tab of this.tabs) {
      const t = el('div', {
        class: `tab ${tab === this.active ? 'active' : ''} ${tab.dirty ? 'dirty' : ''}`,
        title: (IS_WEB ? '' : tab.path) || tab.name,
        draggable: 'true',
        onmousedown: (e) => { if (e.button === 1) { e.preventDefault(); this.closeTab(tab); } },
        onclick: () => this.activate(tab),
      },
      el('span', { class: 'tab-icon', html: icon('file', 14) }),
      el('span', { class: 'tab-name' }, tab.displayName),
      el('span', { class: 'tab-dot', title: 'Ulagrede endringer' }),
      el('button', { class: 'tab-close', title: 'Lukk (Ctrl+W)', onclick: (e) => { e.stopPropagation(); this.closeTab(tab); }, html: icon('x', 14) }));
      // Dra faner for å endre rekkefølge.
      t.addEventListener('dragstart', (e) => { this.dragTab = tab; e.dataTransfer.effectAllowed = 'move'; });
      t.addEventListener('dragover', (e) => { if (this.dragTab) { e.preventDefault(); } });
      t.addEventListener('drop', (e) => {
        if (!this.dragTab || this.dragTab === tab) return;
        e.preventDefault(); e.stopPropagation();
        const from = this.tabs.indexOf(this.dragTab);
        this.tabs.splice(from, 1);
        this.tabs.splice(this.tabs.indexOf(tab) + (from <= this.tabs.indexOf(tab) ? 1 : 0), 0, this.dragTab);
        this.dragTab = null;
        this.renderTabs();
      });
      t.addEventListener('dragend', () => { this.dragTab = null; });
      bar.append(t);
    }
    window.api.watchFiles(this.tabs.filter((t) => t.path).map((t) => t.path));
    bar.append(el('button', { class: 'tab-new', title: 'Åpne fil (Ctrl+O)', onclick: () => this.openDialog(), html: icon('plus', 16) }));
    $('#welcome').hidden = this.tabs.length > 0;
    if (!this.tabs.length) this.renderWelcome();
  }

  async renderWelcome() {
    const w = $('#welcome');
    const s = await window.api.getSettings();
    const recent = [];
    for (const p of s.recent || []) {
      if (recent.length >= 10) break;
      if (await window.api.exists(p)) recent.push(p);
    }
    const action = (ic, title, text, run, primary) => el('button', { class: `welcome-card ${primary ? 'primary' : ''}`, onclick: run },
      el('span', { class: 'welcome-card-icon', html: icon(ic, primary ? 24 : 20) }),
      el('span', { class: 'welcome-card-text' }, el('strong', {}, title), el('span', {}, text)));
    const folderOf = (p) => {
      if (window.api.displayFolder) return window.api.displayFolder(p);
      const parts = p.split(/[\\/]/); parts.pop();
      return parts.slice(-2).join(' › ');
    };
    const h = new Date().getHours();
    const greeting = h < 5 ? 'God natt' : h < 10 ? 'God morgen' : h < 12 ? 'God formiddag' : h < 18 ? 'God ettermiddag' : 'God kveld';
    const covers = [];
    w.replaceChildren(el('div', { class: 'welcome-inner' },
      el('div', { class: 'welcome-head' },
        el('h1', {}, greeting),
        el('p', {}, 'Åpne en PDF, eller slipp filer hvor som helst i vinduet.')),
      el('div', { class: 'welcome-cards' },
        action('folder', 'Åpne PDF', 'Ctrl+O', () => this.openDialog(), true),
        action('merge', 'Slå sammen', 'Flere PDF-er til én', () => openMerge(this)),
        action('scan', 'Gjenkjenn tekst', 'Gjør skannede sider søkbare', () => this.openForOcr()),
        action('print', 'Masseutskrift', 'Skriv ut mange filer', () => openBatchPrint(this))),
      recent.length ? el('div', { class: 'recent' },
        el('div', { class: 'recent-head' }, el('h2', {}, 'Nylig åpnet'),
          el('button', { class: 'link', onclick: () => { window.api.setRecent([]); this.renderWelcome(); } }, 'Tøm listen')),
        el('div', { class: 'recent-grid' }, ...recent.map((p) => {
          const cover = el('span', { class: 'recent-cover', html: icon('file', 30) });
          covers.push([p, cover]);
          return el('div', { class: 'recent-item', role: 'button', tabindex: '0', title: IS_WEB ? basename(p) : p, onclick: () => this.openPaths([p]),
            onkeydown: (e) => { if (e.key === 'Enter') this.openPaths([p]); } },
          cover,
          el('span', { class: 'recent-name' }, basename(p).replace(/\.pdf$/i, '')),
          el('span', { class: 'recent-path' }, folderOf(p)),
          el('button', { class: 'recent-remove', title: 'Fjern fra listen', 'aria-label': 'Fjern fra listen', onclick: (e) => {
            e.stopPropagation();
            window.api.setRecent((s.recent || []).filter((x) => x !== p));
            this.renderWelcome();
          }, html: icon('x', 14) }));
        }))) : null));
    for (const [p, cover] of covers) this.loadCover(p, cover);
  }

  // Forside (side 1) til «Nylig åpnet». Små filer først; store filer får bare et ikon.
  async loadCover(path, box) {
    this.coverCache ||= new Map();
    try {
      const st = await window.api.stat(path);
      const key = `${path}|${st.mtime}`;
      let url = this.coverCache.get(key);
      if (!url) {
        if (st.size > 40 * 1024 * 1024) return;
        const bytes = await window.api.peekFile(path);
        const doc = await loadPdf(bytes).promise;
        try {
          const page = await doc.getPage(1);
          const vp = page.getViewport({ scale: 1 });
          const canvas = await renderPageToCanvas(page, { scale: (320 / vp.width) });
          url = canvas.toDataURL('image/jpeg', 0.85);
          this.coverCache.set(key, url);
        } finally { await destroyPdf(doc); }
      }
      if (box.isConnected) box.replaceChildren(el('img', { src: url, alt: '' }));
    } catch { /* passordbeskyttet eller ødelagt: behold ikonet */ }
  }

  async openForOcr() {
    const paths = await window.api.openDialog();
    if (!paths.length) return;
    await this.openPaths(paths.slice(0, 1));
    if (this.active) openOcr(this, this.active);
  }

  // ---------- Verktøylinje ----------
  tb(name, label, onclick, { id, cls = '', text } = {}) {
    return el('button', { class: `tb-btn ${cls}`, id, title: label, 'aria-label': text ? undefined : label, onclick, html: (name ? icon(name) : '') + (text ? `<span>${text}</span>` : '') });
  }

  buildToolbar() {
    const toolBtns = TOOLS.map((t) => el('button', {
      class: 'seg-btn tool-btn', 'data-tool': t.key, title: `${t.label} – ${t.hint}`, 'aria-label': t.label,
      onclick: () => this.setTool(this.tool === t.mode && t.mode !== AET.NONE ? AET.NONE : t.mode),
      html: icon(t.icon) + `<span class="seg-label">${t.label}</span>`,
    }));
    const redactBtn = el('button', {
      class: 'seg-btn', id: 'btn-redact', title: 'Sladd – fjern innhold permanent', 'aria-label': 'Sladd',
      onclick: () => this.redactor.toggle(), html: icon('redact') + '<span class="seg-label">Sladd</span>',
    });

    const find = el('input', { id: 'find-input', type: 'search', placeholder: 'Søk i dokumentet', spellcheck: 'false', 'aria-label': 'Søk i dokumentet' });
    find.addEventListener('focus', () => { if (this.active) { this.findOpen = true; $('#findbar').hidden = false; } });
    find.addEventListener('input', () => { this.findOpen = true; $('#findbar').hidden = false; this.runFind(''); });
    find.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); this.runFind('again', e.shiftKey); }
      if (e.key === 'Escape') { e.preventDefault(); this.closeFind(); }
    });

    $('#toolbar').replaceChildren(
      this.tb('sidebar', 'Sidepanel (F4)', () => this.command('toggle-sidebar'), { id: 'btn-sidebar', cls: 'needs-doc' }),
      el('div', { class: 'seg doc-only', role: 'toolbar', 'aria-label': 'Verktøy' }, ...toolBtns, redactBtn),
      el('div', { class: 'tb-group doc-only' },
        this.tb('undo', 'Angre (Ctrl+Z)', () => this.command('undo'), { id: 'btn-undo', cls: 'needs-doc' }),
        this.tb('redo', 'Gjør om (Ctrl+Y)', () => this.command('redo'), { id: 'btn-redo', cls: 'needs-doc' })),
      el('div', { id: 'toolinline', class: 'doc-only' }),
      el('div', { class: 'tb-spacer' }),
      el('label', { class: 'search-field needs-doc', title: 'Søk (Ctrl+F)' }, el('span', { html: icon('search', 15) }), find, el('span', { class: 'search-kbd' }, 'Ctrl F')),
      el('button', { class: 'tb-btn tb-text', title: 'Verktøy', onclick: (e) => this.toolsMenu(e.currentTarget), html: '<span>Verktøy</span>' + icon('chevDown', 14) }),
      this.tb('print', 'Skriv ut (Ctrl+P)', () => this.command('print'), { cls: 'needs-doc' }),
      this.tb(null, 'Lagre (Ctrl+S)', () => this.active?.save(), { id: 'btn-save', cls: 'needs-doc tb-primary', text: 'Lagre' }),
    );
    this.buildNavPill();
    this.renderThemeButton();
  }

  // Flytende linje nederst: sidetall, zoom, tilpasning og visningsvalg.
  buildNavPill() {
    const pageInput = el('input', { id: 'page-input', type: 'text', inputmode: 'numeric', title: 'Gå til side (Ctrl+G)', 'aria-label': 'Sidenummer' });
    pageInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { this.goToPage(pageInput.value); pageInput.blur(); }
      if (e.key === 'Escape') { pageInput.blur(); this.updateUi(); }
    });
    pageInput.addEventListener('focus', () => pageInput.select());
    pageInput.addEventListener('blur', () => this.updateUi());
    const pb = (ic, label, run, id) => el('button', { class: 'pill-btn', id, title: label, 'aria-label': label, onclick: run, html: icon(ic, 16) });
    $('#navpill').replaceChildren(
      pb('chevLeft', 'Forrige side', () => this.active?.viewer.previousPage(), 'pill-prev'),
      el('span', { class: 'pill-page' }, pageInput, el('span', { id: 'page-count', class: 'pill-count' })),
      pb('chevRight', 'Neste side', () => this.active?.viewer.nextPage(), 'pill-next'),
      el('span', { class: 'pill-sep' }),
      pb('minus', 'Zoom ut (Ctrl+-)', () => this.command('zoom-out')),
      el('button', { class: 'pill-btn pill-zoom', id: 'zoom-btn', title: 'Velg zoom', onclick: (e) => this.zoomMenu(e.currentTarget) }),
      pb('plus', 'Zoom inn (Ctrl++)', () => this.command('zoom-in')),
      el('span', { class: 'pill-sep' }),
      pb('fitWidth', 'Tilpass bredde (Ctrl+2)', () => this.setZoom('page-width'), 'pill-fitw'),
      pb('fitPage', 'Hel side (Ctrl+1)', () => this.setZoom('page-fit'), 'pill-fitp'),
      el('span', { id: 'pill-form' }),
      el('button', { class: 'pill-btn', title: 'Visningsvalg', onclick: (e) => this.viewMenu(e.currentTarget), html: '<span>Visning</span>' + icon('chevUp', 13) }),
    );
  }

  zoomMenu(anchor) {
    const cur = String(this.active?.viewer.currentScaleValue);
    popupMenu(anchor, ZOOM_PRESETS.map(([v, l]) => ({ label: l, checked: cur === v, run: () => this.setZoom(v) })));
  }

  // Knapp i tittellinjen: bytt mellom lyst og mørkt.
  renderThemeButton() {
    const dark = document.documentElement.dataset.theme === 'dark';
    const b = $('#btn-theme');
    b.innerHTML = icon(dark ? 'sun' : 'moon', 17);
    b.title = dark ? 'Bytt til lyst modus' : 'Bytt til mørkt modus';
    b.setAttribute('aria-label', b.title);
    b.onclick = () => {
      this.set('theme', dark ? 'light' : 'dark');
      this.applyTheme();
    };
  }

  viewMenu(anchor) {
    const tab = this.active;
    const sm = this.settings.scrollMode ?? ScrollMode.VERTICAL;
    const sp = this.settings.spreadMode ?? SpreadMode.NONE;
    const rm = this.settings.readMode || 'normal';
    const th = this.settings.theme || 'system';
    const setScroll = (v) => { this.set('scrollMode', v); for (const t of this.tabs) this.applyViewSettings(t); };
    const setSpread = (v) => { this.set('spreadMode', v); for (const t of this.tabs) this.applyViewSettings(t); };
    const setRead = (v) => { this.set('readMode', v); this.applyTheme(); };
    const setTheme = (v) => { this.set('theme', v); this.applyTheme(); };
    popupMenu(anchor, [
      { header: 'Sideflyt' },
      { label: 'Kontinuerlig rulling', checked: sm === ScrollMode.VERTICAL, run: () => setScroll(ScrollMode.VERTICAL) },
      { label: 'Én side om gangen', checked: sm === ScrollMode.PAGE, run: () => setScroll(ScrollMode.PAGE) },
      { label: 'Vannrett rulling', checked: sm === ScrollMode.HORIZONTAL, run: () => setScroll(ScrollMode.HORIZONTAL) },
      { label: 'Rutenett (flyt)', checked: sm === ScrollMode.WRAPPED, run: () => setScroll(ScrollMode.WRAPPED) },
      '-',
      { header: 'Oppslag' },
      { label: 'Enkeltsider', checked: sp === SpreadMode.NONE, run: () => setSpread(SpreadMode.NONE) },
      { label: 'To sider (bok, oddetall til høyre)', checked: sp === SpreadMode.ODD, run: () => setSpread(SpreadMode.ODD) },
      { label: 'To sider (forside alene)', checked: sp === SpreadMode.EVEN, run: () => setSpread(SpreadMode.EVEN) },
      '-',
      { header: 'Lesemodus (sidefarger)' },
      { label: 'Normal', checked: rm === 'normal', run: () => setRead('normal') },
      { label: 'Nattmodus (invertert)', checked: rm === 'night', run: () => setRead('night') },
      { label: 'Sepia (varm)', checked: rm === 'sepia', run: () => setRead('sepia') },
      { label: 'Gråtoner', checked: rm === 'gray', run: () => setRead('gray') },
      '-',
      { header: 'Apptema (også knappen øverst til høyre)' },
      { label: 'Følg Windows', checked: th === 'system', run: () => setTheme('system') },
      { label: 'Lyst', checked: th === 'light', run: () => setTheme('light') },
      { label: 'Mørkt', checked: th === 'dark', run: () => setTheme('dark') },
      '-',
      { header: 'Lesehjelp' },
      { label: 'Les høyt fra denne siden', hint: 'Ctrl+Shift+U', disabled: !tab, run: () => this.command('read-aloud') },
      { label: 'Leselinjal', checked: !!this.settings.ruler, run: () => this.command('ruler') },
      '-',
      { header: 'Oppstart' },
      { label: 'Åpne fanene fra forrige gang', checked: this.settings.restoreSession !== false, run: () => this.set('restoreSession', this.settings.restoreSession === false) },
      '-',
      { header: 'Rotering' },
      { label: 'Roter visningen med klokka', hint: 'Ctrl+R', disabled: !tab, run: () => this.command('rotate', 90) },
      { label: 'Roter visningen mot klokka', hint: 'Ctrl+Shift+R', disabled: !tab, run: () => this.command('rotate', -90) },
      '-',
      { label: 'Presentasjon', hint: 'F5', disabled: !tab, run: () => this.command('presentation') },
      { label: 'Fullskjerm', hint: 'F11', run: () => { this.fullscreen = !this.fullscreen; window.api.setFullScreen(this.fullscreen); } },
    ]);
  }

  toolsMenu(anchor) {
    const has = !!this.active;
    popupMenu(anchor, [
      ...(IS_WEB ? [
        { label: 'Åpne PDF …', hint: 'Ctrl+O', run: () => this.command('open') },
        { label: 'Lagre som …', hint: 'Ctrl+Shift+S', disabled: !has, run: () => this.command('save-as') },
        '-',
      ] : []),
      { label: 'Organiser sider …', hint: 'Ctrl+Shift+O', disabled: !has, run: () => this.command('organize') },
      { label: 'Slå sammen PDF-er …', hint: 'Ctrl+Shift+M', run: () => this.command('merge') },
      { label: 'Del opp PDF …', disabled: !has, run: () => this.command('split') },
      { label: 'Trekk ut sider …', disabled: !has, run: () => this.command('extract') },
      { label: 'Beskjær sider …', disabled: !has, run: () => this.command('crop') },
      { label: 'Lag PDF av bilder …', run: () => this.command('images-to-pdf') },
      { label: 'Sidetall, topptekst og vannmerke …', disabled: !has, run: () => this.command('stamp') },
      '-',
      { label: 'Les høyt', hint: 'Ctrl+Shift+U', disabled: !has, run: () => this.command('read-aloud') },
      '-',
      { label: 'Gjenkjenn tekst (OCR) …', disabled: !has, run: () => this.command('ocr') },
      { label: 'Eksporter til Word (.docx) …', disabled: !has, run: () => this.command('export-docx') },
      { label: 'Lagre sider som bilder …', disabled: !has, run: () => this.command('export-images') },
      { label: 'Gjør filen mindre …', disabled: !has, run: () => this.command('compress') },
      '-',
      { label: 'Sladd (fjern innhold permanent)', disabled: !has, run: () => this.command('redact') },
      { label: 'Passord og beskyttelse …', disabled: !has, run: () => this.command('security') },
      { label: 'Flat ut merknader og skjema', disabled: !has, run: () => this.command('flatten') },
      '-',
      { label: 'Skriv ut …', hint: 'Ctrl+P', disabled: !has, run: () => this.command('print') },
      { label: 'Masseutskrift …', hint: 'Ctrl+Shift+P', run: () => this.command('batch-print') },
      '-',
      { label: 'Dokumentegenskaper …', hint: 'Ctrl+D', disabled: !has, run: () => this.command('properties') },
      { label: 'Hurtigtaster', hint: 'F1', run: () => this.command('shortcuts') },
    ]);
  }

  // ---------- Markeringsverktøy ----------
  setTool(mode) {
    if (this.redactor.active) this.redactor.toggle(false);
    this.tool = mode;
    if (this.active) this.applyToolToTab(this.active);
    this.updateUi();
  }

  applyToolToTab(tab) {
    if (!tab?.viewer?.pdfDocument) return;
    const p = this.toolParams;
    tab.setEditorMode(this.tool);
    // Standardverdier for nye markeringer.
    tab.setEditorParam(AEP.HIGHLIGHT_COLOR, p.highlightColor);
    tab.setEditorParam(AEP.HIGHLIGHT_THICKNESS, p.highlightThickness);
    tab.setEditorParam(AEP.INK_COLOR, p.inkColor);
    tab.setEditorParam(AEP.INK_THICKNESS, p.inkThickness);
    tab.setEditorParam(AEP.INK_OPACITY, p.inkOpacity);
    tab.setEditorParam(AEP.FREETEXT_COLOR, p.textColor);
    tab.setEditorParam(AEP.FREETEXT_SIZE, p.textSize);
    if (this.tool === AET.STAMP && this.stampRequested) {
      this.stampRequested = false;
      tab.setEditorParam(AEP.CREATE, undefined);
    }
  }

  setToolParam(key, type, value) {
    this.toolParams[key] = value;
    this.set('toolParams', this.toolParams);
    this.active?.setEditorParam(type, value);
    this.renderToolOptions();
  }

  renderToolOptions() {
    const box = $('#tooloptions');
    const inline = $('#toolinline');
    const p = this.toolParams;
    const swatches = (colors, current, key, type) => el('div', { class: 'swatches' },
      ...colors.map(([name, c]) => el('button', {
        class: `swatch ${current.toLowerCase() === c.toLowerCase() ? 'active' : ''}`, title: name, style: { background: c },
        onclick: () => this.setToolParam(key, type, c),
      })),
      (() => {
        const input = el('input', { type: 'color', value: current.length === 7 ? current : '#000000', title: 'Egendefinert farge' });
        input.addEventListener('change', () => this.setToolParam(key, type, input.value));
        return input;
      })());
    const range = (label, min, max, step, value, key, type, fmt = (v) => v) => {
      const out = el('span', { class: 'range-val' }, fmt(value));
      const input = el('input', { type: 'range', min, max, step, value });
      input.addEventListener('input', () => { out.textContent = fmt(+input.value); });
      input.addEventListener('change', () => this.setToolParam(key, type, +input.value));
      return el('label', { class: 'range-field' }, el('span', {}, label), input, out);
    };
    const hlColors = [['Gul', '#FFFF98'], ['Grønn', '#53FFBC'], ['Blå', '#80EBFF'], ['Rosa', '#FFCBE6'], ['Rød', '#FF4F5F']];
    const penColors = [['Svart', '#000000'], ['Rød', '#E0242B'], ['Blå', '#1F5FD1'], ['Grønn', '#1E8E3E'], ['Oransje', '#F28C28']];
    // Sladding får egen rad; de andre verktøyene viser valgene inne i verktøylinjen.
    const redacting = this.active && (this.redactor.active || this.redactor.hasMarks(this.active));
    box.hidden = !redacting;
    box.replaceChildren(...(redacting ? this.redactor.optionsBar(this.active) : []));
    let content = null;
    if (redacting) {
      content = null;
    } else if (this.tool === AET.HIGHLIGHT) {
      content = [swatches(hlColors, p.highlightColor, 'highlightColor', AEP.HIGHLIGHT_COLOR),
        range('Frihånd', 8, 24, 1, p.highlightThickness, 'highlightThickness', AEP.HIGHLIGHT_THICKNESS)];
    } else if (this.tool === AET.INK) {
      content = [swatches(penColors, p.inkColor, 'inkColor', AEP.INK_COLOR),
        range('Tykkelse', 1, 20, 1, p.inkThickness, 'inkThickness', AEP.INK_THICKNESS),
        range('Dekkevne', 0.1, 1, 0.05, p.inkOpacity, 'inkOpacity', AEP.INK_OPACITY, (v) => `${Math.round(v * 100)} %`)];
    } else if (this.tool === AET.FREETEXT) {
      content = [swatches(penColors, p.textColor, 'textColor', AEP.FREETEXT_COLOR),
        range('Størrelse', 6, 72, 1, p.textSize, 'textSize', AEP.FREETEXT_SIZE, (v) => `${v} pt`)];
    } else if (this.tool === AET.STAMP) {
      content = [button('Velg bilde …', () => this.active?.setEditorParam(AEP.CREATE, undefined), { title: 'PNG, JPG, SVG eller WebP. Dra hjørnene for å endre størrelse.' })];
    }
    inline.replaceChildren(...(content && this.active ? content : []));
  }

  onEditorState(tab, details) {
    if (tab !== this.active) return;
    this.editorDetails = details;
    this.syncUndoButtons();
  }

  // Angre gjelder først markeringer i pdf.js, deretter endringer som skrev om filen (sider, OCR osv.).
  syncUndoButtons() {
    const tab = this.active;
    $('#btn-undo').disabled = !tab || !(this.editorDetails?.hasSomethingToUndo || tab.canUndoStructure);
    $('#btn-redo').disabled = !tab || !(this.editorDetails?.hasSomethingToRedo || tab.canRedoStructure);
  }

  onEditorModeChanged(tab, mode) {
    // pdf.js kan selv bytte modus (f.eks. dobbeltklikk på en markering).
    if (tab === this.active && mode !== this.tool && mode !== AET.DISABLE) {
      this.tool = mode;
      this.updateUi();
    }
  }

  // ---------- Søk ----------
  buildFindbar() {
    const opt = (key, label) => {
      const cb = el('input', { type: 'checkbox', checked: this.findOpts[key] });
      cb.addEventListener('change', () => {
        this.findOpts[key] = cb.checked;
        this.runFind(key === 'highlightAll' ? 'highlightallchange' : 'casesensitivitychange');
      });
      return el('label', { class: 'find-opt' }, cb, label);
    };
    $('#findbar').replaceChildren(
      el('div', { class: 'find-row' },
        el('span', { id: 'find-count', class: 'find-count' }),
        el('button', { class: 'icon-btn', title: 'Forrige (Shift+Enter)', onclick: () => this.runFind('again', true), html: icon('chevUp', 16) }),
        el('button', { class: 'icon-btn', title: 'Neste (Enter)', onclick: () => this.runFind('again', false), html: icon('chevDown', 16) }),
        el('button', { class: 'icon-btn', title: 'Lukk (Esc)', onclick: () => this.closeFind(), html: icon('x', 16) })),
      el('div', { class: 'find-row find-opts' },
        opt('highlightAll', 'Uthev alle'), opt('caseSensitive', 'Skill store/små'), opt('entireWord', 'Hele ord'), opt('matchDiacritics', 'Skill aksenter')));
  }

  openFind() {
    if (!this.active) return;
    this.findOpen = true;
    $('#findbar').hidden = false;
    const input = $('#find-input');
    const sel = window.getSelection()?.toString().trim();
    if (sel && sel.length < 100 && !sel.includes('\n')) { input.value = sel; this.runFind(''); }
    input.focus();
    input.select();
  }

  closeFind() {
    this.findOpen = false;
    $('#findbar').hidden = true;
    $('#find-count').textContent = '';
    $('#find-input').value = '';
    $('#find-input').classList.remove('notfound');
    for (const t of this.tabs) t.closeFind();
    this.active?.container.focus();
  }

  runFind(type, findPrevious = false) {
    const q = $('#find-input').value;
    if (!this.active) return;
    if (!q) { $('#find-count').textContent = 'Skriv for å søke'; this.active.closeFind(); return; }
    this.active.find(q, { type, findPrevious, ...this.findOpts });
  }

  onFindCount(tab, { current, total }) {
    if (tab !== this.active) return;
    $('#find-count').textContent = total ? `${current} av ${total}` : '';
  }

  onFindState(tab, state, matchesCount) {
    if (tab !== this.active) return;
    const c = $('#find-count');
    $('#find-input').classList.toggle('notfound', state === 1);
    if (state === 1) c.textContent = 'Ingen treff';
    else if (state === 2) c.textContent = matchesCount?.total ? `Fortsetter … ${matchesCount.current} av ${matchesCount.total}` : 'Fortsetter fra start';
    else if (matchesCount?.total) c.textContent = `${matchesCount.current} av ${matchesCount.total}`;
  }

  // ---------- Navigasjon og zoom ----------
  goToPage(value) {
    const tab = this.active;
    if (!tab) return;
    const v = String(value).trim();
    let n = parseInt(v, 10);
    if (String(n) !== v) {
      const byLabel = tab.viewer.pageLabelToPageNumber?.(v);
      if (byLabel) n = byLabel;
    }
    if (n >= 1 && n <= tab.pageCount) tab.viewer.currentPageNumber = n;
    else toast(`Siden finnes ikke (1–${tab.pageCount})`, { type: 'error' });
    tab.container.focus();
  }

  setZoom(value) {
    const v = this.active?.viewer;
    if (!v) return;
    v.currentScaleValue = String(value);
    this.updateUi();
  }

  // ---------- Presentasjon ----------
  async togglePresentation() {
    const tab = this.active;
    if (!tab) return;
    if (this.presenting) {
      const prev = this.presenting;
      this.presenting = null;
      document.body.classList.remove('presenting');
      window.api.setFullScreen(false);
      tab.viewer.scrollMode = prev.scrollMode;
      tab.viewer.spreadMode = prev.spreadMode;
      setTimeout(() => { tab.viewer.currentScaleValue = prev.scale; tab.viewer.currentPageNumber = prev.page; }, 250);
      return;
    }
    this.presenting = { scrollMode: tab.viewer.scrollMode, spreadMode: tab.viewer.spreadMode, scale: tab.viewer.currentScaleValue, page: tab.currentPage };
    this.setTool(AET.NONE);
    document.body.classList.add('presenting');
    window.api.setFullScreen(true);
    tab.viewer.scrollMode = ScrollMode.PAGE;
    tab.viewer.spreadMode = SpreadMode.NONE;
    const page = tab.currentPage;
    setTimeout(() => { tab.viewer.currentScaleValue = 'page-fit'; tab.viewer.currentPageNumber = page; tab.container.focus(); }, 300);
    toast('Presentasjon: piltaster/klikk for å bla, Esc for å avslutte', { timeout: 2500 });
  }

  // ---------- Status ----------
  onTabState(tab) { if (tab === this.active) this.updateUi(); }
  onDirtyChanged(tab) {
    this.renderTabs();
    if (tab === this.active) this.updateUi();
  }

  updateUi() {
    const tab = this.active;
    const has = !!tab?.viewer?.pdfDocument;
    document.body.classList.toggle('has-doc', has);
    document.body.classList.toggle('sidebar-open', this.settings.sidebarOpen !== false);
    for (const b of document.querySelectorAll('.needs-doc, .tool-btn, #navpill button')) b.disabled = !has;
    for (const b of document.querySelectorAll('.tool-btn')) b.classList.toggle('active', has && !this.redactor.active && TOOLS.find((t) => t.key === b.dataset.tool)?.mode === this.tool);
    $('#btn-redact').disabled = !has;
    $('#btn-redact').classList.toggle('active', has && this.redactor.active);
    $('#btn-sidebar').classList.toggle('active', this.settings.sidebarOpen !== false);
    const pageInput = $('#page-input');
    if (document.activeElement !== pageInput) pageInput.value = has ? (tab.viewer.currentPageLabel || tab.currentPage) : '';
    $('#page-count').textContent = has ? `av ${tab.pageCount}` : '';
    if (has) {
      $('#zoom-btn').textContent = `${Math.round(tab.viewer.currentScale * 100)} %`;
      const sv = String(tab.viewer.currentScaleValue);
      $('#pill-fitw').classList.toggle('on', sv === 'page-width');
      $('#pill-fitp').classList.toggle('on', sv === 'page-fit');
      $('#pill-prev').disabled = tab.currentPage <= 1;
      $('#pill-next').disabled = tab.currentPage >= tab.pageCount;
    }
    this.syncUndoButtons();
    window.api.setTitle(has ? `${tab.dirty ? '• ' : ''}${tab.name} – PDF-leser` : 'PDF-leser');
    this.renderToolOptions();
    this.renderStatus();
  }

  renderStatus() {
    const tab = this.active;
    const slot = $('#pill-form');
    if (!slot) return;
    slot.replaceChildren(...(tab?.hasForm ? [el('span', { class: 'pill-chip', title: 'Klikk i feltene for å fylle ut, og lagre for å beholde svarene. Feltene kan bare fylles ut med verktøyet «Velg og les». Skript i skjemaet kjøres ikke.' }, 'Skjema')] : []));
  }

  // ---------- Høyreklikkmenyer ----------
  docContextMenu(e) {
    const tab = this.active;
    if (!tab?.viewer?.pdfDocument || this.presenting) return;
    if (e.target.closest('input, textarea, [contenteditable="true"], .editToolbar')) return;
    e.preventDefault();
    const sel = window.getSelection();
    const text = sel && !sel.isCollapsed && tab.container.contains(sel.anchorNode) ? sel.toString().trim() : '';
    const pageDiv = e.target.closest('.page');
    const pageNo = pageDiv ? +pageDiv.dataset.pageNumber : tab.currentPage;
    // Merknad under pekeren (fra filen)?
    const annot = document.elementsFromPoint(e.clientX, e.clientY)
      .map((x) => x.closest?.('.annotationLayer section[data-annotation-id]')).find(Boolean);
    const items = [];
    if (text) {
      const short = text.length > 28 ? text.slice(0, 26) + '…' : text;
      items.push(
        { label: 'Kopier', hint: 'Ctrl+C', run: () => navigator.clipboard.writeText(sel.toString()) },
        '-',
        { label: 'Overstryk', run: () => this.markSelection('highlight') },
        { label: 'Stryk over', run: () => this.markSelection('strike') },
        { label: 'Understrek', run: () => this.markSelection('underline') },
        { label: 'Merk for sladding', run: () => { this.redactor.addSelection(tab); if (!this.redactor.active) this.updateUi(); } },
        '-',
        { label: `Søk etter «${short.replace(/\s+/g, ' ')}»`, run: () => { $('#find-input').value = text.replace(/\s+/g, ' '); this.openFind(); this.runFind(''); } },
      );
    } else {
      items.push(
        { label: 'Forrige side', disabled: tab.currentPage <= 1, run: () => tab.viewer.previousPage() },
        { label: 'Neste side', disabled: tab.currentPage >= tab.pageCount, run: () => tab.viewer.nextPage() },
        '-',
        { label: 'Tilpass bredde', run: () => this.setZoom('page-width') },
        { label: 'Hel side', run: () => this.setZoom('page-fit') },
        '-',
        { label: 'Merk all tekst på siden', run: () => {
          const tl = tab.container.querySelector(`.page[data-page-number="${pageNo}"] .textLayer`);
          if (tl) { const r = document.createRange(); r.selectNodeContents(tl); sel.removeAllRanges(); sel.addRange(r); }
        } },
        '-',
        { header: `Side ${pageNo}` },
        ...this.pageMenuItems(tab, pageNo),
      );
    }
    if (annot) {
      const type = [...annot.classList].find((c) => c.endsWith('Annotation'))?.replace('Annotation', '') || 'merknad';
      const names = { strikeout: 'overstrykingen', underline: 'understrekingen', highlight: 'overstrykningen', squiggly: 'bølgestreken', text: 'notatet', freeText: 'tekstboksen', ink: 'tegningen', stamp: 'stempelet' };
      if (!['link', 'widget', 'popup'].includes(type)) {
        // Øverst, så man ikke treffer «Slett siden» ved et uhell.
        items.unshift({ label: `Slett ${names[type] || 'merknaden'}`, run: () => removeAnnotation(tab, pageNo - 1, annot.dataset.annotationId) }, '-');
      }
    }
    popupMenu({ x: e.clientX, y: e.clientY }, items);
  }

  pageMenuItems(tab, n) {
    return [
      { label: 'Roter siden med klokka', run: () => pageOp(this, tab, 'rotate-cw', n) },
      { label: 'Roter siden mot klokka', run: () => pageOp(this, tab, 'rotate-ccw', n) },
      { label: 'Dupliser siden', run: () => pageOp(this, tab, 'duplicate', n) },
      { label: 'Sett inn tom side etter', run: () => pageOp(this, tab, 'blank-after', n) },
      { label: 'Lagre siden som egen fil …', run: () => pageOp(this, tab, 'extract', n) },
      { label: 'Skriv ut siden …', run: () => openPrint(this, tab, { page: n }) },
      '-',
      { label: 'Slett siden', disabled: tab.pageCount <= 1, run: () => pageOp(this, tab, 'delete', n) },
    ];
  }

  thumbMenu(e, tab, n) {
    popupMenu({ x: e.clientX, y: e.clientY }, [
      { header: `Side ${n}` },
      { label: 'Gå til siden', run: () => { tab.viewer.currentPageNumber = n; } },
      '-',
      ...this.pageMenuItems(tab, n),
      '-',
      { label: 'Organiser alle sider …', run: () => openOrganizer(this, tab) },
    ]);
  }

  deleteAnnotation(tab, pageIndex, id) {
    return removeAnnotation(tab, pageIndex, id);
  }

  // Overstryk / stryk over / understrek markert tekst (fra høyreklikk eller hurtigtast).
  markSelection(kind) {
    const tab = this.active;
    if (!tab) return;
    if (kind === 'highlight') {
      tab.editingAction('highlightSelection');
      return;
    }
    const lines = tab.selectionLines(kind);
    if (!lines.length) { toast('Merk tekst først', { type: 'error' }); return; }
    window.getSelection().removeAllRanges();
    addTextMarkup(tab, kind, lines, kind === 'strike' ? [0.86, 0.13, 0.13] : [0.12, 0.37, 0.82]);
  }

  // ---------- Globale hendelser ----------
  bindGlobalEvents() {
    $('#stage').addEventListener('contextmenu', (e) => { if (!e.target.closest('.thumb')) this.docContextMenu(e); });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.applyTheme());

    // Dra og slipp filer.
    let dragDepth = 0;
    const dz = $('#dropzone');
    const isFileDrag = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
    window.addEventListener('dragenter', (e) => { if (!isFileDrag(e)) return; dragDepth++; dz.hidden = false; });
    window.addEventListener('dragleave', (e) => { if (!isFileDrag(e)) return; if (--dragDepth <= 0) { dragDepth = 0; dz.hidden = true; } });
    window.addEventListener('dragover', (e) => { if (isFileDrag(e)) e.preventDefault(); });
    window.addEventListener('drop', (e) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      dragDepth = 0; dz.hidden = true;
      if (document.querySelector('.modal-backdrop')) return; // dialoger håndterer egne slipp
      const dropped = [...e.dataTransfer.files];
      const images = dropped.filter((f) => isImageName(f.name));
      const paths = dropped.filter((f) => /\.pdf$/i.test(f.name)).map((f) => window.api.pathForFile(f));
      if (paths.length) this.openPaths(paths);
      if (images.length) openImagesToPdf(this, images.map((f) => ({ name: f.name, blob: f })));
      if (!paths.length && !images.length) toast('Bare PDF-filer og bilder kan åpnes', { type: 'error' });
    });

    document.addEventListener('keydown', (e) => {
      const tab = this.active;
      const typing = e.target.closest?.('input, textarea, select, [contenteditable="true"]');
      if (document.querySelector('.modal-backdrop')) return;
      // Ctrl+Z / Ctrl+Y for endringer som skrev om filen. Markeringer angres av pdf.js selv.
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !typing && tab) {
        const k = e.key.toLowerCase();
        const undo = k === 'z' && !e.shiftKey, redo = k === 'y' || (k === 'z' && e.shiftKey);
        if (undo && !this.editorDetails?.hasSomethingToUndo && tab.canUndoStructure) { e.preventDefault(); this.command('undo'); return; }
        if (redo && !this.editorDetails?.hasSomethingToRedo && tab.canRedoStructure) { e.preventDefault(); this.command('redo'); return; }
      }
      if (e.key === 'Escape') {
        if (this.presenting) { e.preventDefault(); this.togglePresentation(); return; }
        if (this.findOpen && !typing) { this.closeFind(); return; }
        if (this.redactor.active && !typing) { this.redactor.toggle(false); return; }
        if (this.tool !== AET.NONE && !typing) { this.setTool(AET.NONE); return; }
      }
      if (!tab || typing) return;
      if (e.ctrlKey && e.key === 'Tab') {
        e.preventDefault();
        const i = this.tabs.indexOf(tab);
        this.activate(this.tabs[(i + (e.shiftKey ? -1 : 1) + this.tabs.length) % this.tabs.length]);
        return;
      }
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const v = tab.viewer;
      const pageMode = v.scrollMode === ScrollMode.PAGE || this.presenting;
      const fitsVert = tab.container.scrollHeight <= tab.container.clientHeight + 2;
      switch (e.key) {
        case 'ArrowRight': if (pageMode || v.scrollMode === ScrollMode.VERTICAL && tab.container.scrollWidth <= tab.container.clientWidth + 2) { v.nextPage(); e.preventDefault(); } break;
        case 'ArrowLeft': if (pageMode || v.scrollMode === ScrollMode.VERTICAL && tab.container.scrollWidth <= tab.container.clientWidth + 2) { v.previousPage(); e.preventDefault(); } break;
        case 'ArrowDown': if (pageMode && fitsVert) { v.nextPage(); e.preventDefault(); } break;
        case 'ArrowUp': if (pageMode && fitsVert) { v.previousPage(); e.preventDefault(); } break;
        case 'PageDown': case ' ': if (pageMode) { v.nextPage(); e.preventDefault(); } break;
        case 'PageUp': if (pageMode) { v.previousPage(); e.preventDefault(); } break;
        case 'Home': v.currentPageNumber = 1; e.preventDefault(); break;
        case 'End': v.currentPageNumber = tab.pageCount; e.preventDefault(); break;
        default: break;
      }
    });

    // I presentasjon: klikk venstre/høyre halvdel for å bla.
    document.addEventListener('click', (e) => {
      if (!this.presenting || !this.active || e.target.closest('a, .annotationLayer section')) return;
      if (e.clientX > window.innerWidth / 2) this.active.viewer.nextPage(); else this.active.viewer.previousPage();
    });

    window.addEventListener('blur', closePopups);
    window.addEventListener('resize', closePopups);
    setInterval(() => this.rememberPosition(this.active), 15000);
  }

  // ---------- Kommandoer (fra meny, knapper og hurtigtaster) ----------
  async command(cmd, arg) {
    const tab = this.active;
    const typing = document.activeElement?.closest?.('input, textarea, [contenteditable="true"]');
    switch (cmd) {
      case 'open': return this.openDialog();
      case 'open-paths': return this.openPaths(arg);
      case 'save': return tab?.save();
      case 'save-as': return tab?.saveAs();
      case 'close-tab': return this.closeTab();
      case 'print': return tab && openPrint(this, tab);
      case 'batch-print': return openBatchPrint(this);
      case 'properties': return tab && openProperties(this, tab);
      case 'reveal': return tab?.path && window.api.reveal(tab.path);
      case 'undo':
        if (typing) return document.execCommand('undo');
        if (!tab) return;
        if (this.editorDetails?.hasSomethingToUndo) return tab.editingAction('undo');
        if (tab.canUndoStructure) { await tab.undoStructure(); this.editorDetails = null; this.syncUndoButtons(); }
        return;
      case 'redo':
        if (typing) return document.execCommand('redo');
        if (!tab) return;
        if (this.editorDetails?.hasSomethingToRedo) return tab.editingAction('redo');
        if (tab.canRedoStructure) { await tab.redoStructure(); this.editorDetails = null; this.syncUndoButtons(); }
        return;
      case 'find': return this.openFind();
      case 'goto': {
        const p = $('#page-input');
        if (tab) { p.focus(); p.select(); }
        return;
      }
      case 'zoom-in': return tab?.viewer.increaseScale();
      case 'zoom-out': return tab?.viewer.decreaseScale();
      case 'zoom': return this.setZoom(arg);
      case 'rotate': if (tab) tab.viewer.pagesRotation = (tab.viewer.pagesRotation + arg + 360) % 360; return;
      case 'toggle-sidebar':
        this.set('sidebarOpen', this.settings.sidebarOpen === false);
        this.updateUi();
        setTimeout(() => this.active?.viewer.update(), 220);
        return;
      case 'presentation': return this.togglePresentation();
      case 'organize': return tab && openOrganizer(this, tab);
      case 'merge': return openMerge(this);
      case 'split': return tab && openSplit(this, tab);
      case 'extract': return tab && openExtract(this, tab);
      case 'ocr': return tab && openOcr(this, tab);
      case 'export-docx': return tab && openDocxExport(this, tab);
      case 'compress': return tab && openCompress(this, tab);
      case 'security': return tab && openSecurity(this, tab);
      case 'flatten': return tab && flattenTab(this, tab);
      case 'images-to-pdf': return openImagesToPdf(this);
      case 'stamp': return tab && openStamp(this, tab);
      case 'export-images': return tab && openExportImages(this, tab);
      case 'crop': return tab && openCrop(this, tab);
      case 'read-aloud': return tab && this.reader.start(tab);
      case 'ruler': this.set('ruler', !this.settings.ruler); return setReadingRuler(this.settings.ruler);
      case 'redact': return tab && this.redactor.toggle(true);
      case 'shortcuts': return this.showShortcuts();
      case 'about': return this.showAbout();
      default: console.warn('Ukjent kommando', cmd);
    }
  }

  showShortcuts() {
    const rows = [
      ['Ctrl+O', 'Åpne'], ['Ctrl+S / Ctrl+Shift+S', 'Lagre / Lagre som'], ['Ctrl+W', 'Lukk fane'], ['Ctrl+Tab', 'Neste fane'],
      ['Ctrl+P', 'Skriv ut'], ['Ctrl+Shift+P', 'Masseutskrift'], ['Ctrl+F', 'Søk'], ['Enter / Shift+Enter', 'Neste / forrige treff'],
      ['Ctrl+G', 'Gå til side'], ['Home / End', 'Første / siste side'], ['Ctrl + musehjul', 'Zoom'],
      ['Ctrl+0 / Ctrl+1 / Ctrl+2', 'Faktisk størrelse / hel side / sidebredde'], ['Ctrl+R / Ctrl+Shift+R', 'Roter visning'],
      ['F4', 'Sidepanel'], ['F5', 'Presentasjon'], ['F11', 'Fullskjerm'], ['Ctrl+Z / Ctrl+Y', 'Angre / gjør om markering'],
      ['Delete', 'Slett valgt markering'], ['Esc', 'Tilbake til «Velg og les»'], ['Ctrl+Shift+O', 'Organiser sider'], ['Ctrl+Shift+M', 'Slå sammen'],
    ];
    const m = modal({ title: 'Hurtigtaster' });
    m.body.append(el('table', { class: 'kbd-table' }, ...rows.map(([k, d]) => el('tr', {}, el('td', {}, ...k.split(' / ').flatMap((x, i) => [i ? ' / ' : '', el('kbd', {}, x)])), el('td', {}, d)))));
    m.footer.append(button('Lukk', () => m.close(), { primary: true }));
  }

  showAbout() {
    const m = modal({ title: 'Om PDF-leser' });
    m.body.append(
      el('p', {}, IS_WEB ? 'Nettversjonen av PDF-leser. Filene behandles i nettleseren og sendes ikke til noen server.' : 'PDF-leser for Windows.'),
      el('p', { class: 'muted' }, `Bygget på pdf.js ${pdfjsLib.version} (Mozilla), pdf-lib, Tesseract OCR og MuPDF (sladding, AGPL-3.0).`));
    m.footer.append(button('Lukk', () => m.close(), { primary: true }));
  }
}

const app = new App();
window.pdfApp = app; // for feilsøking
app.init().catch((err) => {
  console.error(err);
  document.body.append(el('pre', { class: 'fatal' }, String(err.stack || err)));
});

