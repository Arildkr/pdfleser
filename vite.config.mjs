import { defineConfig } from 'vite';
import { cpSync, existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

// pdf.js trenger cmaps (asiatiske skrifter), standardfonter, wasm-dekodere
// og ikoner. De kopieres til public/pdfjs slik at de følger med i bygget.
function copyPdfjsAssets() {
  const src = resolve('node_modules/pdfjs-dist');
  const dest = resolve('src/public/pdfjs');
  for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
    if (!existsSync(resolve(dest, dir))) cpSync(resolve(src, dir), resolve(dest, dir), { recursive: true });
  }
  if (!existsSync(resolve(dest, 'images'))) cpSync(resolve(src, 'web/images'), resolve(dest, 'images'), { recursive: true });
}

copyPdfjsAssets();

// To bygg fra samme kode:
//   npm run build      → dist/      (skrivebordsappen, Electron)
//   npm run build:web  → dist-web/  (nettversjonen; window.api lages i src/js/platform/web.js)
// Nettversjonen henter tesseract-arbeider og språkdata fra jsDelivr (første gang per språk).
const CDN = 'https://cdn.jsdelivr.net';
const webCsp = () => ({
  name: 'web-csp',
  transformIndexHtml(html) {
    return html
      .replace("script-src 'self' 'wasm-unsafe-eval'", `script-src 'self' 'wasm-unsafe-eval' blob: ${CDN}`)
      .replace("connect-src 'self' data: blob: ws://localhost:*", `connect-src 'self' data: blob: ws://localhost:* ${CDN}`)
      .replace('<title>PDF-leser</title>', '<title>PDF-leser</title>\n  <link rel="manifest" href="./manifest.webmanifest">');
  },
});

// Service worker for nettversjonen: appen virker uten nett etter første besøk.
// Alle filer fra bygget lagres ved installasjon; pdf.js-ressurser og OCR-filer fra jsDelivr
// lagres første gang de brukes.
const serviceWorker = () => ({
  name: 'service-worker',
  apply: 'build',
  generateBundle(_opts, bundle) {
    // Talemotoren (ort-wasm, 15 MB) lagres først når høytlesning med naturlig stemme brukes.
    const files = Object.keys(bundle).filter((f) => !f.endsWith('.map') && !/ort-wasm/.test(f));
    const shell = ['./', 'index.html', 'manifest.webmanifest', 'icon.png', 'l10n/locale.json', 'l10n/nb-NO/viewer.ftl', ...files];
    const version = createHash('sha256').update(files.sort().join('|')).digest('hex').slice(0, 12);
    const src = readFileSync(resolve('src/sw-template.js'), 'utf8')
      .replace('__VERSION__', version)
      .replace('__SHELL__', JSON.stringify(shell));
    this.emitFile({ type: 'asset', fileName: 'sw.js', source: src });
  },
});

export default defineConfig(({ mode }) => {
  const web = mode === 'web';
  return {
    root: 'src',
    base: './',
    define: { 'import.meta.env.VITE_TARGET': JSON.stringify(web ? 'web' : 'electron') },
    plugins: web ? [webCsp(), serviceWorker()] : [],
    publicDir: 'public',
    worker: { format: 'es' },
    optimizeDeps: { exclude: ['mupdf'] },
    build: {
      outDir: web ? '../dist-web' : '../dist',
      emptyOutDir: true,
      target: 'esnext',
      chunkSizeWarningLimit: 4000,
      rollupOptions: {
        input: web
          ? { main: resolve('src/index.html') }
          : { main: resolve('src/index.html'), print: resolve('src/print.html') },
      },
    },
    server: { port: 5199, strictPort: true, fs: { allow: [resolve('.')] } },
  };
});
