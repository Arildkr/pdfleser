// Lager ikonene Microsoft Store-pakken (MSIX/AppX) trenger, fra build/icon.svg og build/icon-small.svg.
// Tegnes med Edge (playwright-core). Kjør: node build/make-appx-assets.mjs  → build/appx/
import { chromium } from 'playwright-core';
import { readFileSync, mkdirSync } from 'node:fs';

const big = readFileSync('build/icon.svg', 'utf8');
const small = readFileSync('build/icon-small.svg', 'utf8');
const inner = (svg) => svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
mkdirSync('build/appx', { recursive: true });

const jobs = [];
// Ikonet (512×512) sentrert på en gjennomsiktig flate w×h, med størrelse s.
const add = (name, w, h, s, svg = big) => jobs.push({ name, w, h, s, svg });
for (const [scale, k] of [['', 1], ['.scale-200', 2]]) {
  add(`StoreLogo${scale}`, 50 * k, 50 * k, 50 * k);
  add(`Square44x44Logo${scale}`, 44 * k, 44 * k, 44 * k, k === 1 ? small : big);
  add(`SmallTile${scale}`, 71 * k, 71 * k, 50 * k);
  add(`Square150x150Logo${scale}`, 150 * k, 150 * k, 96 * k);
  add(`Wide310x150Logo${scale}`, 310 * k, 150 * k, 96 * k);
  add(`LargeTile${scale}`, 310 * k, 310 * k, 190 * k);
}
// Skarpe ikoner i oppgavelinjen og Start (uten flis bak)
for (const t of [16, 24, 32, 48, 256]) {
  add(`Square44x44Logo.targetsize-${t}`, t, t, t, t <= 32 ? small : big);
  add(`Square44x44Logo.targetsize-${t}_altform-unplated`, t, t, t, t <= 32 ? small : big);
}

const browser = await chromium.launch({ channel: 'msedge' });
const page = await browser.newPage();
for (const { name, w, h, s, svg } of jobs) {
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(`<html><body style="margin:0;background:transparent">
    <svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="display:block">
    <g transform="translate(${(w - s) / 2} ${(h - s) / 2}) scale(${s / 512})">${inner(svg)}</g></svg></body></html>`);
  await page.screenshot({ path: `build/appx/${name}.png`, omitBackground: true });
}
await browser.close();
console.log(`build/appx/: ${jobs.length} ikoner`);
