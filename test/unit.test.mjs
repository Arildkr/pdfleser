// Enhetstester for PDF-operasjonene som ikke trenger nettleser: hefte/flere per ark og MuPDF-verktøyene.
// Kjør: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomFillSync } from 'node:crypto';
import * as mupdf from 'mupdf';
import {
  PDFDocument, StandardFonts, PDFName, PDFString,
  pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject,
} from 'pdf-lib';
import { sheetOrder, impose, layoutLandscape } from '../src/js/imposition.js';
import { info, flatten, unlock, protect, compress } from '../electron/pdf-tools.mjs';

const A4 = [595.28, 841.89];

// En enkel PDF med n sider der hver side har teksten «Side i».
async function makePdf(n, { rotate = 0 } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= n; i++) {
    const page = doc.addPage(A4);
    page.drawText(`Side ${i}`, { x: 72, y: 760, size: 24, font });
    if (rotate) page.setRotation({ type: 'degrees', angle: rotate });
  }
  return doc.save();
}

// PDF med ett stort, ukomprimert bilde (støy, så det ikke kan pakkes godt).
async function makeImagePdf(w = 1600, h = 2200) {
  const px = randomFillSync(new Uint8Array(w * h * 3));
  const doc = await PDFDocument.create();
  const ref = doc.context.register(doc.context.flateStream(px, {
    Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: 'DeviceRGB', BitsPerComponent: 8,
  }));
  const page = doc.addPage(A4);
  const im = page.node.newXObject('Im', ref);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(A4[0], 0, 0, A4[1], 0, 0), drawObject(im), popGraphicsState());
  return doc.save();
}

const pageTexts = (bytes) => {
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
  const out = [];
  for (let i = 0; i < doc.countPages(); i++) out.push(doc.loadPage(i).toStructuredText().asText());
  return out;
};

test('hefte: sideordning for 8 sider', () => {
  assert.deepEqual(sheetOrder('booklet', 8), [[7, 0], [1, 6], [5, 2], [3, 4]]);
});

test('hefte: tomme plasser når sidetallet ikke går opp i 4', () => {
  const sheets = sheetOrder('booklet', 6);
  assert.equal(sheets.length, 4);
  assert.deepEqual(sheets[0], [null, 0]);
  assert.deepEqual(sheets.flat().filter((x) => x !== null).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5]);
});

test('2 og 4 per ark: rekkefølge og antall ark', () => {
  assert.deepEqual(sheetOrder('2', 5), [[0, 1], [2, 3], [4, null]]);
  assert.equal(sheetOrder('4', 9).length, 3);
  assert.ok(layoutLandscape('2') && layoutLandscape('booklet') && !layoutLandscape('4'));
});

for (const [layout, sheets, landscape] of [['2', 3, true], ['4', 2, false], ['booklet', 4, true]]) {
  test(`impose ${layout}: ${sheets} ark, riktig retning`, async () => {
    const out = await impose(await makePdf(6), { layout });
    const doc = await PDFDocument.load(out);
    assert.equal(doc.getPageCount(), sheets);
    const { width, height } = doc.getPage(0).getSize();
    assert.equal(width > height, landscape);
  });
}

test('impose: sidene havner på riktig ark (hefte)', async () => {
  const out = await impose(await makePdf(8), { layout: 'booklet' });
  const texts = pageTexts(out);
  assert.match(texts[0], /Side 8[\s\S]*Side 1|Side 1[\s\S]*Side 8/);
  assert.match(texts[3], /Side 4[\s\S]*Side 5|Side 5[\s\S]*Side 4/);
});

test('impose: roterte sider gir ikke feil', async () => {
  for (const rot of [90, 180, 270]) {
    const out = await impose(await makePdf(4, { rotate: rot }), { layout: '4' });
    assert.equal((await PDFDocument.load(out)).getPageCount(), 1);
  }
});

test('passord: beskytt, sjekk og lås opp', async () => {
  const plain = await makePdf(2);
  assert.deepEqual(info(plain), { encrypted: false, needsPassword: false });
  const locked = protect(plain, { userPassword: 'hemmelig', ownerPassword: 'eier' });
  assert.deepEqual(info(locked), { encrypted: true, needsPassword: true });
  assert.throws(() => unlock(locked, { password: 'feil' }));
  const open = unlock(locked, { password: 'hemmelig' });
  assert.equal(info(open).encrypted, false);
  assert.match(pageTexts(open)[1], /Side 2/);
});

test('passord: bare begrensninger, ingen passord for å åpne', async () => {
  const locked = protect(await makePdf(1), { ownerPassword: 'eier', allowPrint: false });
  assert.deepEqual(info(locked), { encrypted: true, needsPassword: false });
});

test('passord: komma avvises', async () => {
  const pdf = await makePdf(1);
  assert.throws(() => protect(pdf, { userPassword: 'a,b' }));
});

test('flat ut: merknader blir sideinnhold', async () => {
  const doc = await PDFDocument.load(await makePdf(1));
  const page = doc.getPage(0);
  const annot = doc.context.obj({
    Type: 'Annot', Subtype: 'FreeText', Rect: [72, 600, 300, 640],
    Contents: PDFString.of('Merknad'), DA: PDFString.of('/Helv 14 Tf 0 g'),
  });
  page.node.set(PDFName.of('Annots'), doc.context.obj([doc.context.register(annot)]));
  const withAnnot = await doc.save();
  const count = (b) => mupdf.Document.openDocument(b, 'application/pdf').asPDF().loadPage(0).getAnnotations().length;
  assert.equal(count(withAnnot), 1);
  const flat = flatten(withAnnot);
  assert.equal(count(flat), 0);
  assert.match(pageTexts(flat)[0], /Merknad/);
});

test('gjør mindre: stort bilde krymper', async () => {
  const big = await makeImagePdf();
  const res = compress(big, { dpi: 100, quality: 60 });
  assert.ok(res.changed);
  assert.equal(res.images, 1);
  assert.ok(res.data.length < big.length / 3, `${big.length} → ${res.data.length}`);
  assert.equal((await PDFDocument.load(res.data)).getPageCount(), 1);
});

test('gjør mindre: tekstfil uten bilder er fortsatt gyldig', async () => {
  const res = compress(await makePdf(3));
  assert.equal(pageTexts(res.data).length, 3);
});
