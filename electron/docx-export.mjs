// Eksport fra PDF til Word (.docx).
//
// Mål: et dokument som er lett å redigere. Derfor:
//  - Vanlig tekst flyter som avsnitt i dokumentet, aldri i plasserte tekstbokser.
//  - Ekte bokser i PDF-en (tekst på farget flate eller inne i en ramme) blir innebygde
//    tabellceller med samme bakgrunn og ramme. Bokser side om side blir én rad, og
//    rutenett av streker blir ekte tabeller.
//  - Bilder legges inn i teksten (eller i boksen de står i), i riktig størrelse.
//  - Overskrifter, fet/kursiv, farge, skriftstørrelse og punktlister beholdes.
// MuPDF leser både vanlig tekst og det usynlige tekstlaget fra OCR.
import * as mupdf from 'mupdf';
import {
  Document, Packer, Paragraph, TextRun, ImageRun, HeadingLevel, LevelFormat, AlignmentType,
  Table, TableRow, TableCell, WidthType, BorderStyle, ShadingType, VerticalAlign,
} from 'docx';

const toBytes = (b) => (b instanceof Uint8Array ? b : new Uint8Array(b));
const PT_TO_TWIP = 20;
const PT_TO_PX = 96 / 72;
const MARGIN_PT = 56.7; // 2 cm

const BULLET_RE = /^\s*[•●▪■◦‣○□➢►▶✓✔\-–—·*]\s+/;
const NUMBER_RE = /^\s*(\d{1,3}|[a-zA-Z]|[ivxIVX]{1,5})[.)]\s+/;
const PAGE_NO_RE = /^\s*(side\s*|s\.\s*|page\s*)?\d{1,4}(\s*(av|\/|of)\s*\d{1,4})?\s*$/i;
const END_RE = /[.!?:»"”)]\s*$/;

const median = (arr) => { if (!arr.length) return 0; const a = [...arr].sort((x, y) => x - y); return a[a.length >> 1]; };
const area = (b) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const center = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
const contains = (b, [x, y], tol = 1) => x >= b[0] - tol && x <= b[2] + tol && y >= b[1] - tol && y <= b[3] + tol;
const insideBox = (outer, inner, tol = 2) => inner[0] >= outer[0] - tol && inner[1] >= outer[1] - tol && inner[2] <= outer[2] + tol && inner[3] <= outer[3] + tol;
const iou = (a, b) => {
  const ix = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
  const iy = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const i = ix * iy;
  return i / (area(a) + area(b) - i || 1);
};
const hex = (rgb) => rgb.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
const unhex = (h) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const isWhite = (rgb) => rgb.every((v) => v > 0.97);
const isDark = (rgb) => rgb.every((v) => v < 0.22);

function openPdf(bytes, password) {
  const doc = mupdf.Document.openDocument(toBytes(bytes), 'application/pdf');
  if (doc.needsPassword() && !(password && doc.authenticatePassword(password))) {
    throw new Error('Dokumentet er passordbeskyttet og kunne ikke låses opp.');
  }
  return doc;
}

function fontStyle(font) {
  const name = (font.getName?.() || '').toLowerCase();
  const bold = !!font.isBold?.() || /bold|black|heavy|semibold|demi/.test(name);
  const italic = !!font.isItalic?.() || /italic|oblique/.test(name);
  return { bold, italic, ocr: /glyphless/.test(name) };
}

function toRgb(cs, color) {
  try {
    const n = cs?.getNumberOfComponents?.() ?? color.length;
    if (n === 3) return color.slice(0, 3);
    if (n === 1) return [color[0], color[0], color[0]];
    if (n === 4) { const [c, m, y, k] = color; return [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)]; }
  } catch { /* ukjent fargerom */ }
  return null;
}

// ---------- 1. Les en side: tekst, bilder og vektorgrafikk ----------
function readPage(page, { images }) {
  const bounds = page.getBounds();
  const pw = bounds[2] - bounds[0], ph = bounds[3] - bounds[1];
  const stext = page.toStructuredText(images ? 'preserve-images,preserve-whitespace' : 'preserve-whitespace');
  const blocks = [];
  let block = null, line = null, span = null;

  stext.walk({
    onImageBlock(bbox, _transform, image) {
      if (images) blocks.push({ type: 'image', bbox, image });
    },
    beginTextBlock(bbox) { block = { type: 'text', bbox, lines: [] }; },
    beginLine(bbox) { line = { bbox, spans: [], sizes: [] }; span = null; },
    onChar(c, _origin, font, size, _quad, color) {
      if (!line) return;
      const st = fontStyle(font);
      if (st.ocr) line.ocr = true;
      const col = Array.isArray(color) && color.length >= 3 ? hex(color) : '000000';
      const sz = Math.round(size * 2) / 2;
      if (!span || span.bold !== st.bold || span.italic !== st.italic || span.color !== col || Math.abs(span.size - sz) > 0.6) {
        span = { text: '', bold: st.bold, italic: st.italic, color: col, size: sz };
        line.spans.push(span);
      }
      span.text += c;
      if (c.trim()) line.sizes.push(sz);
    },
    endLine() {
      if (line && line.spans.some((s) => s.text.trim())) {
        line.allBold = line.spans.every((s) => s.bold || !s.text.trim());
        block.lines.push(line);
      }
      line = null; span = null;
    },
    endTextBlock() {
      if (block?.lines.length) blocks.push(block);
      block = null;
    },
  });
  stext.destroy?.();

  // Vektorgrafikk: fylte flater og streker (for bokser, rammer og tabeller).
  const fills = [], strokes = [];
  try {
    const dev = new mupdf.Device({
      fillPath(path, _eo, ctm, cs, color, alpha) {
        const rgb = toRgb(cs, color);
        if (rgb && alpha >= 0.3) fills.push({ bbox: path.getBounds(null, ctm), rgb });
      },
      strokePath(path, stroke, ctm, cs, color, alpha) {
        const rgb = toRgb(cs, color);
        if (rgb && alpha >= 0.3) strokes.push({ bbox: path.getBounds(stroke, ctm), rgb, width: stroke.getLineWidth?.() || 1 });
      },
    });
    // Bare sideinnholdet: merknader (overstrekning o.l.) er ikke bokser.
    if (page.runPageContents) page.runPageContents(dev, mupdf.Matrix.identity);
    else page.run(dev, mupdf.Matrix.identity);
    dev.close();
  } catch { /* uten vektorer: bare tekst og bilder */ }

  return { pw, ph, blocks, fills, strokes };
}

const lineText = (l) => l.spans.map((s) => s.text).join('');

// ---------- 2. Bokser og tabeller ----------
function findBoxes(p) {
  const pageArea = p.pw * p.ph;
  const boxes = [];
  const addBox = (b) => {
    if (area(b.bbox) > pageArea * 0.7) return;
    const same = boxes.find((x) => iou(x.bbox, b.bbox) > 0.85);
    if (same) {
      same.fill ||= b.fill;
      same.border ||= b.border;
      same.top ||= b.top;
      return;
    }
    boxes.push(b);
  };

  // Fylte flater (ikke hvite, ikke streker)
  for (const f of p.fills) {
    const [x0, y0, x1, y1] = f.bbox;
    if (x1 - x0 >= 20 && y1 - y0 >= 10 && !isWhite(f.rgb)) addBox({ bbox: [x0, y0, x1, y1], fill: hex(f.rgb) });
  }

  // Linjer: tynne streker og tynne fylte flater
  const lines = [];
  const asLine = (bbox, rgb, width) => {
    const [x0, y0, x1, y1] = bbox, w = x1 - x0, h = y1 - y0;
    if (h <= 4 && w >= 10) { lines.push({ dir: 'h', a: x0, b: x1, at: (y0 + y1) / 2, rgb, width }); return true; }
    if (w <= 4 && h >= 6) { lines.push({ dir: 'v', a: y0, b: y1, at: (x0 + x1) / 2, rgb, width }); return true; }
    return false;
  };
  for (const s of p.strokes) {
    if (asLine(s.bbox, s.rgb, s.width)) continue;
    const [x0, y0, x1, y1] = s.bbox;
    if (x1 - x0 >= 20 && y1 - y0 >= 10) addBox({ bbox: [x0, y0, x1, y1], border: { color: hex(s.rgb), width: s.width } });
  }
  for (const f of p.fills) {
    const [x0, y0, x1, y1] = f.bbox;
    asLine(f.bbox, f.rgb, Math.min(x1 - x0, y1 - y0));
  }
  const hs = lines.filter((l) => l.dir === 'h').sort((a, b) => a.at - b.at);
  const vs = lines.filter((l) => l.dir === 'v');

  // Celler: mellom en vannrett strek og den neste under den, og mellom loddrette streker.
  for (let i = 0; i < hs.length; i++) {
    const top = hs[i];
    const bottom = hs.slice(i + 1).find((h) => h.at - top.at >= 8 && Math.min(h.b, top.b) - Math.max(h.a, top.a) > (top.b - top.a) * 0.5);
    if (!bottom) continue;
    const a = Math.max(top.a, bottom.a) - 3, b = Math.min(top.b, bottom.b) + 3;
    const cols = vs.filter((v) => v.at >= a && v.at <= b && v.a <= top.at + 4 && v.b >= bottom.at - 4).sort((x, y) => x.at - y.at);
    const xs = [];
    for (const v of cols) if (!xs.length || v.at - xs[xs.length - 1].at > 6) xs.push(v);
    for (let k = 0; k + 1 < xs.length; k++) {
      if (xs[k + 1].at - xs[k].at < 10) continue;
      const special = top.width > bottom.width * 1.8 || hex(top.rgb) !== hex(bottom.rgb);
      addBox({
        bbox: [xs[k].at, top.at, xs[k + 1].at, bottom.at],
        border: { color: hex(bottom.rgb), width: Math.min(bottom.width, xs[k].width) },
        top: special ? { color: hex(top.rgb), width: top.width } : null,
      });
    }
  }
  return boxes;
}

// Fordel linjer og bilder på boksene (innerste boks som inneholder midtpunktet).
function assignToBoxes(p, boxes) {
  const pick = (bb) => {
    const c = center(bb);
    let best = null;
    for (const b of boxes) if (contains(b.bbox, c) && (!best || area(b.bbox) < area(best.bbox))) best = b;
    return best;
  };
  for (const b of boxes) b.items = [];
  for (const blk of p.blocks) {
    if (blk.type === 'image') {
      const box = pick(blk.bbox);
      if (box && insideBox(box.bbox, blk.bbox, 6)) { blk.box = box; box.items.push(blk); }
      continue;
    }
    for (const l of blk.lines) { const box = pick(l.bbox); if (box) { l.box = box; box.items.push(l); } }
  }
  // Bare bokser med innhold teller. En boks som rommer andre bokser med innhold, blir ikke boks selv.
  let live = boxes.filter((b) => b.items.length);
  live = live.filter((b) => !live.some((o) => o !== b && insideBox(b.bbox, o.bbox, 2) && area(o.bbox) < area(b.bbox) * 0.95));
  const liveSet = new Set(live);
  for (const blk of p.blocks) {
    if (blk.type === 'image') { if (blk.box && !liveSet.has(blk.box)) blk.box = null; continue; }
    for (const l of blk.lines) if (l.box && !liveSet.has(l.box)) l.box = null;
  }
  return live;
}

// Bokser side om side blir én rad; rader med samme kolonner som henger sammen blir én tabell.
function buildTables(boxes) {
  const sorted = [...boxes].sort((a, b) => a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0]);
  const rows = [];
  for (const b of sorted) {
    const row = rows.find((r) => {
      const ov = Math.min(r.y1, b.bbox[3]) - Math.max(r.y0, b.bbox[1]);
      const minH = Math.min(r.y1 - r.y0, b.bbox[3] - b.bbox[1]);
      return ov > minH * 0.5 && r.cells.every((c) => c.bbox[2] <= b.bbox[0] + 3 || c.bbox[0] >= b.bbox[2] - 3);
    });
    if (row) { row.cells.push(b); row.y0 = Math.min(row.y0, b.bbox[1]); row.y1 = Math.max(row.y1, b.bbox[3]); }
    else rows.push({ cells: [b], y0: b.bbox[1], y1: b.bbox[3] });
  }
  for (const r of rows) r.cells.sort((a, b) => a.bbox[0] - b.bbox[0]);
  rows.sort((a, b) => a.y0 - b.y0);
  const tables = [];
  for (const r of rows) {
    const t = tables[tables.length - 1];
    const prev = t?.rows[t.rows.length - 1];
    const sameCols = prev && prev.cells.length === r.cells.length &&
      prev.cells.every((c, i) => Math.abs(c.bbox[0] - r.cells[i].bbox[0]) < 5 && Math.abs(c.bbox[2] - r.cells[i].bbox[2]) < 5);
    if (sameCols && r.y0 - prev.y1 < 4) t.rows.push(r);
    else tables.push({ rows: [r] });
  }
  for (const t of tables) for (const r of t.rows) for (const c of r.cells) c.table = t;
  return tables;
}

// ---------- 3. Linjer → avsnitt ----------
// Linjer på samme grunnlinje (OCR legger hvert ord for seg) slås sammen.
function mergeSameBaseline(lines) {
  const out = [];
  for (const l of lines) {
    const prev = out[out.length - 1];
    if (prev) {
      const h = Math.min(prev.bbox[3] - prev.bbox[1], l.bbox[3] - l.bbox[1]);
      const overlap = Math.min(prev.bbox[3], l.bbox[3]) - Math.max(prev.bbox[1], l.bbox[1]);
      const size = median([...prev.sizes, ...l.sizes]) || 10;
      const gap = l.bbox[0] - prev.bbox[2];
      if (h > 0 && overlap > h * 0.5 && gap > -size * 0.5 && gap < size * 2) {
        const last = prev.spans[prev.spans.length - 1];
        prev.spans.push({ ...last, text: ' ' }, ...l.spans);
        prev.sizes.push(...l.sizes);
        prev.bbox = [Math.min(prev.bbox[0], l.bbox[0]), Math.min(prev.bbox[1], l.bbox[1]), Math.max(prev.bbox[2], l.bbox[2]), Math.max(prev.bbox[3], l.bbox[3])];
        prev.allBold = prev.allBold && l.allBold;
        prev.ocr = prev.ocr || l.ocr;
        continue;
      }
    }
    out.push({ ...l, spans: [...l.spans], sizes: [...l.sizes], bbox: [...l.bbox] });
  }
  return out;
}

function groupParagraphs(lines) {
  const sizeOf = (l) => median(l.sizes) || 10;
  const gaps = [];
  for (let i = 1; i < lines.length; i++) {
    const g = lines[i].bbox[1] - lines[i - 1].bbox[1];
    if (g > 0 && g < sizeOf(lines[i]) * 2.5) gaps.push(g / sizeOf(lines[i]));
  }
  const normal = median(gaps) || 1.4;
  const paras = [];
  let cur = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], prev = lines[i - 1];
    let brk = !prev;
    if (prev) {
      const t = lineText(l), pt = lineText(prev);
      const ps = sizeOf(prev), cs = sizeOf(l);
      const gap = (l.bbox[1] - prev.bbox[1]) / cs;
      const right = Math.max(l.bbox[2], ...cur.map((c) => c.bbox[2]));
      const left = Math.min(...cur.map((c) => c.bbox[0]));
      const width = Math.max(1, right - left);
      if (BULLET_RE.test(t) || NUMBER_RE.test(t)) brk = true;
      else if (Math.abs(ps - cs) / Math.max(ps, cs) > (l.ocr ? 0.3 : 0.15)) brk = true;
      else if (prev.allBold !== l.allBold && (prev.allBold || l.allBold)) brk = true;
      else if (gap < 0 || gap > normal * 1.45) brk = true; // ny spalte eller luft mellom avsnitt
      else if (Math.abs(l.bbox[0] - prev.bbox[0]) > cs * 6) brk = true; // annen spalte
      else if (l.bbox[0] - left > cs * 1.2 && cur.length) brk = true; // innrykk på første linje
      else if (prev.bbox[2] < right - width * 0.12 && END_RE.test(pt)) brk = true; // kort linje som avslutter
      else if (prev.bbox[2] - left < width * 0.5) brk = true;
      else if (/[.!?:]\s*$/.test(pt) && l.bbox[2] - left < width * 0.5 && !/[.!?:,;]\s*$/.test(t)) brk = true; // overskrift etter setning
    }
    if (brk && cur.length) { paras.push(cur); cur = []; }
    cur.push(l);
  }
  if (cur.length) paras.push(cur);
  return paras;
}

// Slå sammen linjene i et avsnitt til runs; fjern orddeling over linjeskift.
function joinLines(lines) {
  const runs = [];
  const same = (a, b) => a.bold === b.bold && a.italic === b.italic && a.color === b.color && Math.abs(a.size - b.size) < 0.6;
  const push = (s) => {
    if (!s.text) return;
    const last = runs[runs.length - 1];
    if (last && same(last, s)) last.text += s.text;
    else runs.push({ ...s });
  };
  lines.forEach((l, i) => {
    const spans = l.spans.map((s) => ({ ...s }));
    while (spans.length && !spans[spans.length - 1].text.trim()) spans.pop();
    if (!spans.length) return;
    spans[spans.length - 1].text = spans[spans.length - 1].text.replace(/\s+$/, '');
    spans[0].text = spans[0].text.replace(/^\s+/, '');
    const next = lines[i + 1];
    let joiner = next ? ' ' : '';
    const lastSpan = spans[spans.length - 1];
    if (next && /[A-Za-zÆØÅæøåÄÖÜäöüé]-$/.test(lastSpan.text) && /^\s*[a-zæøåäöüé]/.test(lineText(next))) {
      lastSpan.text = lastSpan.text.slice(0, -1);
      joiner = '';
    }
    for (const s of spans) push(s);
    if (joiner && runs.length) runs[runs.length - 1].text += joiner;
  });
  for (const r of runs) r.text = r.text.replace(/[ \t]{2,}/g, ' ');
  return runs.filter((r) => r.text);
}

function stripPrefix(runs, re) {
  const out = runs.map((r) => ({ ...r }));
  for (const r of out) {
    if (!r.text.trim()) { r.text = ''; continue; }
    r.text = r.text.replace(re, '');
    break;
  }
  return out.filter((r) => r.text);
}

// Linjer → entries ({ kind, opts, runs, boldLine }) med overskrifter, lister og innrykk.
function linesToEntries(lines, body) {
  const out = [];
  if (!lines.length) return out;
  const left = Math.min(...lines.map((l) => l.bbox[0]));
  for (const para of groupParagraphs(mergeSameBaseline(lines))) {
    let runs = joinLines(para);
    if (!runs.length) continue;
    const text = runs.map((r) => r.text).join('');
    const size = median(para.flatMap((l) => l.sizes)) || body;
    const ratio = size / body;
    const allBold = runs.every((r) => r.bold || !r.text.trim());
    const ocrLine = para.length === 1 && para[0].ocr && text.length <= 60;
    const boldLine = (allBold || ocrLine) && para.length === 1 && text.length <= 90 && !/[.,;]$/.test(text) && /^[\p{Lu}\d]/u.test(text);
    const ocr = para.filter((l) => l.ocr).length > para.length / 2;
    const [t1, t2, t3] = ocr ? [1.9, 1.55, 1.25] : [1.6, 1.3, 1.12];
    let heading = null;
    if (text.length <= 200 && !/^\p{Ll}/u.test(text)) {
      if (ratio >= t1) heading = HeadingLevel.HEADING_1;
      else if (ratio >= t2) heading = HeadingLevel.HEADING_2;
      else if (ratio >= t3) heading = HeadingLevel.HEADING_3;
    }
    if (heading) {
      out.push({ kind: 'heading', opts: { heading, keepNext: true }, runs: runs.map((r) => ({ ...r, bold: undefined, size: ratio >= 1.9 ? r.size : undefined })) });
      continue;
    }
    let bullet = false, indent;
    if (BULLET_RE.test(text)) { bullet = true; runs = stripPrefix(runs, BULLET_RE); }
    else if (NUMBER_RE.test(text)) indent = { left: 360, hanging: 360 };
    else {
      const leftPt = Math.min(...para.map((l) => l.bbox[0])) - left;
      if (leftPt > 20 && leftPt < 200) indent = { left: Math.min(1440, Math.round(leftPt * PT_TO_TWIP)) };
    }
    out.push({
      kind: bullet ? 'bullet' : 'para',
      opts: { ...(bullet ? { numbering: { reference: 'kuler', level: 0 }, spacing: { after: 40 } } : {}), ...(indent ? { indent } : {}) },
      runs, boldLine: !bullet && boldLine,
    });
  }
  return out;
}

const entryText = (e) => (e.runs || []).map((r) => r.text).join('');

// Fet (eller OCR-) enkeltlinje rett før vanlig brødtekst er en overskrift.
function promoteBoldHeadings(entries) {
  for (let i = 0; i < entries.length - 1; i++) {
    const e = entries[i], next = entries[i + 1];
    if (!e.boldLine || next.kind !== 'para' || next.boldLine || entryText(next).length < 60) continue;
    e.kind = 'heading';
    e.opts = { heading: HeadingLevel.HEADING_3, keepNext: true };
    e.runs = e.runs.map((r) => ({ ...r, bold: undefined, size: undefined }));
  }
}

// body: brødtekststørrelsen i PDF-en (pt). baseHalf: brødtekst i Word (halve punkter).
function textRun(r, body, baseHalf, heading = false) {
  const o = { text: r.text };
  if (r.bold) o.bold = true;
  if (r.italic) o.italics = true;
  if (r.color && !isDark(unhex(r.color))) o.color = r.color;
  if (r.size && body && (heading ? r.size / body >= 1.9 : Math.abs(r.size / body - 1) > 0.12)) {
    o.size = Math.max(12, Math.min(64, Math.round(baseHalf * r.size / body)));
  }
  return new TextRun(o);
}

function imageToPng(image) {
  try {
    let pix = image.toPixmap();
    const cs = pix.getColorSpace?.();
    if (!(cs && (cs.isRGB?.() || cs.isGray?.()))) pix = pix.convertToColorSpace(mupdf.ColorSpace.DeviceRGB, true);
    return pix.asPNG();
  } catch {
    return null;
  }
}

function imageParagraph(img, maxWidthPt, maxHeightPt) {
  const [x0, y0, x1, y1] = img.bbox;
  const w = x1 - x0, h = y1 - y0;
  const png = imageToPng(img.image);
  if (!png) return null;
  const scale = Math.min(1, maxWidthPt / w, maxHeightPt / h);
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 80, after: 80 },
    children: [new ImageRun({ type: 'png', data: png, transformation: { width: Math.round(w * scale * PT_TO_PX), height: Math.round(h * scale * PT_TO_PX) } })],
  });
}

function entryParagraph(e, ctx, extra = {}) {
  return new Paragraph({ ...e.opts, ...extra, children: e.runs.map((r) => textRun(r, ctx.body, ctx.baseHalf, e.kind === 'heading')) });
}

// ---------- 4. Tabell fra bokser ----------
const NONE = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
const edge = (b) => (b ? { style: BorderStyle.SINGLE, size: Math.max(2, Math.min(48, Math.round(b.width * 8))), color: b.color } : NONE);

function buildTable(t, ctx) {
  const { body, scale, textWidthTw, stats } = ctx;
  // Kolonner: cellene i første rad; mellomrom mellom bokser blir smale, tomme kolonner.
  const firstRow = t.rows[0].cells;
  const cols = [];
  firstRow.forEach((c, i) => {
    if (i > 0) {
      const gap = c.bbox[0] - firstRow[i - 1].bbox[2];
      if (gap > 4) cols.push({ gap: true, w: gap });
    }
    cols.push({ cell: i, w: c.bbox[2] - c.bbox[0] });
  });
  let widths = cols.map((c) => Math.max(100, Math.round(c.w * scale * PT_TO_TWIP)));
  const sum = widths.reduce((a, b) => a + b, 0);
  if (sum > textWidthTw) widths = widths.map((w) => Math.floor(w * textWidthTw / sum));

  const rows = t.rows.map((r) => new TableRow({
    cantSplit: true,
    children: cols.map((col, ci) => {
      if (col.gap) {
        return new TableCell({ width: { size: widths[ci], type: WidthType.DXA }, borders: { top: NONE, bottom: NONE, left: NONE, right: NONE }, children: [new Paragraph({})] });
      }
      const box = r.cells[col.cell];
      const lines = box.items.filter((x) => x.spans);
      const imgs = box.items.filter((x) => x.type === 'image');
      const entries = linesToEntries(lines, body);
      promoteBoldHeadings(entries);
      const children = entries.map((e) => entryParagraph(e, ctx, { spacing: { before: 0, after: 60 } }));
      for (const img of imgs) {
        if (img.bbox[2] - img.bbox[0] < 24 || img.bbox[3] - img.bbox[1] < 24) continue;
        const para = imageParagraph(img, (box.bbox[2] - box.bbox[0]) * scale, 600);
        if (para) { children.push(para); stats.images++; }
      }
      for (const e of entries) stats[e.kind === 'heading' ? 'headings' : 'paragraphs']++;
      if (!children.length) children.push(new Paragraph({}));
      return new TableCell({
        width: { size: widths[ci], type: WidthType.DXA },
        verticalAlign: VerticalAlign.TOP,
        margins: { top: 80, bottom: 80, left: 120, right: 120 },
        ...(box.fill ? { shading: { type: ShadingType.CLEAR, color: 'auto', fill: box.fill } } : {}),
        borders: { top: edge(box.top || box.border), bottom: edge(box.border), left: edge(box.border), right: edge(box.border) },
        children,
      });
    }),
  }));
  stats.boxes += t.rows.reduce((n, r) => n + r.cells.length, 0);
  return new Table({
    rows,
    columnWidths: widths,
    width: { size: widths.reduce((a, b) => a + b, 0), type: WidthType.DXA },
    borders: { top: NONE, bottom: NONE, left: NONE, right: NONE, insideHorizontal: NONE, insideVertical: NONE },
  });
}

// ---------- 5. Topp-/bunntekst og sidetall som gjentas ----------
function findRepeatedMargins(pages) {
  const key = (t) => t.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().toLowerCase();
  const count = new Map();
  for (const p of pages) {
    const seen = new Set();
    for (const b of p.blocks) {
      if (b.type !== 'text') continue;
      const inMargin = b.bbox[1] < p.ph * 0.13 || b.bbox[3] > p.ph * 0.87;
      if (!inMargin) continue;
      const k = key(b.lines.map(lineText).join(' '));
      if (k && !seen.has(k)) { seen.add(k); count.set(k, (count.get(k) || 0) + 1); }
    }
  }
  const min = pages.length < 3 ? 99 : Math.max(2, Math.ceil(pages.length * 0.3));
  return { key, repeated: new Set([...count].filter(([, n]) => n >= min).map(([k]) => k)) };
}

// ---------- 6. Hele dokumentet ----------
export async function exportDocx(bytes, { password, pageBreaks = true, images = true, boxes: useBoxes = true, title = '' } = {}) {
  const doc = openPdf(bytes, password);
  const pages = [];
  try {
    const n = doc.countPages();
    for (let i = 0; i < n; i++) {
      const page = doc.loadPage(i);
      pages.push(readPage(page, { images }));
      page.destroy?.();
    }

    // Brødtekststørrelse: den vanligste skriftstørrelsen (vektet med antall tegn).
    const sizeCount = new Map();
    for (const p of pages) for (const b of p.blocks) if (b.type === 'text') {
      for (const l of b.lines) for (const s of l.sizes) sizeCount.set(s, (sizeCount.get(s) || 0) + 1);
    }
    const body = [...sizeCount].sort((a, b) => b[1] - a[1])[0]?.[0] || 11;
    const baseHalf = Math.round(Math.max(9, Math.min(12, body)) * 2); // brødtekst i Word: som i PDF-en, 9–12 pt
    const margins = findRepeatedMargins(pages);
    const first = pages[0] || { pw: 595, ph: 842 };
    const textWidthPt = first.pw - 2 * MARGIN_PT;
    const textWidthTw = Math.round(textWidthPt * PT_TO_TWIP);
    const stats = { pages: pages.length, emptyPages: 0, paragraphs: 0, headings: 0, images: 0, boxes: 0 };
    const entries = []; // { kind, opts, runs? | node?, pi, firstOnPage }

    pages.forEach((p, pi) => {
      const hasText = p.blocks.some((b) => b.type === 'text');
      if (!hasText) stats.emptyPages++;
      let firstOnPage = true;
      const push = (e) => { entries.push({ ...e, pi, firstOnPage: firstOnPage && pi > 0 }); firstOnPage = false; };

      // Fjern sidetall og gjentatt topp-/bunntekst.
      p.blocks = p.blocks.filter((b) => {
        if (b.type !== 'text') return true;
        const t = b.lines.map(lineText).join(' ').trim();
        const inMargin = b.bbox[3] < p.ph * 0.09 || b.bbox[1] > p.ph * 0.91;
        if (inMargin && PAGE_NO_RE.test(t)) return false;
        const inBand = b.bbox[1] < p.ph * 0.13 || b.bbox[3] > p.ph * 0.87;
        return !(inBand && margins.repeated.has(margins.key(t)));
      });

      const tables = useBoxes ? buildTables(assignToBoxes(p, findBoxes(p))) : [];
      const all = p.blocks.flatMap((b) => (b.type === 'text' ? b.lines.map((l) => l.bbox) : [b.bbox]));
      const contentW = all.length ? Math.max(...all.map((b) => b[2])) - Math.min(...all.map((b) => b[0])) : textWidthPt;
      const ctx = { body, baseHalf, scale: Math.min(1, textWidthPt / Math.max(1, contentW)), textWidthTw, stats };

      // Lesefølge: frie linjer samles til avsnitt; en tabell settes inn der den først dukker opp.
      let pending = [];
      const flush = () => { for (const e of linesToEntries(pending, body)) push(e); pending = []; };
      const emitted = new Set();
      const emitTable = (t) => {
        if (emitted.has(t)) return;
        flush();
        emitted.add(t);
        push({ kind: 'table', node: buildTable(t, ctx) });
      };
      for (const b of p.blocks) {
        if (b.type === 'image') {
          if (b.box?.table) { emitTable(b.box.table); continue; }
          const [x0, y0, x1, y1] = b.bbox;
          const w = x1 - x0, h = y1 - y0;
          if (w < 24 || h < 24) continue; // ikoner og småpynt
          if (hasText && w * h > p.pw * p.ph * 0.6) continue; // skannet side under OCR-tekst
          flush();
          const para = imageParagraph(b, textWidthPt, first.ph - 2 * MARGIN_PT);
          if (para) { push({ kind: 'image', node: para }); stats.images++; }
          continue;
        }
        for (const l of b.lines) {
          if (l.box?.table) emitTable(l.box.table);
          else pending.push(l);
        }
      }
      flush();
    });

    promoteBoldHeadings(entries);

    // Avsnitt som fortsetter over sideskiftet slås sammen igjen.
    for (let i = 1; i < entries.length; i++) {
      const e = entries[i], prev = entries[i - 1];
      if (!e.firstOnPage || e.kind !== 'para' || !['para', 'bullet'].includes(prev.kind)) continue;
      if (END_RE.test(entryText(prev)) || !/^[a-zæøåäöüé(]/.test(entryText(e))) continue;
      const last = prev.runs[prev.runs.length - 1];
      last.text = /-$/.test(last.text) ? last.text.slice(0, -1) : last.text + ' ';
      prev.runs.push(...e.runs);
      entries.splice(i, 1);
      if (entries[i] && entries[i].pi === e.pi) entries[i].firstOnPage = true;
      i--;
    }
    for (const e of entries) {
      if (e.kind === 'heading') stats.headings++;
      else if (e.kind === 'para' || e.kind === 'bullet') stats.paragraphs++;
    }

    const children = [];
    for (const e of entries) {
      const brk = e.firstOnPage && pageBreaks;
      if (e.node) {
        if (brk) children.push(new Paragraph({ pageBreakBefore: true, spacing: { after: 0 } }));
        children.push(e.node);
        // Word slår sammen tabeller som står rett etter hverandre; et tomt avsnitt skiller dem.
        if (e.kind === 'table') children.push(new Paragraph({ spacing: { after: 60 } }));
        continue;
      }
      children.push(entryParagraph(e, { body, baseHalf }, brk ? { pageBreakBefore: true } : {}));
    }
    if (!children.length) children.push(new Paragraph({ children: [] }));

    const document = new Document({
      creator: 'PDF-leser',
      title: title || undefined,
      styles: {
        default: { document: { run: { font: 'Calibri', size: baseHalf }, paragraph: { spacing: { after: 120, line: 264 } } } },
        paragraphStyles: [
          { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 32, bold: true, color: '1F3864' }, paragraph: { spacing: { before: 360, after: 160 } } },
          { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 26, bold: true, color: '2F5496' }, paragraph: { spacing: { before: 280, after: 120 } } },
          { id: 'Heading3', name: 'Heading 3', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 23, bold: true, color: '1F2937' }, paragraph: { spacing: { before: 220, after: 80 } } },
        ],
      },
      numbering: {
        config: [{
          reference: 'kuler',
          levels: [{ level: 0, format: LevelFormat.BULLET, text: '•', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 360, hanging: 360 } } } }],
        }],
      },
      sections: [{
        properties: {
          page: {
            size: { width: Math.round(first.pw * PT_TO_TWIP), height: Math.round(first.ph * PT_TO_TWIP) },
            margin: { top: Math.round(MARGIN_PT * PT_TO_TWIP), bottom: Math.round(MARGIN_PT * PT_TO_TWIP), left: Math.round(MARGIN_PT * PT_TO_TWIP), right: Math.round(MARGIN_PT * PT_TO_TWIP) },
          },
        },
        children,
      }],
    });
    const buf = new Uint8Array(await Packer.toArrayBuffer(document));
    return { data: buf, stats };
  } finally {
    doc.destroy?.();
  }
}
