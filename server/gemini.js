import { GoogleGenAI } from '@google/genai';

/** An error whose `code` the page knows how to explain in the person's language. */
export class AppError extends Error {
  /** @param {number} status @param {string} code @param {string} [detail] */
  constructor(status, code, detail) {
    super(detail ?? code);
    this.status = status;
    this.code = code;
  }
}

// Each job has its own order of models. All of them are on the free tier, and quotas are counted per model,
// so when one is busy the next one answers.
export const MODELS = {
  read: ['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.8-flash'],
  answer: ['gemini-3.8-flash', 'gemini-helium', 'gemini-3.5-flash-lite'],
  speak: ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts'],
};

/** @type {GoogleGenAI | undefined} */
let client;

export function gemini() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new AppError(503, 'not_configured', 'GEMINI_API_KEY is not set');
  client ??= new GoogleGenAI({ apiKey });
  return client;
}

/** @param {unknown} error */
const statusOf = (error) => Number(/** @type {any} */ (error)?.status ?? /** @type {any} */ (error)?.statusCode ?? 0);

/**
 * Runs `attempt` with each model in turn. A refused key stops at once; every other failure moves on to the next model.
 * @template T
 * @param {string[]} models
 * @param {(model: string) => Promise<T>} attempt
 * @returns {Promise<T>}
 */
export async function withFallback(models, attempt) {
  let busy = false;
  for (const model of models) {
    try {
      return await attempt(model);
    } catch (error) {
      if (error instanceof AppError) throw error;
      const status = statusOf(error);
      // The request holds the person's form, so only the model and the status are logged.
      console.error(JSON.stringify({ at: 'gemini', model, status, name: /** @type {any} */ (error)?.name }));
      if (status === 401 || status === 403) throw new AppError(503, 'not_configured', 'Gemini refused the key');
      busy ||= status === 429 || status === 503;
    }
  }
  throw busy ? new AppError(429, 'busy') : new AppError(502, 'gemini_failed');
}

/** @param {{ [k: string]: any }} schema */
export const jsonFormat = (schema) => ({ type: /** @type {const} */ ('text'), mime_type: 'application/json', schema });
