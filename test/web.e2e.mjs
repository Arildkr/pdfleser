// Røyktest av nettversjonen i en ekte nettleser. Krever at dist-web/ er bygget (npm run build:web).
// Kjør: npm run test:web   (PW_CHANNEL=msedge bruker installert Edge i stedet for Playwrights Chromium)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist-web');
const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.wasm': 'application/wasm', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ftl': 'text/plain',
};

let server, browser, page, base;
const errors = [];

async function samplePdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 6; i++) {
    doc.addPage([595.28, 841.89]).drawText(`Testside ${i}`, { x: 72, y: 760, size: 24, font });
  }
  return Buffer.from(await doc.save());
}

before(async () => {
  assert.ok(existsSync(path.join(ROOT, 'index.html')), 'dist-web mangler: kjør npm run build:web først');
  server = http.createServer(async (req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.join(ROOT, p);
    if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
    try {
      const data = await readFile(file);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    } catch { res.writeHead(404); res.end('404'); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;

  browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1360, height: 900 } });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text().slice(0, 200)}`); });
  const pdf = await samplePdf();
  await page.route('**/__test/*', (r) => r.fulfill({ body: pdf, contentType: 'application/pdf' }));
});

after(async () => {
  await browser?.close();
  server?.close();
});

const pageText = (n) => page.evaluate(async (n) => {
  const pg = await window.pdfApp.active.doc.getPage(n);
  return (await pg.getTextContent()).items.map((i) => i.str).join(' ');
}, n);

test('appen starter', async () => {
  await page.goto(base);
  await page.waitForSelector('#welcome');
  assert.deepEqual(errors, []);
});

test('åpner en PDF', async () => {
  await page.evaluate(async () => {
    const buf = await (await fetch('/__test/test.pdf')).arrayBuffer();
    await window.pdfApp.openPaths([window.api.pathForFile(new File([buf], 'test.pdf', { type: 'application/pdf' }))]);
  });
  await page.waitForFunction(() => window.pdfApp.active?.doc?.numPages === 6, null, { timeout: 20000 });
  assert.match(await pageText(2), /Testside 2/);
});

test('MuPDF-tråden virker (passord og info)', async () => {
  const res = await page.evaluate(async () => {
    const bytes = await window.pdfApp.active.getBytes();
    const locked = await window.api.pdfTool('protect', bytes, { userPassword: 'abc' });
    return window.api.pdfTool('info', locked);
  });
  assert.deepEqual(res, { encrypted: true, needsPassword: true });
});

test('vannmerke kan legges til, angres og gjøres om', async () => {
  await page.evaluate(() => { window.pdfApp.command('stamp'); });
  await page.waitForSelector('.modal');
  await page.locator('.stamp-section').nth(2).locator('input[type=checkbox]').check();
  await page.locator('.modal button:has-text("Legg til")').click();
  await page.waitForSelector('.modal', { state: 'detached' });
  await page.waitForFunction(() => window.pdfApp.active.dirty);
  assert.match(await pageText(1), /UTKAST/);

  await page.locator('#btn-undo').click();
  await page.waitForFunction(() => !window.pdfApp.active.dirty);
  assert.doesNotMatch(await pageText(1), /UTKAST/);

  await page.keyboard.press('Control+y');
  await page.waitForFunction(() => window.pdfApp.active.dirty);
  assert.match(await pageText(1), /UTKAST/);
});

test('Verktøy-menyen åpnes, og lukkes med Escape og nytt klikk', async () => {
  const btn = page.locator('button:has-text("Verktøy")').first();
  await btn.click();
  await page.waitForSelector('.popup-menu');
  assert.ok(await page.locator('.popup-item:has-text("Gjør filen mindre")').isVisible());
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.popup-menu').count(), 0);
  await btn.click();
  await page.waitForSelector('.popup-menu');
  await btn.click();
  assert.equal(await page.locator('.popup-menu').count(), 0);
});

test('service worker er registrert (frakoblet bruk)', async () => {
  const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
  assert.equal(scope, base);
});

test('ingen feil i konsollen', () => {
  assert.deepEqual(errors, []);
});
