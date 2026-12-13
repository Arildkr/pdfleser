// Diverse PDF-operasjoner med MuPDF: gjøre filer mindre, bake inn merknader, passord.
// Brukes av hovedprosessen i skrivebordsappen og av MuPDF-tråden i nettversjonen.
import * as mupdf from 'mupdf';

const toBytes = (b) => (b instanceof Uint8Array ? b : new Uint8Array(b));
const out = (doc, opts) => doc.saveToBuffer(opts).asUint8Array().slice();

function open(bytes, password) {
  const doc = mupdf.Document.openDocument(toBytes(bytes), 'application/pdf').asPDF();
  if (!doc) throw new Error('Ikke en PDF');
  if (doc.needsPassword() && !(password && doc.authenticatePassword(password))) {
    throw new Error('Dokumentet er passordbeskyttet og kunne ikke låses opp.');
  }
  return doc;
}

// Er filen kryptert (med eller uten passord for å åpne)?
export function info(bytes) {
  const doc = mupdf.Document.openDocument(toBytes(bytes), 'application/pdf').asPDF();
  try {
    const enc = doc.getTrailer().get('Encrypt');
    return { encrypted: !!enc && !enc.isNull(), needsPassword: doc.needsPassword() };
  } finally { doc.destroy?.(); }
}

// Merknader og skjemafelt blir vanlig sideinnhold (kan ikke lenger endres).
// Trengs før sider legges flere på ett ark, og når en utfylt fil skal sendes videre.
export function flatten(bytes, { password, widgets = true } = {}) {
  const doc = open(bytes, password);
  try {
    doc.bake(true, widgets);
    return out(doc, 'encrypt=none,garbage=1,compress');
  } finally { doc.destroy?.(); }
}

// Fjern krypteringen (passordet må være riktig).
export function unlock(bytes, { password } = {}) {
  const doc = open(bytes, password);
  try { return out(doc, 'encrypt=none,garbage=1,compress'); } finally { doc.destroy?.(); }
}

// Sett passord og rettigheter. Tomt passord for åpning = alle kan åpne, men rettighetene gjelder.
export function protect(bytes, { password, userPassword = '', ownerPassword = '', allowPrint = true, allowCopy = true, allowEdit = true } = {}) {
  if (/,/.test(userPassword + ownerPassword)) throw new Error('Passordet kan ikke inneholde komma.');
  if (!userPassword && !ownerPassword) throw new Error('Skriv inn et passord.');
  const doc = open(bytes, password);
  try {
    // PDF-rettighetsbiter: 4 utskrift, 8 endre, 16 kopiere, 32 merknader, 256 skjema, 512 tilgjengelighet, 1024 sette sammen, 2048 god utskrift
    let p = -1;
    if (!allowPrint) p &= ~(4 | 2048);
    if (!allowCopy) p &= ~16;
    if (!allowEdit) p &= ~(8 | 32 | 256 | 1024);
    const owner = ownerPassword || userPassword;
    return out(doc, `encrypt=aes-256,user-password=${userPassword},owner-password=${owner},permissions=${p},garbage=1,compress`);
  } finally { doc.destroy?.(); }
}

// ---------- Gjør filen mindre ----------
// Bilder som er større enn nødvendig for valgt oppløsning, skaleres ned og lagres som JPEG.
// Bilder blir bare byttet ut når den nye versjonen faktisk er mindre.
export function compress(bytes, { password, dpi = 150, quality = 75, onProgress } = {}) {
  const doc = open(bytes, password);
  try {
    // Største side i tommer avgjør hvor mange piksler et helsides bilde trenger.
    let maxIn = 0;
    for (let i = 0; i < doc.countPages(); i++) {
      const [x0, y0, x1, y1] = doc.loadPage(i).getBounds();
      maxIn = Math.max(maxIn, (x1 - x0) / 72, (y1 - y0) / 72);
    }
    const maxPx = Math.max(400, Math.round((maxIn || 11.7) * dpi));
    const n = doc.countObjects();
    let images = 0, changed = 0;
    for (let num = 1; num < n; num++) {
      if (num % 50 === 0) onProgress?.(num, n);
      let obj;
      try { obj = doc.newIndirect(num); } catch { continue; }
      if (!obj.isStream() || name(obj.get('Subtype')) !== 'Image') continue;
      images++;
      try { if (shrinkImage(doc, obj, maxPx, quality)) changed++; } catch (err) { /* hopp over bilder MuPDF ikke kan lese */ }
    }
    const opts = ['garbage=4', 'compress', 'compress-fonts', 'objstms'];
    // Fontdelsett gjør filen mindre, men kan ødelegge utfylling av skjema (nye tegn mangler).
    const acro = doc.getTrailer().get('Root')?.get('AcroForm');
    if (!acro || acro.isNull()) { try { doc.subsetFonts(); } catch { /* ikke viktig */ } }
    let data;
    try { data = out(doc, opts.join(',')); } catch { data = out(doc, 'garbage=4,compress'); }
    return { data, images, changed };
  } finally { doc.destroy?.(); }
}

function name(o) {
  if (!o || o.isNull?.()) return '';
  return o.isName?.() ? o.asName() : String(o);
}

function shrinkImage(doc, obj, maxPx, quality) {
  if (obj.get('ImageMask').asBoolean?.()) return false; // svart-hvitt stensil: allerede liten
  const filters = obj.get('Filter');
  const fnames = filters.isArray?.() ? Array.from({ length: filters.length }, (_, i) => name(filters.get(i))) : [name(filters)];
  if (fnames.some((f) => f === 'JBIG2Decode' || f === 'CCITTFaxDecode' || f === 'JPXDecode')) return false;
  const bpc = obj.get('BitsPerComponent').asNumber?.() || 8;
  if (bpc < 8) return false;
  const w = obj.get('Width').asNumber(), h = obj.get('Height').asNumber();
  if (w * h < 40000) return false; // små bilder (ikoner) er ikke verdt det
  const rawSize = obj.readRawStream().length;

  const img = doc.loadImage(obj);
  let pix = img.toPixmap();
  const cs = pix.getColorSpace();
  const gray = cs && cs.getNumberOfComponents?.() === 1 && !cs.isIndexed?.();
  if (!cs || pix.getAlpha() || !(cs.isRGB?.() || gray)) {
    pix = pix.convertToColorSpace(gray ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB, false);
  }
  const scale = Math.min(1, maxPx / Math.max(w, h));
  let nw = w, nh = h;
  if (scale < 0.95) {
    nw = Math.max(1, Math.round(w * scale));
    nh = Math.max(1, Math.round(h * scale));
    pix = resample(pix, nw, nh);
  } else if (fnames.includes('DCTDecode')) {
    return false; // JPEG i passe størrelse: ny JPEG gir bare tap
  }
  const jpeg = pix.asJPEG(quality);
  if (jpeg.length > rawSize * 0.9) return false;

  obj.writeRawStream(jpeg);
  obj.put('Filter', doc.newName('DCTDecode'));
  obj.delete('DecodeParms');
  obj.delete('Decode');
  obj.put('Width', doc.newInteger(nw));
  obj.put('Height', doc.newInteger(nh));
  obj.put('BitsPerComponent', doc.newInteger(8));
  obj.put('ColorSpace', doc.newName(pix.getNumberOfComponents() === 1 ? 'DeviceGray' : 'DeviceRGB'));
  return true;
}

// Skaler ned i trinn på maks halvering, så resultatet ikke blir hakkete.
function resample(pix, nw, nh) {
  let w = pix.getWidth(), h = pix.getHeight();
  while (w > nw || h > nh) {
    const tw = Math.max(nw, Math.ceil(w / 2)), th = Math.max(nh, Math.ceil(h / 2));
    pix = pix.warp([[0, 0], [w, 0], [w, h], [0, h]], tw, th);
    w = tw; h = th;
  }
  return pix;
}
