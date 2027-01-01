import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError } from './gemini.js';

/** Languages a person can speak to Arji in. @type {Record<string, string>} */
export const LANGUAGES = {
  gu: 'Gujarati', hi: 'Hindi', en: 'English', mr: 'Marathi', bn: 'Bengali', ta: 'Tamil', te: 'Telugu', ur: 'Urdu',
  es: 'Spanish', pt: 'Portuguese', ar: 'Arabic', sw: 'Swahili', vi: 'Vietnamese',
};

/** Vercel refuses a body above 4.5 MB. The page shrinks pictures first, and the same limit holds everywhere. */
const MAX_BODY = 4_200_000;

/** @param {unknown} data @param {number} [status] */
export const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

/** @param {unknown} error */
export function errorResponse(error) {
  if (error instanceof AppError) return json({ error: error.code, ...(error.tried.length ? { tried: error.tried } : {}) }, error.status);
  console.error(JSON.stringify({ at: 'server', name: /** @type {any} */ (error)?.name }));
  return json({ error: 'server_error' }, 500);
}

/** @param {Request} request @returns {Promise<any>} */
export async function readJson(request) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw new AppError(415, 'bad_request');
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY) throw new AppError(413, 'too_big');
  const text = await request.text();
  if (text.length > MAX_BODY) throw new AppError(413, 'too_big');
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new AppError(400, 'bad_request', 'The body is not JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new AppError(400, 'bad_request', 'The body is not an object');
  return body;
}

/** @param {unknown} value */
export function language(value) {
  if (typeof value === 'string' && Object.hasOwn(LANGUAGES, value)) return value;
  throw new AppError(400, 'bad_request', 'Unknown language');
}

/** @param {any} value @param {RegExp} mime @returns {{ data: string, mime_type: string }} */
export function media(value, mime) {
  const { data, type } = value ?? {};
  if (typeof type !== 'string' || !mime.test(type)) throw new AppError(415, 'bad_file');
  if (typeof data !== 'string' || data.length < 100 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new AppError(400, 'bad_file');
  return { data, mime_type: type };
}

/** @type {Map<string, number[]>} */
const hits = new Map();

/**
 * Keeps one visitor from using up everyone's quota. Counted in memory, so per server instance.
 * @param {Request} request @param {string} job @param {number} max calls in ten minutes
 */
export function limit(request, job, max) {
  const visitor = `${job}:${request.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'local'}`;
  const now = Date.now();
  const recent = (hits.get(visitor) ?? []).filter((t) => now - t < 600_000);
  if (recent.length >= max) throw new AppError(429, 'slow_down');
  recent.push(now);
  hits.set(visitor, recent);
  if (hits.size > 5000) for (const old of [...hits.keys()].slice(0, 2500)) hits.delete(old);
}

/** @param {string} text */
const mac = (text) => createHmac('sha256', `arji-speech:${process.env.GEMINI_API_KEY ?? ''}`).update(text).digest();

/** Marks a sentence as written by this server, so that /api/speak reads out nothing else. @param {string} text */
export const sign = (text) => mac(text).toString('base64url');

/** @param {string} text @param {unknown} signature */
export function signed(text, signature) {
  const given = Buffer.from(typeof signature === 'string' ? signature : '', 'base64url');
  const real = mac(text);
  return given.length === real.length && timingSafeEqual(given, real);
}
