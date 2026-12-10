// Sladding: merk områder (dra rektangler, markert tekst eller søk) og fjern
// innholdet under dem permanent. Selve fjerningen gjøres av MuPDF i hovedprosessen.
import { el, modal, button, toast, icon, prompt } from '../ui.js';

const PAD = 0.6; // pt rundt tekstbokser, så kantene på bokstavene også forsvinner

export class Redactor {
  constructor(app) {
    this.app = app;
    this.active = false; // tegnemodus (dra rektangler)
  }

  marks(tab) { return (tab.redactions ||= []); }
  hasMarks(tab) { return !!tab?.redactions?.length; }

  // Kalles én gang per fane når visningen opprettes.
  attach(tab) {
    tab.eventBus.on('pagerendered', ({ pageNumber }) => this.drawPage(tab, pageNumber - 1));
    tab.eventBus.on('rotationchanging', () => setTimeout(() => this.drawAll(tab), 0));
    tab.container.addEventListener('pointerdown', (e) => this.onPointerDown(tab, e), true);
  }

  toggle(on = !this.active) {
    const tab = this.app.active;
    if (on && !tab) return;
    if (on) this.app.setTool(0);
    this.active = on;
    document.body.classList.toggle('redact-mode', on);
    if (tab) this.drawAll(tab);
    this.app.updateUi();
  }

  // ---------- Merking ----------
  add(tab, pageIndex, rect) {
    const [a, b, c, d] = rect;
    this.marks(tab).push({ pageIndex, rect: [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)] });
  }

  changed(tab) {
    this.drawAll(tab);
    this.app.updateUi();
  }

  addSelection(tab) {
    const lines = tab.selectionLines('redact');
    if (!lines.length) { toast('Merk tekst først', { type: 'error' }); return; }
    let n = 0;
    for (const { pageIndex, boxes } of lines) {
      for (const { rect: [x1, y1, x2, y2] } of boxes) { this.add(tab, pageIndex, [x1 - PAD, y1 - PAD, x2 + PAD, y2 + PAD]); n++; }
    }
    window.getSelection().removeAllRanges();
    this.changed(tab);
    toast(`${n} ${n === 1 ? 'område' : 'områder'} merket for sladding`);
  }

  async searchAndMark(tab) {
    const term = (await prompt('Søk og merk for sladding', 'Tekst som skal sladdes overalt i dokumentet (f.eks. et navn eller fødselsnummer):', window.getSelection()?.toString().trim() || ''))?.trim();
    if (!term) return;
    let hits;
    try {
      hits = await window.api.redactSearch(tab.bytes, term, { password: tab.password || undefined });
    } catch (err) {
      toast(`Søket feilet: ${err.message}`, { type: 'error', timeout: 8000 });
      return;
    }
    let n = 0;
    for (const { pageIndex, rects } of hits) {
      for (const [x1, y1, x2, y2] of rects) { this.add(tab, pageIndex, [x1 - PAD, y1 - PAD, x2 + PAD, y2 + PAD]); n++; }
    }
    if (!n) {
      toast(`Fant ikke «${term}». Skannede sider må ha tekstlag (kjør OCR) for å kunne søkes i.`, { type: 'error', timeout: 7000 });
      return;
    }
    this.changed(tab);
    toast(`Merket ${n} treff på ${hits.length} ${hits.length === 1 ? 'side' : 'sider'}`, { type: 'success' });
    tab.viewer.currentPageNumber = hits[0].pageIndex + 1;
  }

  clear(tab) {
    tab.redactions = [];
    this.changed(tab);
  }

  // ---------- Tegning av ventende sladdefelt ----------
  layer(tab, i) {
    const pv = tab.viewer.getPageView(i);
    if (!pv?.div) return null;
    let layer = pv.div.querySelector(':scope > .redact-layer');
    if (!layer) {
      layer = el('div', { class: 'redact-layer' });
      pv.div.append(layer);
    }
    return { pv, layer };
  }

  drawAll(tab) {
    if (!tab?.viewer?.pdfDocument) return;
    for (let i = 0; i < tab.pageCount; i++) this.drawPage(tab, i);
  }

  drawPage(tab, i) {
    const marks = (tab.redactions || []).filter((m) => m.pageIndex === i);
    const pv = tab.viewer.getPageView(i);
    if (!pv?.div) return;
    if (!marks.length && !this.active) { pv.div.querySelector(':scope > .redact-layer')?.remove(); return; }
    const { layer } = this.layer(tab, i);
    const vp = pv.viewport;
    layer.replaceChildren(...marks.map((m) => {
      const [x1, y1] = vp.convertToViewportPoint(m.rect[0], m.rect[1]);
      const [x2, y2] = vp.convertToViewportPoint(m.rect[2], m.rect[3]);
      const box = el('div', {
        class: 'redact-box',
        style: {
          left: `${(Math.min(x1, x2) / vp.width) * 100}%`, top: `${(Math.min(y1, y2) / vp.height) * 100}%`,
          width: `${(Math.abs(x2 - x1) / vp.width) * 100}%`, height: `${(Math.abs(y2 - y1) / vp.height) * 100}%`,
        },
      }, el('button', {
        class: 'redact-remove', title: 'Fjern dette sladdefeltet',
        onclick: (e) => { e.stopPropagation(); tab.redactions.splice(tab.redactions.indexOf(m), 1); this.changed(tab); },
        html: icon('x', 12),
      }));
      return box;
    }));
  }

  onPointerDown(tab, e) {
    if (!this.active || e.button !== 0 || e.target.closest('.redact-remove')) return;
    const pageDiv = e.target.closest('.page');
    if (!pageDiv) return;
    e.preventDefault();
    e.stopPropagation();
    const i = +pageDiv.dataset.pageNumber - 1;
    const { pv, layer } = this.layer(tab, i);
    const box = layer.getBoundingClientRect();
    const clamp = (v, max) => Math.max(0, Math.min(max, v));
    const sx = clamp(e.clientX - box.left, box.width), sy = clamp(e.clientY - box.top, box.height);
    const ghost = el('div', { class: 'redact-box drawing' });
    layer.append(ghost);
    let ex = sx, ey = sy;
    const move = (ev) => {
      ex = clamp(ev.clientX - box.left, box.width); ey = clamp(ev.clientY - box.top, box.height);
      Object.assign(ghost.style, {
        left: `${Math.min(sx, ex)}px`, top: `${Math.min(sy, ey)}px`, width: `${Math.abs(ex - sx)}px`, height: `${Math.abs(ey - sy)}px`,
      });
    };
    const up = () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      ghost.remove();
      if (Math.abs(ex - sx) < 4 || Math.abs(ey - sy) < 4) return;
      // Skjermpunkter → viewport (siden kan være zoomet med CSS) → PDF-koordinater.
      const vp = pv.viewport;
      const k = vp.width / box.width;
      const p1 = vp.convertToPdfPoint(sx * k, sy * k), p2 = vp.convertToPdfPoint(ex * k, ey * k);
      this.add(tab, i, [p1[0], p1[1], p2[0], p2[1]]);
      this.changed(tab);
    };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
  }

  // ---------- Verktøylinje (vises under hovedlinjen) ----------
  optionsBar(tab) {
    const n = tab.redactions?.length || 0;
    const pages = new Set((tab.redactions || []).map((m) => m.pageIndex)).size;
    return [
      el('span', { class: 'opt-label' }, 'Sladding:'),
      el('button', { class: `btn ${this.active ? 'btn-toggled' : ''}`, title: 'Dra rektangler over det som skal fjernes', onclick: () => this.toggle() },
        this.active ? 'Tegner felt …' : 'Tegn felt'),
      button('Søk og merk …', () => this.searchAndMark(tab)),
      n ? button('Fjern alle', () => this.clear(tab)) : null,
      el('span', { class: 'opt-hint' }, n
        ? `${n} felt på ${pages} ${pages === 1 ? 'side' : 'sider'} er merket, men ikke sladdet ennå.`
        : 'Dra over det som skal fjernes, eller høyreklikk markert tekst → «Merk for sladding».'),
      el('span', { class: 'opt-spacer' }),
      button('Bruk sladding …', () => this.applyDialog(tab), { danger: true, disabled: !n }),
      el('button', { class: 'icon-btn', title: 'Lukk sladding (Esc)', onclick: () => this.close(tab), html: icon('x', 16) }),
    ].filter(Boolean);
  }

  close(tab) {
    if (this.hasMarks(tab)) tab.redactions = [];
    this.toggle(false);
  }

  applyDialog(tab) {
    const marks = tab.redactions || [];
    if (!marks.length) return;
    const pages = new Set(marks.map((m) => m.pageIndex)).size;
    const meta = el('input', { type: 'checkbox', checked: true });
    const m = modal({ title: 'Bruk sladding' });
    m.body.append(
      el('p', {}, `${marks.length} felt på ${pages} ${pages === 1 ? 'side' : 'sider'} blir svarte. Alt som ligger under – tekst, bilder og streker – fjernes fra dokumentet, slik at det ikke kan kopieres, søkes i eller hentes fram igjen.`),
      el('label', { class: 'check' }, meta, 'Fjern også metadata (tittel, forfatter, programinfo)'),
      el('p', { class: 'muted' }, 'Bokmerketitler, vedlegg og skjemafelt endres ikke – sjekk dem hvis de kan inneholde det du sladder. Bruk gjerne «Lagre som» etterpå, så beholder du originalen urørt.'));
    const go = button('Sladd', run, { danger: true });
    m.footer.append(button('Avbryt', () => m.close()), go);
    setTimeout(() => go.focus());

    const self = this;
    async function run() {
      go.disabled = true;
      go.textContent = 'Sladder …';
      try {
        const byPage = new Map();
        for (const mk of marks) byPage.set(mk.pageIndex, [...(byPage.get(mk.pageIndex) || []), mk.rect]);
        const items = [...byPage].map(([pageIndex, rects]) => ({ pageIndex, rects }));
        const bytes = await tab.getBytes();
        const out = await window.api.redactApply(bytes, items, { removeMetadata: meta.checked, password: tab.password || undefined });
        m.close();
        tab.redactions = [];
        self.toggle(false);
        await tab.replaceBytes(out);
        toast(`Sladdet ${marks.length} felt. Lagre for å beholde endringen.`, {
          type: 'success', timeout: 8000, action: { label: 'Lagre som …', run: () => tab.saveAs() },
        });
      } catch (err) {
        console.error(err);
        go.disabled = false;
        go.textContent = 'Sladd';
        toast(`Sladding feilet: ${err.message}`, { type: 'error', timeout: 8000 });
      }
    }
  }
}
