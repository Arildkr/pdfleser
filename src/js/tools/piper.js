// Naturlige norske stemmer (Piper) for høytlesning. Talesyntesen kjører i tts-worker.js;
// her spilles lyden av med Web Audio, så pause/stopp virker som for systemstemmene.

const HF = 'https://huggingface.co';
export const PIPER_VOICES = [
  {
    id: 'piper:vox',
    name: 'Vox (naturlig)',
    url: `${HF}/rasmusjs/nb_NO-vox-medium/resolve/a36ead8f7c914289997e5681a6bbf1386887efab/nb_NO-vox-medium.onnx`,
    mb: 64,
  },
  {
    id: 'piper:talesyntese',
    name: 'Talesyntese (naturlig)',
    url: `${HF}/rhasspy/piper-voices/resolve/787e2bde51f316fdd6727dbe37b765f37c766413/no/no_NO/talesyntese/medium/no_NO-talesyntese-medium.onnx`,
    mb: 63,
  },
];
// Første nedlasting: stemmen + uttaledata (18 MB).
export const FIRST_DOWNLOAD_MB = 18;

export const piperVoice = (id) => PIPER_VOICES.find((v) => v.id === id);

let worker = null;
let seq = 0;
const pending = new Map();
let onProgress = null;

function call(type, payload = {}, transfer) {
  worker ??= createWorker();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, type, ...payload }, transfer || []);
  });
}

function createWorker() {
  const w = new Worker(new URL('./tts-worker.js', import.meta.url), { type: 'module' });
  w.onmessage = ({ data }) => {
    if (data.type === 'progress') return onProgress?.(data);
    const p = pending.get(data.id);
    if (!p) return;
    pending.delete(data.id);
    if (data.error) p.reject(new Error(data.error)); else p.resolve(data.result);
  };
  w.onerror = (e) => {
    for (const p of pending.values()) p.reject(new Error(e.message || 'Talesyntesen krasjet'));
    pending.clear();
    worker = null;
  };
  return w;
}

export const setPiperProgress = (fn) => { onProgress = fn; };
export const isDownloaded = (voice) => call('stored', { urls: [voice.url, `${voice.url}.json`] });
export const loadVoice = (voice) => call('load', { url: voice.url });
export const synthesize = (voice, text, rate) => call('speak', { url: voice.url, text, rate });
export const clearVoices = () => call('clear');

// Avspilling av ferdig syntetisert lyd.
export class PiperPlayer {
  constructor() { this.ctx = null; this.src = null; }

  play({ pcm, sampleRate }) {
    this.ctx ??= new AudioContext();
    if (this.ctx.state === 'suspended') this.ctx.resume();
    const buf = this.ctx.createBuffer(1, pcm.length, sampleRate);
    buf.copyToChannel(pcm, 0);
    return new Promise((resolve) => {
      this.stopSource();
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.ctx.destination);
      src.onended = () => { if (this.src === src) this.src = null; resolve(); };
      this.src = src;
      src.start();
    });
  }

  pause() { this.ctx?.suspend(); }
  resume() { this.ctx?.resume(); }
  stopSource() {
    const s = this.src;
    this.src = null;
    if (s) { s.onended = null; try { s.stop(); } catch { /* allerede stoppet */ } }
  }
  stop() { this.stopSource(); this.ctx?.resume(); }
}
