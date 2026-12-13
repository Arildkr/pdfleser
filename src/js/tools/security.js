// Passord og beskyttelse, og «flat ut» (merknader og skjemafelt blir en fast del av siden).
import { el, modal, button, field, toast, stripPdf, basename } from '../ui.js';

export async function openSecurity(app, tab) {
  let info = { encrypted: false };
  try { info = await window.api.pdfTool('info', tab.bytes); } catch { /* vis skjemaet likevel */ }
  const m = modal({ title: `Passord og beskyttelse – ${tab.name}` });

  if (info.encrypted) {
    m.body.append(el('div', { class: 'notice' },
      el('strong', {}, 'Dokumentet er beskyttet. '),
      info.needsPassword
        ? 'Det krever passord for å åpnes.'
        : 'Det kan åpnes uten passord, men har begrensninger (for eksempel mot utskrift, kopiering eller endringer).',
      el('div', { class: 'notice-actions' }, button('Fjern beskyttelsen', async () => {
        try {
          const open = await window.api.pdfTool('unlock', await tab.getBytes(), { password: tab.password || undefined });
          m.close();
          await tab.replaceBytes(open);
          tab.password = null;
          toast('Beskyttelsen er fjernet. Lagre for å beholde endringen.', { type: 'success' });
        } catch (err) { toast(`Kunne ikke fjerne beskyttelsen: ${err.message}`, { type: 'error', timeout: 8000 }); }
      }, { primary: true }))));
  }

  const pw1 = el('input', { type: 'password', class: 'wide', autocomplete: 'new-password' });
  const pw2 = el('input', { type: 'password', class: 'wide', autocomplete: 'new-password' });
  const noPrint = el('input', { type: 'checkbox' });
  const noCopy = el('input', { type: 'checkbox' });
  const noEdit = el('input', { type: 'checkbox' });
  m.body.append(
    el('h3', { class: 'section-title' }, info.encrypted ? 'Ny beskyttelse' : 'Beskytt med passord'),
    field('Passord for å åpne filen', pw1, 'La feltet stå tomt hvis alle skal kunne åpne filen, men du vil begrense hva de kan gjøre.'),
    field('Gjenta passordet', pw2),
    el('label', { class: 'check' }, noPrint, 'Hindre utskrift'),
    el('label', { class: 'check' }, noCopy, 'Hindre kopiering av tekst og bilder'),
    el('label', { class: 'check' }, noEdit, 'Hindre endringer (sider, merknader og skjema)'),
    el('p', { class: 'muted' }, 'Begrensningene følges av vanlige PDF-lesere, men kan omgås med spesialverktøy. Passordet for å åpne filen gir ekte kryptering (AES-256).'));
  const go = button('Lagre beskyttet kopi …', protect, { primary: true });
  m.footer.append(button('Avbryt', () => m.close()), go);

  async function protect() {
    const restrict = noPrint.checked || noCopy.checked || noEdit.checked;
    if (pw1.value !== pw2.value) return toast('Passordene er ikke like.', { type: 'error' });
    if (!pw1.value && !restrict) return toast('Skriv inn et passord, eller velg minst én begrensning.', { type: 'error' });
    if (pw1.value.includes(',')) return toast('Passordet kan ikke inneholde komma.', { type: 'error' });
    // Eierpassordet trengs for å endre begrensningene; brukeren trenger ikke kjenne det.
    const owner = Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, '0')).join('');
    try {
      const data = await window.api.pdfTool('protect', await tab.getBytes(), {
        password: tab.password || undefined, userPassword: pw1.value, ownerPassword: owner,
        allowPrint: !noPrint.checked, allowCopy: !noCopy.checked, allowEdit: !noEdit.checked,
      });
      const target = await window.api.saveDialog(`${stripPdf(tab.name)} (beskyttet).pdf`);
      if (!target) return;
      await window.api.writeFile(target, data);
      m.close();
      toast(`Lagret ${basename(target)}${pw1.value ? '. Ta vare på passordet: det kan ikke gjenopprettes.' : ''}`, { type: 'success', timeout: 8000 });
    } catch (err) { toast(`Kunne ikke beskytte filen: ${err.message}`, { type: 'error', timeout: 8000 }); }
  }
}

// Merknader og utfylte skjemafelt blir vanlig sideinnhold, så de ser like ut overalt og ikke kan endres.
export async function flattenTab(app, tab) {
  const choice = await window.api.confirm({
    message: 'Gjøre merknader og skjemafelt til en fast del av sidene?',
    detail: 'Overstrykninger, tegninger, tekstbokser og utfylte felt kan da ikke lenger endres eller slettes. Nyttig før du sender en utfylt fil videre.',
    buttons: ['Flat ut', 'Avbryt'],
  });
  if (choice !== 0) return;
  try {
    const flat = await window.api.pdfTool('flatten', await tab.getBytes(), { password: tab.password || undefined });
    await tab.replaceBytes(flat);
    tab.password = null;
    toast('Merknader og skjemafelt er flatet ut. Lagre for å beholde endringen.', { type: 'success' });
  } catch (err) { toast(`Kunne ikke flate ut: ${err.message}`, { type: 'error', timeout: 8000 }); }
}
