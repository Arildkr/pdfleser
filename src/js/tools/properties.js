// Dokumentegenskaper: vis informasjon og rediger tittel, forfatter, emne og nøkkelord.
import { loadLib } from './pages.js';
import { el, modal, button, toast, formatBytes } from '../ui.js';

function pdfDate(s) {
  if (!s) return '';
  const m = String(s).match(/D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?/);
  if (!m) return String(s);
  const d = new Date(+m[1], (+m[2] || 1) - 1, +m[3] || 1, +m[4] || 0, +m[5] || 0);
  return d.toLocaleString('nb-NO', { dateStyle: 'long', timeStyle: 'short' });
}

export async function openProperties(app, tab) {
  const { info, metadata } = await tab.doc.getMetadata();
  const page1 = await tab.doc.getPage(tab.currentPage);
  const [x0, y0, x1, y1] = page1.view;
  const wMm = Math.round((x1 - x0) * 25.4 / 72), hMm = Math.round((y1 - y0) * 25.4 / 72);
  const stat = tab.path ? await window.api.stat(tab.path).catch(() => null) : null;
  const perms = await tab.doc.getPermissions().catch(() => null);

  const input = (v) => el('input', { type: 'text', value: v || '' });
  const title = input(metadata?.get('dc:title') || info.Title);
  const author = input(metadata?.get('dc:creator') || info.Author);
  const subject = input(info.Subject);
  const keywords = input(info.Keywords);

  const row = (k, v) => (v ? el('tr', {}, el('th', {}, k), el('td', {}, v)) : null);
  const m = modal({ title: 'Dokumentegenskaper', wide: true });
  m.body.append(
    el('div', { class: 'form-grid' },
      el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Tittel'), title),
      el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Forfatter'), author),
      el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Emne'), subject),
      el('label', { class: 'field' }, el('span', { class: 'field-label' }, 'Nøkkelord'), keywords)),
    el('table', { class: 'props-table' },
      row('Fil', !tab.path ? '(ikke lagret)' : window.api.isWeb ? [tab.name, window.api.displayFolder?.(tab.path)].filter(Boolean).join(' · ') : tab.path),
      row('Filstørrelse', stat ? formatBytes(stat.size) : formatBytes(tab.bytes.length)),
      row('Sider', String(tab.pageCount)),
      row(`Sidestørrelse (side ${tab.currentPage})`, `${wMm} × ${hMm} mm${paperName(wMm, hMm)}`),
      row('Opprettet', pdfDate(info.CreationDate)),
      row('Endret', pdfDate(info.ModDate)),
      row('Program', info.Creator),
      row('PDF-produsent', info.Producer),
      row('PDF-versjon', info.PDFFormatVersion),
      row('Rask nettvisning', info.IsLinearized ? 'Ja' : 'Nei'),
      row('Skjemafelt', info.IsAcroFormPresent ? 'Ja' : info.IsXFAPresent ? 'Ja (XFA)' : 'Nei'),
      row('Passordbeskyttet', tab.password ? 'Ja' : 'Nei'),
      row('Begrensninger', perms ? 'Ja – dokumentet har bruksbegrensninger' : 'Ingen')));
  m.footer.append(button('Lukk', () => m.close()), button('Lagre egenskaper', save, { primary: true }));

  async function save() {
    try {
      const doc = await loadLib(await tab.getBytes(), tab.name, tab.password);
      doc.setTitle(title.value);
      doc.setAuthor(author.value);
      doc.setSubject(subject.value);
      doc.setKeywords(keywords.value.split(/[,;]\s*/).filter(Boolean));
      doc.setModificationDate(new Date());
      await tab.replaceBytes(await doc.save());
      m.close();
      toast('Egenskapene er endret. Husk å lagre.', { type: 'success' });
    } catch (err) {
      toast(err.message, { type: 'error', timeout: 8000 });
    }
  }
}

function paperName(w, h) {
  const [a, b] = [Math.min(w, h), Math.max(w, h)];
  const known = { A3: [297, 420], A4: [210, 297], A5: [148, 210], Letter: [216, 279], Legal: [216, 356] };
  for (const [n, [x, y]] of Object.entries(known)) if (Math.abs(a - x) <= 2 && Math.abs(b - y) <= 2) return ` (${n}${w > h ? ', liggende' : ''})`;
  return '';
}
