// Lesehjelp: høytlesning med nettleserens/Windows sine stemmer, og en leselinjal som følger musen.
import { el, icon, toast } from '../ui.js';
import { PIPER_VOICES, FIRST_DOWNLOAD_MB, piperVoice, synthesize, setPiperProgress, PiperPlayer } from './piper.js';

// ---------- Høytlesning ----------
// Leser setning for setning (lange ytringer blir kuttet i noen nettlesere), fra markert tekst
// eller fra toppen av gjeldende side, og blar videre til neste side.
export class ReadAloud {
  constructor(app) {
    this.app = app;
    this.bar = null;
    this.queue = [];
    this.playing = false;
    this.paused = false;
    this.token = 0;
    this.player = new PiperPlayer();
    this.prefetch = null; // { key, promise } for neste setning med naturlig stemme
    if ('speechSynthesis' in window) speechSynthesis.addEventListener?.('voiceschanged', () => this.fillVoices());
  }

  get supported() { return 'speechSynthesis' in window || 'AudioContext' in window; }

  voices() {
    const all = 'speechSynthesis' in window ? speechSynthesis.getVoices() : [];
    const nor = all.filter((v) => /^(nb|no|nn)\b/i.test(v.lang) || /norw|norsk/i.test(v.name));
    // Naturlige (nett)stemmer i Edge låter best; ellers lokale Windows-stemmer.
    nor.sort((a, b) => (/natural|online/i.test(b.name) ? 1 : 0) - (/natural|online/i.test(a.name) ? 1 : 0));
    return { nor, all };
  }

  async start(tab, { fromSelection = true } = {}) {
    if (!this.supported) return toast('Nettleseren har ikke høytlesning.', { type: 'error' });
    this.stop();
    this.tab = tab;
    this.ensureBar();
    const sel = fromSelection ? window.getSelection()?.toString().trim() : '';
    this.page = tab.currentPage;
    this.queue = sel ? splitSentences(sel) : await this.pageSentences(this.page);
    this.fromSelection = !!sel;
    this.playing = true;
    this.paused = false;
    this.bar.hidden = false;
    this.syncButtons();
    this.next();
  }

  async pageSentences(n) {
    const page = await this.tab.doc.getPage(n);
    const tc = await page.getTextContent();
    // Bygg linjer, så overskrifter (korte linjer uten punktum) kan leses som egne setninger.
    const lines = [''];
    for (const it of tc.items) {
      lines[lines.length - 1] += it.str || '';
      if (it.hasEOL) lines.push('');
    }
    const blocks = [];
    let cur = '';
    lines.map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).forEach((line, i, all) => {
      const nextLine = all[i + 1] || '';
      if (/\p{L}-$/u.test(line)) { cur += line.slice(0, -1); return; } // orddeling: «fortel-» + «ling»
      cur += (cur && !cur.endsWith(' ') ? ' ' : '') + line;
      const heading = line.length <= 70 && !/[.,;:!?…»"\-–]$/.test(line) && /^[«"(]?[\p{Lu}\d]/u.test(nextLine);
      if (heading) { blocks.push(cur); cur = ''; }
    });
    if (cur) blocks.push(cur);
    return blocks.flatMap(splitSentences);
  }

  async next() {
    const my = this.token;
    while (this.playing && !this.queue.length) {
      if (this.fromSelection || this.page >= this.tab.pageCount) return this.stop();
      this.page++;
      this.tab.viewer.currentPageNumber = this.page;
      this.queue = await this.pageSentences(this.page);
      if (my !== this.token) return;
    }
    if (!this.playing) return;
    const sentence = this.queue.shift();
    this.current.textContent = sentence;
    const pv = piperVoice(this.voiceSel.value);
    if (pv) return this.speakPiper(pv, sentence, my);
    const u = new SpeechSynthesisUtterance(sentence);
    const voice = speechSynthesis.getVoices().find((v) => v.voiceURI === this.voiceSel.value);
    if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = 'nb-NO';
    u.rate = +this.rateSel.value;
    u.onend = () => { if (my === this.token && this.playing && !this.paused) this.next(); };
    u.onerror = (e) => { if (my === this.token && e.error !== 'interrupted' && e.error !== 'canceled') { this.stop(); toast(`Høytlesning stoppet: ${e.error}`, { type: 'error' }); } };
    speechSynthesis.speak(u);
  }

  // Naturlig stemme: lag lyden for setningen (neste setning lages mens denne spilles).
  async speakPiper(voice, sentence, my) {
    const rate = +this.rateSel.value;
    const audio = (text) => {
      const key = `${voice.id}|${rate}|${text}`;
      if (this.prefetch?.key === key) return this.prefetch.promise;
      return synthesize(voice, text, rate);
    };
    let pcm;
    try {
      const first = !this.voiceReady?.has(voice.id);
      if (first) {
        this.hint.hidden = false;
        this.hint.textContent = 'Gjør klar stemmen …';
        this.hint.title = 'Stemmen lastes ned bare første gang. Etterpå virker den uten nett.';
        setPiperProgress(({ loaded, total }) => {
          if (my !== this.token) return;
          this.hint.textContent = total
            ? `Laster ned stemme … ${Math.round((loaded / total) * 100)} %`
            : `Laster ned stemme … ${Math.round(loaded / 1e6)} MB`;
        });
      }
      pcm = await audio(sentence);
      (this.voiceReady ??= new Set()).add(voice.id);
      if (first) { this.hint.hidden = true; setPiperProgress(null); }
    } catch (err) {
      if (my !== this.token) return;
      setPiperProgress(null);
      this.hint.hidden = true;
      const sys = [...this.voiceSel.options].find((o) => !piperVoice(o.value));
      toast(`Fikk ikke brukt den naturlige stemmen (${err.message}).${sys ? ' Bruker en annen stemme.' : ''}`, { type: 'error' });
      if (!sys) return this.stop();
      this.voiceSel.value = sys.value;
      this.queue.unshift(sentence);
      return this.next();
    }
    if (my !== this.token || !this.playing) return;
    const upcoming = this.queue[0];
    this.prefetch = upcoming ? { key: `${voice.id}|${rate}|${upcoming}`, promise: synthesize(voice, upcoming, rate) } : null;
    this.prefetch?.promise.catch(() => {});
    await this.player.play(pcm);
    if (my === this.token && this.playing) this.next();
  }

  togglePause() {
    if (!this.playing) return;
    this.paused = !this.paused;
    if (piperVoice(this.voiceSel.value)) { if (this.paused) this.player.pause(); else this.player.resume(); }
    else if (this.paused) speechSynthesis.pause(); else speechSynthesis.resume();
    this.syncButtons();
  }

  stop() {
    this.token++;
    this.playing = false;
    this.paused = false;
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    this.player.stop();
    this.prefetch = null;
    setPiperProgress(null);
    if (this.bar) this.bar.hidden = true;
  }

  ensureBar() {
    if (this.bar) return;
    this.pauseBtn = el('button', { class: 'icon-btn', title: 'Pause', onclick: () => this.togglePause() });
    this.voiceSel = el('select', { class: 'tts-voice', title: 'Stemme', onchange: () => { this.app.set('ttsVoice2', this.voiceSel.value); this.restartSentence(); } });
    this.rateSel = el('select', { class: 'tts-rate', title: 'Fart', onchange: () => { this.app.set('ttsRate', this.rateSel.value); this.restartSentence(); } });
    for (const [v, l] of [['0.8', 'Sakte'], ['1', 'Normal'], ['1.2', 'Litt raskere'], ['1.5', 'Rask']]) this.rateSel.append(el('option', { value: v, selected: v === String(this.app.settings.ttsRate || '1') }, l));
    this.current = el('span', { class: 'tts-text' });
    this.hint = el('span', { class: 'tts-hint', hidden: true });
    this.bar = el('div', { class: 'tts-bar', hidden: true, role: 'region', 'aria-label': 'Høytlesning' },
      el('span', { class: 'tts-icon', html: icon('volume', 16) }),
      this.pauseBtn,
      el('button', { class: 'icon-btn', title: 'Stopp', html: icon('stop', 16), onclick: () => this.stop() }),
      this.current, this.hint, this.voiceSel, this.rateSel);
    document.body.append(this.bar);
    this.fillVoices();
  }

  // Start setningen på nytt med ny stemme/fart.
  restartSentence() {
    if (!this.playing) return;
    const cur = this.current.textContent;
    this.token++;
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    this.player.stop();
    this.prefetch = null;
    if (cur) this.queue.unshift(cur);
    this.paused = false;
    this.syncButtons();
    this.next();
  }

  // Naturlige stemmer (Piper) først; de lastes ned første gang. Så stemmene i Windows/nettleseren.
  // Uten valgt stemme brukes en naturlig nettstemme i Edge hvis den finnes, ellers Piper.
  fillVoices() {
    if (!this.voiceSel) return;
    const { nor } = this.voices();
    const edgeNatural = nor.find((v) => /natural|online/i.test(v.name));
    const want = this.app.settings.ttsVoice2 || (edgeNatural ? edgeNatural.voiceURI : PIPER_VOICES[0].id);
    const opt = (value, label) => el('option', { value, selected: value === want }, label);
    const groups = [el('optgroup', { label: `Naturlige stemmer (${FIRST_DOWNLOAD_MB + PIPER_VOICES[0].mb} MB første gang)` },
      ...PIPER_VOICES.map((v) => opt(v.id, v.name)))];
    if (nor.length) {
      groups.push(el('optgroup', { label: window.api.isWeb ? 'Nettleserens stemmer' : 'Windows-stemmer' },
        ...nor.map((v) => opt(v.voiceURI, v.name.replace(/^Microsoft /, '').replace(/ - .*$/, '').replace(/ Online \(Natural\)/, ' (naturlig, på nett)')))));
    }
    this.voiceSel.replaceChildren(...groups);
    if (![...this.voiceSel.options].some((o) => o.selected)) this.voiceSel.value = PIPER_VOICES[0].id;
  }

  syncButtons() {
    this.pauseBtn.innerHTML = icon(this.paused ? 'play' : 'pause', 16);
    this.pauseBtn.title = this.paused ? 'Fortsett' : 'Pause';
  }
}

export function splitSentences(text) {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const parts = clean.split(/(?<=[.!?…:;])\s+(?=[«"(\[]?[\p{Lu}\d])/u);
  // Svært lange «setninger» (tabeller, lister uten punktum) deles ved komma eller mellomrom.
  const out = [];
  for (const p of parts) {
    if (p.length <= 220) { out.push(p); continue; }
    let rest = p;
    while (rest.length > 220) {
      let cut = rest.lastIndexOf(', ', 200);
      if (cut < 80) cut = rest.lastIndexOf(' ', 200);
      if (cut < 40) cut = 200;
      out.push(rest.slice(0, cut + 1).trim());
      rest = rest.slice(cut + 1);
    }
    if (rest.trim()) out.push(rest.trim());
  }
  return out;
}

// ---------- Leselinjal ----------
// Et lyst bånd følger musen; resten av dokumentet dempes, så det er lettere å holde linja.
export function setReadingRuler(on) {
  document.body.classList.toggle('ruler-on', on);
  let r = document.getElementById('reading-ruler');
  if (!on) { r?.cleanup?.(); r?.remove(); return; }
  if (!r) {
    r = el('div', { id: 'reading-ruler', 'aria-hidden': 'true' }, el('div', { class: 'ruler-shade top' }), el('div', { class: 'ruler-shade bottom' }));
    document.body.append(r);
    const move = (e) => {
      const view = document.querySelector('.doc-pane:not([hidden]) .viewer-container');
      if (!view) { r.classList.remove('visible'); return; }
      const b = view.getBoundingClientRect();
      const inside = e.clientY >= b.top && e.clientY <= b.bottom && e.clientX >= b.left && e.clientX <= b.right;
      r.style.setProperty('--ruler-top', `${b.top}px`);
      r.style.setProperty('--ruler-left', `${b.left}px`);
      r.style.setProperty('--ruler-width', `${b.width}px`);
      r.style.setProperty('--ruler-height', `${b.height}px`);
      r.style.setProperty('--ruler-y', `${e.clientY - b.top}px`);
      r.classList.toggle('visible', inside);
    };
    window.addEventListener('pointermove', move, { passive: true });
    r.cleanup = () => window.removeEventListener('pointermove', move);
  }
}
