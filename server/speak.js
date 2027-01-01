import { AppError, firstToAnswer, gemini, JOBS, once } from './gemini.js';
import { errorResponse, limit, readJson, signed } from './http.js';

/** @param {unknown} text @param {unknown} signature */
async function voice(text, signature) {
  if (typeof text !== 'string' || !text || text.length > 900 || !signed(text, signature)) throw new AppError(403, 'bad_request');
  return firstToAnswer(JOBS.speak, async ({ model }, signal) => {
    const interaction = await gemini().interactions.create({
      model,
      store: false,
      input: [{
        type: 'user_input',
        content: [{ type: 'text', text, annotations: [{ type: 'speech_metadata', style: 'warm, clear and unhurried, like a helpful neighbour' }] }],
      }],
      response_format: { type: 'audio' },
      generation_config: { speech_config: [{ voice: 'Kore' }] },
    }, once(signal));
    const data = interaction.output_audio?.data;
    if (!data) throw Object.assign(new Error('no audio'), { status: 502 });
    return new Uint8Array(Buffer.from(data, 'base64'));
  });
}

/** Reads out a sentence that this server wrote, as WAV. @param {Request} request */
export async function speak(request) {
  try {
    limit(request, 'speak', 120);
    const { text, signature } = await readJson(request);
    return new Response(await voice(text, signature), { headers: { 'content-type': 'audio/wav', 'cache-control': 'no-store' } });
  } catch (error) {
    return errorResponse(error);
  }
}

/** The same for the questions of a sample form, which are the same for everybody and may be kept for a day. @param {Request} request */
export async function speakSample(request) {
  try {
    limit(request, 'speak', 120);
    const query = new URL(request.url).searchParams;
    const sound = await voice(query.get('text'), query.get('signature'));
    return new Response(sound, { headers: { 'content-type': 'audio/wav', 'cache-control': 'public, max-age=3600, s-maxage=86400' } });
  } catch (error) {
    return errorResponse(error);
  }
}
