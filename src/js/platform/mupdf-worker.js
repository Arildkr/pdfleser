// Egen tråd for MuPDF i nettversjonen: sladding og Word-eksport (tunge jobber som ellers
// ville låst siden). Samme kode som hovedprosessen i skrivebordsappen bruker.
//
// Modulene lastes dynamisk etter at lytteren er satt: MuPDF bruker top-level await, og
// meldinger som kommer før lytteren finnes, ville ellers gått tapt.
const mods = Promise.all([import('../../../electron/redact.mjs'), import('../../../electron/docx-export.mjs'), import('../../../electron/pdf-tools.mjs')]);
const TOOLS = new Set(['info', 'flatten', 'unlock', 'protect', 'compress']);

self.onmessage = async ({ data: { id, op, args } }) => {
  try {
    const [redact, docx, tools] = await mods;
    let result;
    if (op === 'search') result = redact.search(...args);
    else if (op === 'apply') result = redact.apply(...args);
    else if (op === 'docx') result = await docx.exportDocx(...args);
    else if (op.startsWith('tool:') && TOOLS.has(op.slice(5))) result = tools[op.slice(5)](...args);
    else throw new Error(`Ukjent operasjon: ${op}`);
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
