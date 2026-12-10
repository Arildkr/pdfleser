// Sidepanelet «Merknader»: alle merknader i dokumentet (fra filen og ulagrede),
// med hopp til merknaden og sletting.
import { el, icon } from './ui.js';

const TYPE_NAMES = {
  Highlight: 'Overstrykning', Underline: 'Understreking', StrikeOut: 'Gjennomstreking', Squiggly: 'Bølgestrek',
  Text: 'Notat', FreeText: 'Tekstboks', Ink: 'Tegning', Stamp: 'Stempel / bilde', Square: 'Rektangel', Circle: 'Ellipse',
  Line: 'Linje', Polygon: 'Polygon', PolyLine: 'Polylinje', Caret: 'Innsettingstegn', FileAttachment: 'Vedlagt fil',
};
const EDITOR_NAMES = { highlight: 'Overstrykning', ink: 'Tegning', freetext: 'Tekstboks', stamp: 'Bilde', signature: 'Signatur' };
const TEXT_MARKUP = new Set(['Highlight', 'Underline', 'StrikeOut', 'Squiggly']);

const cssColor = (c) => (c && c.length >= 3 ? `rgb(${c[0]},${c[1]},${c[2]})` : null);

function pdfDate(s) {
  const m = /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?/.exec(s || '');
  if (!m) return '';
  return `${m[3] || '01'}.${m[2] || '01'}.${m[1]}${m[4] ? ` ${m[4]}:${m[5] || '00'}` : ''}`;
}

// Teksten under en tekstmarkering, anslått fra tekstinnholdet og firkantene.
function textUnder(textContent, quadPoints) {
  if (!quadPoints?.length) return '';
  const quads = [];
  for (let i = 0; i + 7 < quadPoints.length; i += 8) {
    const xs = [quadPoints[i], quadPoints[i + 2], quadPoints[i + 4], quadPoints[i + 6]];
    const ys = [quadPoints[i + 1], quadPoints[i + 3], quadPoints[i + 5], quadPoints[i + 7]];
    quads.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
  }
  const parts = [];
  for (const [x1, y1, x2, y2] of quads) {
    for (const it of textContent.items) {
      if (!it.str || !it.width) continue;
      const x = it.transform[4], y = it.transform[5], h = it.height || Math.abs(it.transform[3]) || 10;
      const cy = y + h * 0.35;
      if (cy < y1 || cy > y2 || x + it.width < x1 || x > x2) continue;
      const n = it.str.length;
      let a = Math.max(0, Math.round(((x1 - x) / it.width) * n));
      let b = Math.min(n, Math.round(((x2 - x) / it.width) * n));
      // Tegnbredder varierer: juster til hele ord.
      while (a > 0 && /\S/.test(it.str[a - 1]) && /\S/.test(it.str[a])) a--;
      while (b < n && /\S/.test(it.str[b - 1]) && /\S/.test(it.str[b])) b++;
      if (b > a) parts.push(it.str.slice(a, b));
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

export class AnnotPanel {
  constructor(tab) {
    this.tab = tab;
    this.list = el('div', { class: 'annot-list' });
    this.editors = new Set();
    this.stale = true;
    this.fileAnnots = null;
  }

  // Følg med på ulagrede markeringer (pdf.js-redigerere) via annotationStorage.
  watch(doc) {
    this.editors = new Set();
    this.fileAnnots = null;
    this.stale = true;
    const st = doc.annotationStorage;
    const setValue = st.setValue.bind(st);
    const remove = st.remove.bind(st);
    st.setValue = (key, value) => {
      setValue(key, value);
      if (value?.constructor?._type) { this.editors.add(value); this.changed(); }
    };
    st.remove = (key) => {
      const v = st.getRawValue(key);
      remove(key);
      if (v && this.editors.delete(v)) this.changed();
    };
  }

  changed() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { if (!this.list.hidden) this.render(); }, 250);
  }

  get count() {
    return (this.fileAnnots?.length || 0) + [...this.editors].filter((e) => !e.isEmpty?.() && !e.deleted).length;
  }

  async loadFileAnnots() {
    const doc = this.tab.doc;
    const out = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      if (doc !== this.tab.doc) return null;
      const annots = (await page.getAnnotations({ intent: 'display' })).filter((a) => TYPE_NAMES[a.subtype]);
      if (!annots.length) continue;
      const needText = annots.some((a) => TEXT_MARKUP.has(a.subtype));
      const tc = needText ? await page.getTextContent() : null;
      for (const a of annots) {
        out.push({
          page: i, id: a.id, type: a.subtype, rect: a.rect, color: cssColor(a.color),
          text: (a.contentsObj?.str || '').trim(),
          quote: tc && TEXT_MARKUP.has(a.subtype) ? textUnder(tc, a.quadPoints) : '',
          author: a.titleObj?.str || '', date: pdfDate(a.modificationDate || a.creationDate),
        });
      }
      if (i % 25 === 0) this.list.replaceChildren(el('p', { class: 'empty' }, `Leser merknader … side ${i} av ${doc.numPages}`));
    }
    return out;
  }

  async render() {
    const tab = this.tab;
    const doc = tab.doc;
    if (!doc) return;
    if (this.stale || !this.fileAnnots) {
      this.stale = false;
      this.list.replaceChildren(el('p', { class: 'empty' }, 'Leser merknader …'));
      const res = await this.loadFileAnnots();
      if (!res || doc !== tab.doc) return;
      this.fileAnnots = res;
    }
    // pdf.js gjør merknader fra filen om til redigerere når et verktøy er aktivt.
    // Da brukes redigereren (for hopp/sletting), men informasjonen fra filen beholdes.
    const fileById = new Map(this.fileAnnots.map((a) => [a.id, a]));
    const covered = new Set();
    const items = [];
    for (const e of this.editors) {
      const fa = e.annotationElementId && fileById.get(e.annotationElementId);
      if (fa) covered.add(fa.id);
      if (e.deleted || e.isEmpty?.()) continue;
      if (fa) items.push({ ...fa, label: TYPE_NAMES[fa.type], kind: 'editor', editor: e });
      else items.push({ kind: 'editor', editor: e, unsaved: true, page: e.pageIndex + 1, label: EDITOR_NAMES[e.constructor._type] || 'Markering', color: e.color || null });
    }
    for (const fa of this.fileAnnots) if (!covered.has(fa.id)) items.push({ ...fa, label: TYPE_NAMES[fa.type], kind: 'file' });
    items.sort((a, b) => a.page - b.page || (b.rect?.[3] ?? 0) - (a.rect?.[3] ?? 0));

    if (!items.length) {
      this.list.replaceChildren(el('p', { class: 'empty' }, 'Ingen merknader ennå. Bruk overstrykning, tegning eller tekst i verktøylinjen.'));
      return;
    }
    const nodes = [];
    let lastPage = 0;
    for (const it of items) {
      if (it.page !== lastPage) { nodes.push(el('div', { class: 'annot-page' }, `Side ${it.page}`)); lastPage = it.page; }
      nodes.push(el('div', {
        class: 'annot-item', tabindex: '0', title: 'Gå til merknaden',
        onclick: () => this.goTo(it),
        onkeydown: (e) => { if (e.key === 'Enter') this.goTo(it); },
      },
      el('span', { class: 'annot-dot', style: { background: it.color || 'var(--muted)' } }),
      el('div', { class: 'annot-main' },
        el('div', { class: 'annot-type' }, it.label, it.unsaved ? el('span', { class: 'annot-unsaved' }, 'ulagret') : null),
        it.quote ? el('div', { class: 'annot-text quote' }, it.quote) : null,
        it.text ? el('div', { class: 'annot-text' }, it.text) : null,
        it.author || it.date ? el('div', { class: 'annot-meta' }, [it.author, it.date].filter(Boolean).join(' · ')) : null),
      el('button', {
        class: 'icon-btn annot-del', title: 'Slett merknaden',
        onclick: (e) => { e.stopPropagation(); this.remove(it); },
        html: icon('trash', 15),
      })));
    }
    this.list.replaceChildren(...nodes);
  }

  goTo(it) {
    const { viewer } = this.tab;
    if (it.kind === 'editor') {
      viewer.currentPageNumber = it.page;
      setTimeout(() => it.editor.div?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 50);
      return;
    }
    const [x1, , , y2] = it.rect;
    // Plasser merknaden omtrent en tredjedel ned i vinduet.
    const visiblePt = this.tab.container.clientHeight / (viewer.currentScale * 96 / 72);
    viewer.scrollPageIntoView({ pageNumber: it.page, destArray: [null, { name: 'XYZ' }, x1 - 20, y2 + visiblePt / 3, null] });
    // Blink merknaden når laget er tegnet.
    let tries = 0;
    const flash = () => {
      const sec = this.tab.container.querySelector(`.annotationLayer section[data-annotation-id="${it.id}"]`);
      if (sec) { sec.classList.remove('annot-flash'); void sec.offsetWidth; sec.classList.add('annot-flash'); }
      else if (++tries < 20) setTimeout(flash, 100);
    };
    flash();
  }

  remove(it) {
    if (it.kind === 'editor') { it.editor.remove(); this.changed(); return; }
    this.tab.app.deleteAnnotation(this.tab, it.page - 1, it.id);
  }
}
