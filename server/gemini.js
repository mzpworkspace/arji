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

/** @typedef {{ model: string, thinking?: 'minimal' | 'low', seconds: number }} Choice seconds: how long to wait for it */

// Each job has its own order of models. Quotas are counted per model, so when one is used up the next one answers.
// A form is read once, which is worth the strongest eyes. Answers come many to a form, so they go first to the Lite models,
// which are quick and have by far the largest free quota.
/** @type {Record<'read' | 'answer' | 'speak', Choice[]>} */
export const MODELS = {
  read: [
    { model: 'gemini-helium', thinking: 'minimal', seconds: 70 }, { model: 'gemini-4-hydrogen', thinking: 'low', seconds: 70 },
    { model: 'gemini-3.8-flash', thinking: 'low', seconds: 50 }, { model: 'gemini-3.6-flash', thinking: 'low', seconds: 50 },
    { model: 'gemini-3.5-flash-lite', thinking: 'low', seconds: 50 },
  ],
  answer: [
    { model: 'gemini-3.5-flash-lite', thinking: 'low', seconds: 9 }, { model: 'gemini-3.1-flash-lite', thinking: 'low', seconds: 9 },
    { model: 'gemini-helium', thinking: 'minimal', seconds: 15 }, { model: 'gemini-3.8-flash', thinking: 'low', seconds: 15 },
  ],
  speak: [{ model: 'gemini-3.8-flash-tts', seconds: 12 }, { model: 'gemini-3.8-flash-lite-tts', seconds: 12 }],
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

/** Models that failed a moment ago, and when to try them again. @type {Map<string, number>} */
const resting = new Map();
export const wakeAll = () => resting.clear();

/**
 * Runs `attempt` with each model in turn. A refused key stops at once; every other failure moves on to the next model.
 * A model that failed rests for a minute, so that the next person does not wait for it as well.
 * @template T
 * @param {Choice[]} choices
 * @param {(choice: Choice) => Promise<T>} attempt
 * @returns {Promise<T>}
 */
export async function withFallback(choices, attempt) {
  const awake = choices.filter(({ model }) => (resting.get(model) ?? 0) < Date.now());
  let busy = false;
  for (const choice of awake.length ? awake : choices) {
    const { model } = choice;
    const started = Date.now();
    try {
      return await attempt(choice);
    } catch (error) {
      if (error instanceof AppError) throw error;
      const status = statusOf(error);
      // The request holds the person's form, so only the model and the status are logged.
      console.error(JSON.stringify({ at: 'gemini', model, status, ms: Date.now() - started, name: /** @type {any} */ (error)?.name }));
      if (status === 401 || status === 403) throw new AppError(503, 'not_configured', 'Gemini refused the key');
      resting.set(model, Date.now() + 60_000);
      busy ||= status === 429 || status === 503;
    }
  }
  throw busy ? new AppError(429, 'busy') : new AppError(502, 'gemini_failed');
}

/** @param {{ [k: string]: any }} schema */
export const jsonFormat = (schema) => ({ type: /** @type {const} */ ('text'), mime_type: 'application/json', schema });
