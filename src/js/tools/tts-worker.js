// Nevral talesyntese (Piper) i en egen tråd: eSpeak NG gjør tekst om til lyder (fonemer),
// og en VITS-modell (ONNX) lager lyden. Alt kjører lokalt; filene lastes ned første gang
// og lagres i IndexedDB, så senere bruk virker uten nett.
import * as ort from 'onnxruntime-web/wasm';
import createPiperPhonemize from '../vendor/piper-phonemize.js';

const PHONEMIZE = 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize';

// Emscripten-koden kjenner bare igjen klassiske arbeidere; i en modul-arbeider finnes ikke importScripts.
if (typeof self.importScripts !== 'function') self.importScripts = () => { throw new Error('importScripts'); };

// ---------- Lagring av nedlastede filer ----------
const DB = 'pdfleser-tts';
let dbp;
function db() {
  dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function idb(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const tx = d.transaction('files', mode);
    const req = fn(tx.objectStore('files'));
    tx.oncomplete = () => res(req?.result);
    tx.onerror = () => rej(tx.error);
  });
}

// Henter en fil (fra lageret hvis den finnes), og melder fremdrift for store filer.
async function getFile(url, label) {
  const hit = await idb('readonly', (s) => s.get(url)).catch(() => null);
  if (hit) return hit;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Nedlasting feilet (${res.status})`);
  const total = +res.headers.get('Content-Length') || 0;
  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0, last = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    if (label && loaded - last > 512 * 1024) { last = loaded; postMessage({ type: 'progress', label, loaded, total }); }
  }
  const buf = new Uint8Array(loaded);
  let o = 0;
  for (const c of chunks) { buf.set(c, o); o += c.length; }
  await idb('readwrite', (s) => s.put(buf.buffer, url)).catch(() => {});
  return buf.buffer;
}

async function isStored(urls) {
  const keys = await idb('readonly', (s) => s.getAllKeys()).catch(() => []);
  return urls.every((u) => keys.includes(u));
}

// ---------- Fonemer ----------
let phon = null; // { wasm, data }
async function loadPhonemizer() {
  if (phon) return;
  const [wasm, data] = await Promise.all([
    getFile(`${PHONEMIZE}.wasm`),
    getFile(`${PHONEMIZE}.data`, 'uttaledata'),
  ]);
  phon = { wasm, data };
}

function phonemize(text, voice) {
  return new Promise((resolve, reject) => {
    let ids = null;
    createPiperPhonemize({
      wasmBinary: phon.wasm,
      getPreloadedPackage: () => phon.data,
      locateFile: (f) => f,
      print: (line) => { try { ids = JSON.parse(line).phoneme_ids; } catch { /* ikke JSON */ } },
      printErr: () => {},
    }).then((mod) => {
      mod.callMain(['-l', voice, '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']);
      if (ids) resolve(ids); else reject(new Error('Fant ingen fonemer'));
    }, reject);
  });
}

// ---------- Modell ----------
let model = null; // { url, session, config }
async function loadModel(url) {
  if (model?.url === url) return model;
  await loadPhonemizer();
  ort.env.wasm.numThreads = 1; // flere tråder krever cross-origin isolation
  const config = JSON.parse(new TextDecoder().decode(await getFile(`${url}.json`)));
  const bytes = await getFile(url, 'stemme');
  const session = await ort.InferenceSession.create(new Uint8Array(bytes), { executionProviders: ['wasm'] });
  model = { url, session, config };
  return model;
}

async function synth(text, rate) {
  const { session, config } = model;
  const ids = await phonemize(text, config.espeak.voice);
  const inf = config.inference || {};
  const feeds = {
    input: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new ort.Tensor('float32', Float32Array.from([
      inf.noise_scale ?? 0.667, (inf.length_scale ?? 1) / (rate || 1), inf.noise_w ?? 0.8,
    ]), [3]),
  };
  if (config.num_speakers > 1) feeds.sid = new ort.Tensor('int64', BigInt64Array.from([0n]), [1]);
  const { output } = await session.run(feeds);
  return { pcm: Float32Array.from(output.data), sampleRate: config.audio.sample_rate };
}

let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  const { id, type } = data;
  queue = queue.then(async () => {
    try {
      if (type === 'stored') return postMessage({ id, result: await isStored(data.urls) });
      if (type === 'load') { await loadModel(data.url); return postMessage({ id, result: true }); }
      if (type === 'speak') {
        await loadModel(data.url);
        const { pcm, sampleRate } = await synth(data.text, data.rate);
        return postMessage({ id, result: { pcm, sampleRate } }, [pcm.buffer]);
      }
      if (type === 'clear') {
        await idb('readwrite', (s) => s.clear());
        model = null; phon = null;
        return postMessage({ id, result: true });
      }
    } catch (err) {
      postMessage({ id, error: err?.message || String(err) });
    }
  });
};
