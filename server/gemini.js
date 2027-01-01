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

/** @typedef {{ model: string, thinking?: 'minimal' | 'low', seconds: number }} Choice seconds: how long to wait for it at most */
/** @typedef {{ choices: Choice[], patience: number }} Job patience: milliseconds of silence before the next model is asked as well */

// Each job has its own order of models. Quotas are counted per model, so when one is used up the next one answers.
// A form is read once, which is worth strong eyes. Answers come many to a form, so they go first to the Lite models,
// which are quick and have by far the largest free quota.
/** @type {Record<'read' | 'answer' | 'speak', Job>} */
export const JOBS = {
  read: { patience: 11_000, choices: [
    { model: 'gemini-4-hydrogen', thinking: 'low', seconds: 75 }, { model: 'gemini-3.8-flash', thinking: 'low', seconds: 50 },
    { model: 'gemini-3.5-flash-lite', thinking: 'low', seconds: 50 }, { model: 'gemini-3.6-flash', thinking: 'low', seconds: 50 },
    { model: 'gemini-helium', thinking: 'minimal', seconds: 50 },
  ] },
  answer: { patience: 4_000, choices: [
    { model: 'gemini-3.5-flash-lite', thinking: 'low', seconds: 15 }, { model: 'gemini-3.1-flash-lite', thinking: 'low', seconds: 15 },
    { model: 'gemini-4-hydrogen', thinking: 'low', seconds: 20 }, { model: 'gemini-3.8-flash', thinking: 'low', seconds: 20 },
  ] },
  speak: { patience: 7_000, choices: [{ model: 'gemini-3.8-flash-tts', seconds: 15 }, { model: 'gemini-3.8-flash-lite-tts', seconds: 15 }] },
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
/** @param {string} model @param {number} ms */
export const rest = (model, ms) => resting.set(model, Date.now() + ms);

/** @typedef {{ model: string, status: number, ms: number }} Failure */

/**
 * Asks the first model. When it fails, or stays silent for longer than `patience`, the next one is asked as well, and the
 * first to answer wins. The others are stopped. A refused key ends it at once.
 * @template T
 * @param {Job} job
 * @param {(choice: Choice, signal: AbortSignal) => Promise<T>} attempt
 * @param {{ onFailure?: (failure: Failure) => void, signal?: AbortSignal }} [options]
 * @returns {Promise<T>}
 */
export async function firstToAnswer({ choices, patience }, attempt, { onFailure, signal } = {}) {
  const awake = choices.filter(({ model }) => (resting.get(model) ?? 0) < Date.now());
  const queue = [...(awake.length ? awake : choices)];
  /** @type {Map<string, { stop: AbortController, started: number, result: Promise<{ model: string, value?: T, error?: unknown }> }>} */
  const asked = new Map();
  const ask = () => {
    const choice = /** @type {Choice} */ (queue.shift());
    const stop = new AbortController();
    const limits = [stop.signal, AbortSignal.timeout(choice.seconds * 1000), ...(signal ? [signal] : [])];
    const result = Promise.resolve().then(() => attempt(choice, AbortSignal.any(limits)))
      .then((value) => ({ model: choice.model, value }), (error) => ({ model: choice.model, error }));
    asked.set(choice.model, { stop, started: Date.now(), result });
  };
  const stopAll = () => { for (const { stop } of asked.values()) stop.abort(); };

  let busy = false;
  while (asked.size || queue.length) {
    if (queue.length) ask();
    /** @type {NodeJS.Timeout | undefined} */
    let timer;
    /** @type {Promise<null>} */
    const silence = new Promise((next) => { if (queue.length) timer = setTimeout(() => next(null), patience); });
    for (;;) {
      const first = await Promise.race([...[...asked.values()].map((a) => a.result), silence]);
      if (!first) break; // Silence: ask the next model too.
      const { started } = /** @type {{ started: number }} */ (asked.get(first.model));
      asked.delete(first.model);
      if (!('error' in first)) {
        clearTimeout(timer);
        // Whoever was asked earlier and is still silent kept this person waiting. The next person should not wait for it.
        for (const [model, other] of asked) if (other.started < started) rest(model, 300_000);
        stopAll();
        return /** @type {T} */ (first.value);
      }
      const { error } = first;
      if (error instanceof AppError || signal?.aborted) {
        clearTimeout(timer);
        stopAll();
        throw error;
      }
      const status = statusOf(error);
      const failure = { model: first.model, status, ms: Date.now() - started };
      // The request holds the person's form, so only the model and the status are logged.
      console.error(JSON.stringify({ at: 'gemini', ...failure, name: /** @type {any} */ (error)?.name }));
      onFailure?.(failure);
      if (status === 401 || status === 403) {
        clearTimeout(timer);
        stopAll();
        throw new AppError(503, 'not_configured', 'Gemini refused the key');
      }
      rest(first.model, failure.ms > 5000 ? 300_000 : 60_000);
      busy ||= status === 429 || status === 503;
      if (queue.length || !asked.size) break;
    }
    clearTimeout(timer);
  }
  throw busy ? new AppError(429, 'busy') : new AppError(502, 'gemini_failed');
}

/** @param {{ [k: string]: any }} schema */
const jsonFormat = (schema) => ({ type: /** @type {const} */ ('text'), mime_type: 'application/json', schema });

/**
 * The part of a request that is the same for every question with a JSON answer. Nothing is stored at Google's end.
 * @param {Choice} choice @param {string} instructions @param {{ [k: string]: any }} schema
 */
export const request = ({ model, thinking }, instructions, schema) => ({
  model, store: false, system_instruction: instructions, response_format: jsonFormat(schema), generation_config: { thinking_level: thinking },
});

/** One try, without the SDK's own retries: another model is a better second try. @param {AbortSignal} signal */
export const once = (signal) => ({ fetch_options: { signal }, retries: { strategy: /** @type {const} */ ('none') } });

/**
 * A question with a short JSON answer, for the models that are quick.
 * @param {string} instructions @param {{ [k: string]: any }} schema @param {any[]} input
 */
export const askJson = (instructions, schema, input) => firstToAnswer(JOBS.answer, async (choice, signal) => {
  const interaction = await gemini().interactions.create({ ...request(choice, instructions, schema), input }, once(signal));
  return { ...JSON.parse(interaction.output_text ?? ''), model: choice.model };
});
