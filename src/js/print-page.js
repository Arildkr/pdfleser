// Skjult utskriftsvindu i skrivebordsappen: tegner arkene og sier fra når de er klare.
import { renderSheets } from './print-render.js';

window.api.onPrintLoad(async ({ id, data, options }) => {
  try {
    await renderSheets(document, data, options);
    window.api.printRendered(id);
  } catch (err) {
    console.error(err);
    window.api.printRendered(id, String(err.message || err));
  }
});
