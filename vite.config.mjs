import { defineConfig } from 'vite';
import { cpSync, existsSync } from 'node:fs';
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

export default defineConfig({
  root: 'src',
  base: './',
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    target: 'esnext',
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      input: {
        main: resolve('src/index.html'),
        print: resolve('src/print.html'),
      },
    },
  },
  server: { port: 5199, strictPort: true },
});
