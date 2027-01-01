import { AppError, gemini, MODELS, withFallback } from './gemini.js';
import { errorResponse, limit, readJson, signed } from './http.js';

/** Reads out a sentence that this server wrote, as WAV. @param {Request} request */
export async function speak(request) {
  try {
    limit(request, 'speak', 120);
    const { text, signature } = await readJson(request);
    if (typeof text !== 'string' || !text || text.length > 600 || !signed(text, signature)) throw new AppError(403, 'bad_request');
    const audio = await withFallback(MODELS.speak, async ({ model, seconds }) => {
      const interaction = await gemini().interactions.create({
        model,
        store: false,
        input: [{
          type: 'user_input',
          content: [{ type: 'text', text, annotations: [{ type: 'speech_metadata', style: 'warm, clear and unhurried, like a helpful neighbour' }] }],
        }],
        response_format: { type: 'audio' },
        generation_config: { speech_config: [{ voice: 'Kore' }] },
      }, { timeout_ms: seconds * 1000, retries: { strategy: 'none' } });
      const data = interaction.output_audio?.data;
      if (!data) throw Object.assign(new Error('no audio'), { status: 502 });
      return new Uint8Array(Buffer.from(data, 'base64'));
    });
    return new Response(audio, { headers: { 'content-type': 'audio/wav', 'cache-control': 'no-store' } });
  } catch (error) {
    return errorResponse(error);
  }
}
