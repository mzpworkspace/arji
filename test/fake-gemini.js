// Stands in for the Gemini API at the network, so that the real SDK builds the real requests.
import { beforeEach, mock } from 'node:test';
import { gemini, wakeAll } from '../server/gemini.js';

process.env.GEMINI_API_KEY = 'test-key';

/** @type {{ url: string, body: any, raw: string, signal: AbortSignal }[]} */
export const calls = [];
/** What to answer next: a function from the request body to a Response. */
export const script = {
  reply: (_body) => new Response('{}', { status: 500 }),
  /** What the live model does once it is connected. Without this it cannot be reached. */
  live: null,
};

const realFetch = globalThis.fetch;
mock.method(globalThis, 'fetch', async (input, init) => {
  const request = new Request(input, init);
  if (!request.url.startsWith('https://generativelanguage.googleapis.com/')) return realFetch(input, init);
  const raw = await request.text();
  calls.push({ url: request.url, raw, body: JSON.parse(raw), signal: request.signal });
  const gaveUp = new Promise((_, no) => { request.signal.addEventListener('abort', () => no(request.signal.reason)); });
  return Promise.race([script.reply(JSON.parse(raw)), gaveUp]);
});
mock.method(console, 'error', () => {});
mock.method(gemini().live, 'connect', async (options) => {
  if (!script.live) throw Object.assign(new Error('no live model'), { status: 500 });
  setImmediate(script.live, options);
  return { sendRealtimeInput() {}, close() {} };
});
beforeEach(() => { wakeAll(); script.live = null; });

const jsonHeaders = { headers: { 'content-type': 'application/json' } };
const done = (content) => new Response(JSON.stringify({ id: 'i1', status: 'completed', steps: [{ type: 'model_output', content }] }), jsonHeaders);
export const says = (value) => done([{ type: 'text', text: JSON.stringify(value) }]);
export const speaks = (bytes) => done([{ type: 'audio', data: Buffer.from(bytes).toString('base64'), mime_type: 'audio/wav' }]);
export const fails = (status) => new Response(JSON.stringify({ error: { code: status, message: 'no' } }), { status, ...jsonHeaders });

/** Streams JSON in small pieces, as Gemini does. With `gate`, it stops in the middle until that promise is kept. */
export function streams(value, { piece = 37, cutAt = Infinity, gate } = {}) {
  const text = JSON.stringify(value).slice(0, cutAt);
  const events = [{ event_type: 'interaction.created', interaction: { id: 'i1', status: 'in_progress' } }, { event_type: 'step.start', index: 0, step: { type: 'model_output' } }];
  for (let i = 0; i < text.length; i += piece) events.push({ event_type: 'step.delta', index: 0, delta: { type: 'text', text: text.slice(i, i + piece) } });
  if (cutAt === Infinity) events.push({ event_type: 'step.stop', index: 0 }, { event_type: 'interaction.completed', interaction: { id: 'i1', status: 'completed' } });
  else events.push({ event_type: 'error', error: { code: 'internal', message: 'cut' } });
  const text8 = (/** @type {any[]} */ some) => new TextEncoder().encode(some.map((e) => `event: ${e.event_type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
  const half = Math.floor(events.length / 2);
  const body = new ReadableStream({ async start(c) { c.enqueue(text8(events.slice(0, half))); await gate; c.enqueue(text8(events.slice(half))); c.close(); } });
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

let visitor = 0;
export const ask = (path, body, headers = {}) => new Request(`http://arji.test${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.0.0.${visitor++}`, ...headers }, body: JSON.stringify(body),
});
export const picture = { type: 'image/jpeg', data: 'A'.repeat(400) };
export const rawField = (over = {}) => ({
  label: 'Full name', kind: 'text', box_2d: [100, 200, 130, 800], cells: 0, private: false, format: 'BLOCK LETTERS', options: [], question: 'What is your name?', help: 'Your name.', ...over,
});
export const rawForm = (fields, over = {}) => ({ is_form: true, turn: 'none', title: 'Form', purpose: 'To apply.', fields, carry: ['Ration card'], ...over });
