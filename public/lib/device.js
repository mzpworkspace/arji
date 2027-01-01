// The network, files, the microphone and the speaker.

/** An error with a code that i18n.js has words for. */
export class ApiError extends Error {
  /** @param {string} code */
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/** @param {string} path @param {object} body @param {AbortSignal} [signal] */
async function send(path, body, signal) {
  let response;
  try {
    response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError('offline');
  }
  if (response.ok) return response;
  const problem = await response.json().catch(() => ({}));
  throw new ApiError(problem.error ?? 'other');
}

/** @param {string} path @param {object} body */
export const post = async (path, body) => (await send(path, body)).json();

/** Calls `onEvent` for each line of JSON as it arrives. @param {string} path @param {object} body @param {(event: any) => void} onEvent */
export async function postStream(path, body, onEvent) {
  const response = await send(path, body);
  if (!response.body) throw new ApiError('other');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = '', finished = false;
  for (;;) {
    const { done, value } = await reader.read().catch(() => { throw new ApiError('offline'); });
    if (done) break;
    const lines = (rest + value).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) {
      const event = JSON.parse(line);
      if (event.type === 'error') throw new ApiError(event.error);
      finished ||= event.type === 'done';
      onEvent(event);
    }
  }
  if (!finished) throw new ApiError('cut_off');
}

/** @param {Blob} blob @returns {Promise<string>} */
export const blobToBase64 = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

const LONG_SIDE = 2400;

/** @param {number} width @param {number} height */
function newCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width);
  canvas.height = Math.round(height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new ApiError('other');
  return { canvas, ctx };
}

/** Opens a photo or the pages of a PDF, as pictures. @param {Blob} file @param {number} max @returns {Promise<HTMLCanvasElement[]>} */
export async function openFile(file, max) {
  if (max < 1) return [];
  try {
    if (file.type === 'application/pdf') return await openPdf(file, max);
    const picture = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, LONG_SIDE / Math.max(picture.width, picture.height));
    const { canvas, ctx } = newCanvas(picture.width * scale, picture.height * scale);
    ctx.drawImage(picture, 0, 0, canvas.width, canvas.height);
    picture.close();
    return [canvas];
  } catch (error) {
    console.error(error);
    throw new ApiError('bad_file');
  }
}

/** @param {Blob} file @param {number} max */
async function openPdf(file, max) {
  const pdfjs = await import(/** @type {string} */ ('/vendor/pdf.min.mjs'));
  pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.mjs';
  const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false }).promise;
  const pages = [];
  for (let n = 1; n <= Math.min(pdf.numPages, max); n++) {
    const page = await pdf.getPage(n);
    const size = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: LONG_SIDE / Math.max(size.width, size.height) });
    const { canvas, ctx } = newCanvas(viewport.width, viewport.height);
    await page.render({ canvas, canvasContext: ctx, viewport }).promise;
    pages.push(canvas);
  }
  return pages;
}

const LONGEST = 45_000;

/** Records one answer. */
export class Recorder {
  /** @type {MediaRecorder | null} */
  #recorder = null;
  /** @type {Blob[]} */
  #chunks = [];
  #loudest = 0;
  #cleanUp = () => {};

  get active() { return this.#recorder?.state === 'recording'; }

  /** @param {(level: number) => void} onLevel @param {() => void} onTooLong */
  async start(onLevel, onTooLong) {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((m) => MediaRecorder.isTypeSupported(m));
    const recorder = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 32_000 });
    this.#chunks = [];
    this.#loudest = 0;
    recorder.ondataavailable = (e) => this.#chunks.push(e.data);

    const context = new AudioContext();
    const meter = context.createAnalyser();
    meter.fftSize = 512;
    context.createMediaStreamSource(stream).connect(meter);
    const wave = new Uint8Array(meter.fftSize);
    const listen = setInterval(() => {
      meter.getByteTimeDomainData(wave);
      const level = Math.min(1, Math.max(...wave.map((v) => Math.abs(v - 128))) / 60);
      this.#loudest = Math.max(this.#loudest, level);
      onLevel(level);
    }, 80);
    const tooLong = setTimeout(onTooLong, LONGEST);
    this.#cleanUp = () => {
      clearInterval(listen);
      clearTimeout(tooLong);
      context.close();
      for (const track of stream.getTracks()) track.stop();
    };
    this.#recorder = recorder;
    recorder.start();
  }

  /** The recording, or null when nobody spoke. @returns {Promise<{ type: string, data: string } | null>} */
  async stop() {
    const recorder = this.#recorder;
    if (!recorder) return null;
    const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
    recorder.stop();
    await stopped;
    this.#cleanUp();
    this.#recorder = null;
    const type = recorder.mimeType.split(';')[0].replace('audio/mp4', 'audio/m4a');
    return this.#loudest < 0.04 ? null : { type, data: await blobToBase64(new Blob(this.#chunks)) };
  }

  cancel() {
    if (!this.#recorder) return;
    this.#recorder.stop();
    this.#cleanUp();
    this.#recorder = null;
  }
}

/** Says sentences aloud: in Gemini's voice, or in the phone's own voice when Gemini's is used up for now. */
export class Speaker {
  on = true;
  #audio = new Audio();
  #turn = 0;
  #geminiRestsUntil = 0;
  /** @type {AbortController | null} */
  #request = null;
  /** @type {Map<string, Blob>} */
  #heard = new Map();

  /** Phones play sound only after a tap, so the first tap plays a moment of silence. */
  unlock() {
    this.#audio.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
    this.#audio.play().catch(() => { /* Blocked sound is not an error: the question is on the screen as well. */ });
  }

  toggle() {
    this.on = !this.on;
    if (!this.on) this.stop();
  }

  stop() {
    this.#turn++;
    this.#request?.abort();
    this.#audio.pause();
    globalThis.speechSynthesis?.cancel();
  }

  /** @param {({ text: string, signature: string } | false | undefined | null)[]} sentences @param {string} lang */
  async say(sentences, lang) {
    this.stop();
    if (!this.on) return;
    const turn = this.#turn;
    for (const sentence of sentences) {
      if (!sentence || !sentence.text) continue;
      const sound = await this.#gemini(sentence);
      if (turn !== this.#turn) return;
      await (sound ? this.#play(sound) : this.#phone(sentence.text, lang));
      if (turn !== this.#turn) return;
    }
  }

  /** @param {{ text: string, signature: string }} sentence @returns {Promise<Blob | null>} */
  async #gemini(sentence) {
    const known = this.#heard.get(sentence.text);
    if (known) return known;
    if (Date.now() < this.#geminiRestsUntil) return null;
    this.#request = new AbortController();
    try {
      const sound = await (await send('/api/speak', sentence, this.#request.signal)).blob();
      this.#heard.set(sentence.text, sound);
      return sound;
    } catch (error) {
      if (error instanceof ApiError) this.#geminiRestsUntil = Date.now() + 120_000;
      return null;
    }
  }

  /** @param {Blob} sound @returns {Promise<void>} */
  #play(sound) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(sound);
      const end = () => { URL.revokeObjectURL(url); resolve(); };
      this.#audio.onended = this.#audio.onerror = this.#audio.onpause = end;
      this.#audio.src = url;
      this.#audio.play().catch(end);
    });
  }

  /** @param {string} text @param {string} lang @returns {Promise<void>} */
  #phone(text, lang) {
    return new Promise((resolve) => {
      if (!globalThis.speechSynthesis) return resolve();
      const words = new SpeechSynthesisUtterance(text);
      words.lang = lang === 'en' ? 'en-IN' : lang;
      words.rate = 0.95;
      words.onend = words.onerror = () => resolve();
      speechSynthesis.speak(words);
    });
  }
}
