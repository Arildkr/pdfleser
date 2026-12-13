// Gjør filen mindre: bilder skaleres ned og komprimeres (MuPDF), og filen skrives om.
import { el, modal, button, toast, formatBytes, stripPdf } from '../ui.js';

const PRESETS = [
  ['small', 'Minst mulig', 'Til e-post og opplasting. Bilder blir litt uskarpe ved utskrift.', { dpi: 100, quality: 60 }],
  ['normal', 'Anbefalt', 'God balanse. Ser fint ut på skjerm og ved vanlig utskrift.', { dpi: 150, quality: 75 }],
  ['high', 'Høy kvalitet', 'Mindre reduksjon, men bildene beholder mer detaljer.', { dpi: 220, quality: 85 }],
];

export async function openCompress(app, tab) {
  const s = app.settings.compress || 'normal';
  const m = modal({ title: `Gjør filen mindre – ${tab.name}` });
  const radios = PRESETS.map(([key, label, desc]) => {
    const r = el('input', { type: 'radio', name: 'compress-preset', value: key, checked: key === s });
    return el('label', { class: 'check preset' }, r, el('span', {}, el('strong', {}, label), el('span', { class: 'muted' }, ' – ' + desc)));
  });
  const result = el('div', { class: 'compress-result muted' }, 'Trykk «Beregn» for å se hvor liten filen blir.');
  let computed = null; // { key, data }
  const calc = button('Beregn', compute);
  const apply = button('Bruk i dokumentet', () => use(false), { disabled: true });
  const saveAs = button('Lagre som …', () => use(true), { primary: true, disabled: true });
  m.body.append(
    el('p', { class: 'muted' }, 'Store bilder skaleres ned og komprimeres, og filen ryddes for overflødig innhold. Tekst og vektorgrafikk endres ikke.'),
    el('div', { class: 'preset-list' }, ...radios),
    result);
  m.footer.append(calc, el('span', { class: 'tb-spacer' }), button('Avbryt', () => m.close()), apply, saveAs);
  m.body.addEventListener('change', () => { computed = null; apply.disabled = saveAs.disabled = true; calc.disabled = false; });

  const selected = () => m.body.querySelector('input[name="compress-preset"]:checked').value;

  async function compute() {
    const key = selected();
    app.set('compress', key);
    calc.disabled = true;
    result.textContent = 'Komprimerer …';
    try {
      const before = await tab.getBytes();
      const opts = PRESETS.find((p) => p[0] === key)[3];
      const r = await window.api.pdfTool('compress', before, { ...opts, password: tab.password || undefined });
      const saved = 1 - r.data.length / before.length;
      if (saved < 0.03) {
        result.replaceChildren(el('strong', {}, 'Filen blir ikke mindre. '), `Den er allerede godt komprimert (${formatBytes(before.length)}).`);
        calc.disabled = false;
        return;
      }
      computed = { key, data: r.data };
      result.replaceChildren(
        el('div', { class: 'compress-sizes' }, el('span', {}, formatBytes(before.length)), ' → ', el('strong', {}, formatBytes(r.data.length)),
          el('span', { class: 'compress-pct' }, ` (${Math.round(saved * 100)} % mindre)`)),
        r.changed ? el('div', { class: 'muted' }, `${r.changed} av ${r.images} bilder ble gjort mindre.`) : null);
      apply.disabled = saveAs.disabled = false;
    } catch (err) {
      result.textContent = `Kunne ikke komprimere: ${err.message}`;
      calc.disabled = false;
    }
  }

  async function use(asNew) {
    if (!computed) return;
    if (asNew) {
      const target = await window.api.saveDialog(`${stripPdf(tab.name)} (komprimert).pdf`);
      if (!target) return;
      await window.api.writeFile(target, computed.data);
      m.close();
      toast(`Lagret ${formatBytes(computed.data.length)}`, { type: 'success' });
      return;
    }
    m.close();
    await tab.replaceBytes(computed.data);
    toast('Filen er gjort mindre. Lagre for å beholde endringen.', { type: 'success' });
  }
}
