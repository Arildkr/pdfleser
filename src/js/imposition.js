// Flere sider per ark og hefte: lager en ny PDF der hvert ark er én side.
// Merknader og skjemafelt bakes inn først (MuPDF), ellers ville de forsvinne når sidene
// legges inn som bilder av innholdet (pdf-lib tar bare med sideinnholdet).
import { PDFDocument, degrees } from 'pdf-lib';

const PAPER_MM = { A3: [297, 420], A4: [210, 297], A5: [148, 210], Letter: [215.9, 279.4], Legal: [215.9, 355.6] };
const MM = 72 / 25.4;
const MARGIN = 5 * MM; // samme marg som vanlig utskrift
const GAP = 6 * MM; // mellom sidene på arket

export const LAYOUTS = [
  ['1', '1 side per ark'],
  ['2', '2 sider per ark'],
  ['4', '4 sider per ark'],
  ['booklet', 'Hefte (brettes på midten)'],
];

// Liggende ark for 2 per ark og hefte.
export const layoutLandscape = (layout) => layout === '2' || layout === 'booklet';

// Rekkefølgen sidene skal ha på arkene. null = tom plass. Hvert element er ett ark (forside eller bakside).
export function sheetOrder(layout, count) {
  const idx = Array.from({ length: count }, (_, i) => i);
  if (layout === 'booklet') {
    const n = Math.ceil(count / 4) * 4;
    const at = (i) => (i < count ? i : null);
    const sheets = [];
    for (let s = 0; s < n / 4; s++) {
      sheets.push([at(n - 1 - 2 * s), at(2 * s)]); // forside: siste | første
      sheets.push([at(2 * s + 1), at(n - 2 - 2 * s)]); // bakside: andre | nest siste
    }
    return sheets;
  }
  const per = layout === '4' ? 4 : 2;
  const sheets = [];
  for (let i = 0; i < idx.length; i += per) sheets.push(Array.from({ length: per }, (_, k) => (i + k < count ? i + k : null)));
  return sheets;
}

// bytes: PDF uten passord (bakt). pages: 1-baserte sidenummer, eller null for alle.
export async function impose(bytes, { layout, pages = null, pageSize = 'A4' }) {
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const all = src.getPages();
  const chosen = (pages?.length ? pages : all.map((_, i) => i + 1)).map((n) => all[n - 1]).filter(Boolean);
  const out = await PDFDocument.create();
  const embedded = await out.embedPages(chosen);

  let [pw, ph] = (PAPER_MM[pageSize] || PAPER_MM.A4).map((v) => v * MM);
  if (layoutLandscape(layout)) [pw, ph] = [ph, pw];
  const cols = layout === '4' ? 2 : 2;
  const rows = layout === '4' ? 2 : 1;
  const cw = (pw - 2 * MARGIN - (cols - 1) * GAP) / cols;
  const chh = (ph - 2 * MARGIN - (rows - 1) * GAP) / rows;

  for (const sheet of sheetOrder(layout, chosen.length)) {
    const page = out.addPage([pw, ph]);
    sheet.forEach((i, slot) => {
      if (i == null) return;
      const emb = embedded[i];
      const rot = ((chosen[i].getRotation().angle % 360) + 360) % 360;
      const turned = rot === 90 || rot === 270;
      const w = turned ? emb.height : emb.width, h = turned ? emb.width : emb.height;
      const s = Math.min(cw / w, chh / h);
      const col = slot % cols, row = Math.floor(slot / cols);
      // Celle fra øverst til venstre; PDF har y opp.
      const cx = MARGIN + col * (cw + GAP), cy = ph - MARGIN - (row + 1) * chh - row * GAP;
      // Hefte: legg sidene inntil bretten, så marginene blir på yttersiden.
      let x0 = cx + (cw - w * s) / 2;
      if (layout === 'booklet') x0 = slot === 0 ? cx + cw - w * s : cx;
      const y0 = cy + (chh - h * s) / 2;
      // /Rotate i originalen: tegn siden rotert med klokka (pdf-lib roterer mot klokka rundt nedre venstre hjørne).
      const at = {
        0: [x0, y0], 90: [x0, y0 + h * s], 180: [x0 + w * s, y0 + h * s], 270: [x0 + w * s, y0],
      }[rot];
      page.drawPage(emb, { x: at[0], y: at[1], xScale: s, yScale: s, rotate: degrees(-rot) });
    });
  }
  return out.save();
}
