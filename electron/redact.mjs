// Ekte sladding med MuPDF: innholdet under områdene fjernes fra filen
// (tekst, bildepiksler og vektorgrafikk), ikke bare dekket til.
// Koordinater inn/ut er i PDF-brukerrom (y opp, uten /Rotate), slik pdf.js bruker dem.
import * as mupdf from 'mupdf';

const toBytes = (b) => (b instanceof Uint8Array ? b : new Uint8Array(b));

function openPdf(bytes, password) {
  const doc = mupdf.Document.openDocument(toBytes(bytes), 'application/pdf').asPDF();
  if (!doc) throw new Error('Ikke en PDF');
  if (doc.needsPassword() && !(password && doc.authenticatePassword(password))) {
    throw new Error('Dokumentet er passordbeskyttet og kunne ikke låses opp.');
  }
  return doc;
}

// Finn alle forekomster av en tekst. Returnerer [{ pageIndex, rects: [[x1,y1,x2,y2]] }].
export function search(bytes, term, { maxHits = 500, password } = {}) {
  const doc = openPdf(bytes, password);
  const out = [];
  try {
    for (let i = 0; i < doc.countPages(); i++) {
      const page = doc.loadPage(i);
      const inv = mupdf.Matrix.invert(page.getTransform());
      const hits = (page.search(term) || []).slice(0, maxHits);
      const rects = [];
      for (const quads of hits) {
        for (const q of quads) {
          const xs = [q[0], q[2], q[4], q[6]], ys = [q[1], q[3], q[5], q[7]];
          rects.push(mupdf.Rect.transform([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], inv));
        }
      }
      if (rects.length) out.push({ pageIndex: i, rects: rects.map(norm) });
      page.destroy?.();
    }
  } finally {
    doc.destroy?.();
  }
  return out;
}

// Bruk sladding. items: [{ pageIndex, rects }]. Returnerer nye PDF-bytes.
export function apply(bytes, items, { removeMetadata = false, password } = {}) {
  const doc = openPdf(bytes, password);
  try {
    const byPage = new Map();
    for (const it of items) byPage.set(it.pageIndex, [...(byPage.get(it.pageIndex) || []), ...it.rects]);
    for (const [pageIndex, rects] of byPage) {
      const page = doc.loadPage(pageIndex);
      const ctm = page.getTransform();
      for (const r of rects) {
        const annot = page.createAnnotation('Redact');
        annot.setRect(mupdf.Rect.transform(norm(r), ctm));
      }
      page.applyRedactions(
        true,
        mupdf.PDFPage.REDACT_IMAGE_PIXELS,
        mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED,
        mupdf.PDFPage.REDACT_TEXT_REMOVE,
      );
      page.destroy?.();
    }
    if (removeMetadata) {
      for (const k of ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer']) doc.setMetaData(`info:${k}`, '');
      const root = doc.getTrailer().get('Root');
      if (root && !root.isNull()) root.delete('Metadata');
    }
    // Full omskriving med søppelinnsamling, så fjernet innhold ikke ligger igjen i filen.
    return doc.saveToBuffer('garbage=4,compress,clean').asUint8Array().slice();
  } finally {
    doc.destroy?.();
  }
}

function norm([a, b, c, d]) {
  return [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];
}
