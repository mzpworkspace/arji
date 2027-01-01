// The network, files, the microphone and the speaker.
import { EndOfSpeech } from './listen.js';
import { evenLight, findPage, flatSize, straighten } from './page.js';

/** An error with a code that i18n.js has words for. */
export class ApiError extends Error {
  /** @param {string} code @param {{ model: string, status: number, reason: string, ms: number }[]} [tried] the models that were asked in vain */
  constructor(code, tried = []) {
    super(code);
    this.code = code;
    this.tried = tried;
  }
}

/** @param {string} path @param {object | undefined} body sent as JSON; without one the address is only fetched @param {AbortSignal} [signal] */
async function send(path, body, signal) {
  let response;
  try {
    response = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal } : { signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError('offline');
  }
  if (response.ok) return response;
  const problem = await response.json().catch(() => ({}));
  throw new ApiError(problem.error ?? 'other', problem.tried);
}

/** @param {string} path @param {object} body */
export const post = async (path, body) => (await send(path, body)).json();

/** Calls `onEvent` for each line of JSON as it arrives. @param {string} path @param {object | undefined} body @param {(event: any) => void} onEvent */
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
      finished ||= event.type === 'done' || event.type === 'turn';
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

/**
 * Opens a photo or the pages of a PDF, as pictures. Only a photo has to be laid flat.
 * @param {Blob} file @param {number} max @returns {Promise<{ canvas: HTMLCanvasElement, photo: boolean }[]>}
 */
export async function openFile(file, max) {
  if (max < 1) return [];
  try {
    if (file.type === 'application/pdf') return (await openPdf(file, max)).map((canvas) => ({ canvas, photo: false }));
    const picture = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, LONG_SIDE / Math.max(picture.width, picture.height));
    const { canvas, ctx } = newCanvas(picture.width * scale, picture.height * scale);
    ctx.drawImage(picture, 0, 0, canvas.width, canvas.height);
    picture.close();
    return [{ canvas, photo: true }];
  } catch (error) {
    console.error(error);
    throw new ApiError('bad_file');
  }
}

/** @param {HTMLCanvasElement} canvas */
const pixelsOf = (canvas) => /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d')).getImageData(0, 0, canvas.width, canvas.height);

/** The picture as a JPEG that is small enough to send. @param {HTMLCanvasElement} picture */
export async function jpegOf(picture) {
  const scale = Math.min(1, 2000 / Math.max(picture.width, picture.height));
  const { canvas, ctx } = newCanvas(picture.width * scale, picture.height * scale);
  ctx.drawImage(picture, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.88, 0.75, 0.6, 0.45]) {
    /** @type {Blob | null} */
    const blob = await new Promise((done) => { canvas.toBlob(done, 'image/jpeg', quality); });
    if (blob && blob.size < 2_900_000) return { type: 'image/jpeg', data: await blobToBase64(blob) };
  }
  throw new ApiError('too_big');
}

/** Where the sheet of paper is in a photo, or null. @param {HTMLCanvasElement} canvas */
export const cornersOf = (canvas) => findPage(pixelsOf(canvas));

/** The page between four corners of a photo, flat and evenly lit. @param {HTMLCanvasElement} photo @param {import('./page.js').Corners} corners */
export function layFlat(photo, corners) {
  const { width, height } = flatSize(corners, LONG_SIDE);
  const { canvas, ctx } = newCanvas(width, height);
  const page = ctx.createImageData(canvas.width, canvas.height);
  straighten(pixelsOf(photo), corners, page);
  evenLight(page);
  ctx.putImageData(page, 0, 0);
  return canvas;
}

/** @param {HTMLCanvasElement} from @param {'left' | 'right' | 'half'} turn */
export function turned(from, turn) {
  const side = turn !== 'half';
  const { canvas, ctx } = newCanvas(side ? from.height : from.width, side ? from.width : from.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate({ left: -Math.PI / 2, right: Math.PI / 2, half: Math.PI }[turn]);
  ctx.drawImage(from, -from.width / 2, -from.height / 2);
  return canvas;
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

/** Records one answer, and stops by itself when the person stops speaking. */
export class Recorder {
  /** @type {MediaRecorder | null} */
  #recorder = null;
  /** @type {AudioContext | null} */
  #context = null;
  /** @type {Blob[]} */
  #chunks = [];
  #spoke = false;
  #cleanUp = () => {};

  get active() { return this.#recorder?.state === 'recording'; }

  /** @param {(level: number) => void} onLevel @param {() => void} onEnd called once, when the answer is over or nobody spoke */
  async start(onLevel, onEnd) {
    // Made once and kept: a phone lets a page listen on without a new tap only through the context that a tap started.
    this.#context ??= new AudioContext();
    const context = this.#context;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    await context.resume().catch(() => { /* The answer can still be ended with a tap. */ });
    const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((m) => MediaRecorder.isTypeSupported(m));
    const recorder = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 32_000 });
    this.#chunks = [];
    recorder.ondataavailable = (e) => this.#chunks.push(e.data);

    const meter = context.createAnalyser();
    meter.fftSize = 1024;
    const source = context.createMediaStreamSource(stream);
    source.connect(meter);
    const wave = new Float32Array(meter.fftSize);
    const speech = new EndOfSpeech();
    // Without a running meter there is no telling whether anyone spoke, so the recording is taken as it is.
    this.#spoke = context.state !== 'running';
    const listen = setInterval(() => {
      if (context.state !== 'running') return;
      meter.getFloatTimeDomainData(wave);
      const loudness = Math.sqrt(wave.reduce((sum, v) => sum + v * v, 0) / wave.length);
      onLevel(Math.min(1, loudness * 7));
      const state = speech.hear(loudness, performance.now());
      this.#spoke = speech.spoke;
      if (state !== 'listening') { clearInterval(listen); onEnd(); }
    }, 60);
    const tooLong = setTimeout(onEnd, LONGEST);
    this.#cleanUp = () => {
      clearInterval(listen);
      clearTimeout(tooLong);
      source.disconnect();
      for (const track of stream.getTracks()) track.stop();
    };
    this.#recorder = recorder;
    recorder.start();
  }

  /** The recording, or null when nobody spoke. @returns {Promise<{ type: string, data: string } | null>} */
  async stop() {
    const recorder = this.#recorder;
    if (!recorder) return null;
    this.#recorder = null;
    const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
    recorder.stop();
    await stopped;
    this.#cleanUp();
    const type = recorder.mimeType.split(';')[0].replace('audio/mp4', 'audio/m4a');
    return this.#spoke ? { type, data: await blobToBase64(new Blob(this.#chunks)) } : null;
  }

  cancel() {
    if (!this.#recorder) return;
    this.#recorder.stop();
    this.#cleanUp();
    this.#recorder = null;
  }
}

/** @typedef {{ text: string, signature: string, shared?: boolean }} Sentence shared: part of a sample form, the same for everybody */

/** One sentence in Gemini's voice. @param {Sentence} sentence @param {AbortSignal} [signal] */
export async function sound({ text, signature, shared }, signal) {
  const response = shared ? await send(`/api/speak?${new URLSearchParams({ text, signature })}`, undefined, signal) : await send('/api/speak', { text, signature }, signal);
  return response.blob();
}

/** How long a person should wait for Gemini's voice when the phone has one of its own for the language. */
const PATIENCE = 4500;

/** Says sentences aloud: in Gemini's voice, or in the phone's own voice when Gemini's is slow or used up for now. */
export class Speaker {
  on = true;
  #audio = new Audio();
  #turn = 0;
  #geminiRestsUntil = 0;
  /** @type {Map<string, Promise<Blob | null>>} */
  #sounds = new Map();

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
    this.#audio.pause();
    globalThis.speechSynthesis?.cancel();
  }

  /** Fetches a sentence before it is needed. @param {Sentence | false | null | undefined} sentence */
  prepare(sentence) {
    if (this.on && sentence && sentence.text) this.#gemini(sentence);
  }

  /**
   * Says sentences one after the other. True when all of it was said and nothing came in between.
   * @param {(Sentence | false | undefined | null)[]} sentences @param {string} lang
   */
  async say(sentences, lang) {
    this.stop();
    if (!this.on) return false;
    const turn = this.#turn;
    const list = sentences.filter((s) => !!s && !!s.text).map((s) => /** @type {Sentence} */ (s));
    for (const sentence of list) this.#gemini(sentence);
    for (const { text, signature, shared } of list) {
      const waiting = this.#gemini({ text, signature, shared });
      const spoken = await (hasVoice(lang) ? Promise.race([waiting, new Promise((late) => { setTimeout(() => late(null), PATIENCE); })]) : waiting);
      if (turn !== this.#turn) return false;
      await (spoken ? this.#play(/** @type {Blob} */ (spoken)) : this.#phone(text, lang));
      if (turn !== this.#turn) return false;
    }
    return true;
  }

  /** Says the app's own words in the phone's voice. They cost no quota. @param {string} text @param {string} lang */
  async tell(text, lang) {
    this.stop();
    if (this.on) await this.#phone(text, lang);
  }

  /** @param {Sentence} sentence @returns {Promise<Blob | null>} */
  #gemini(sentence) {
    const known = this.#sounds.get(sentence.text);
    if (known) return known;
    if (Date.now() < this.#geminiRestsUntil) return Promise.resolve(null);
    const coming = sound(sentence).catch((error) => {
      this.#sounds.delete(sentence.text);
      if (error instanceof ApiError && error.code !== 'offline') this.#geminiRestsUntil = Date.now() + 120_000;
      return null;
    });
    this.#sounds.set(sentence.text, coming);
    if (this.#sounds.size > 60) this.#sounds.delete(/** @type {string} */ (this.#sounds.keys().next().value));
    return coming;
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
      if (!hasVoice(lang)) return resolve();
      const words = new SpeechSynthesisUtterance(text);
      words.lang = lang === 'en' ? 'en-IN' : lang;
      words.rate = 0.95;
      words.onend = words.onerror = () => resolve();
      speechSynthesis.speak(words);
    });
  }
}

/** Phones name their voices late, so an empty list means "try it". @param {string} lang */
function hasVoice(lang) {
  const voices = globalThis.speechSynthesis?.getVoices?.();
  return !!voices && (voices.length === 0 || voices.some((v) => v.lang.toLowerCase().startsWith(lang)));
}
