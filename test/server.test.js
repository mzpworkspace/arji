import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { ask, calls, fails, picture, rawField, rawForm, says, script, speaks, streams } from './fake-gemini.js';
import { answer } from '../server/answer.js';
import { cleanField, fitValue, isPrivateLabel } from '../server/fields.js';
import { limit, sign } from '../server/http.js';
import { partialFields, read } from '../server/read.js';
import { speak } from '../server/speak.js';

beforeEach(() => { calls.length = 0; });
const lines = async (response) => (await response.text()).trim().split('\n').map((l) => JSON.parse(l));
const field = (over = {}) => ({ id: 'p0f0', label: 'Full name', kind: 'text', format: '', help: '', cells: 0, private: false, options: [], value: '', ...over });

test('a page is read: fields stream out cleaned, and the request is what the API expects', async () => {
  script.reply = () => streams(rawForm([rawField(), rawField({ label: 'Aadhaar number', kind: 'number', cells: 12 }), rawField({ label: 'No box', box_2d: [1, 2] })]));
  const events = await lines(await read(ask('/api/read', { lang: 'gu', image: picture })));
  assert.deepEqual(events.map((e) => e.type), ['form', 'field', 'field', 'done']);
  assert.deepEqual(events[0].carry, ['Ration card']);
  assert.equal(events[2].field.private, true, 'an Aadhaar box is locked even when the model did not say so');
  const { url, body } = calls[0];
  assert.match(url, /\/v1(beta)?\/interactions$/);
  assert.equal(body.model, 'gemini-helium');
  assert.equal(body.store, false);
  assert.match(body.system_instruction, /Gujarati/);
  assert.equal(body.input[1].type, 'image');
  assert.equal(body.input[1].mime_type, 'image/jpeg');
  assert.equal(body.response_format.type, 'text');
  assert.ok(body.response_format.schema.properties.fields);
});

test('a busy model is replaced by the next, and when all are busy the page is told so', async () => {
  script.reply = (body) => (body.model === 'gemini-helium' ? fails(429) : streams(rawForm([rawField()])));
  const events = await lines(await read(ask('/api/read', { lang: 'en', image: picture })));
  assert.equal(events.at(-1).model, 'gemini-4-hydrogen');
  script.reply = () => fails(429);
  assert.deepEqual(await lines(await read(ask('/api/read', { lang: 'en', image: picture }))), [{ type: 'error', error: 'busy' }]);
});

test('a model that failed is left alone for a minute', async () => {
  script.reply = (body) => (body.model === 'gemini-3.5-flash-lite' ? fails(429) : says({ heard: '', intent: 'skip', reply: 'ok', writes: [] }));
  const say = () => answer(ask('/api/answer', { lang: 'en', fields: [field()], current: 'p0f0', text: 'hello' }));
  await say();
  await say();
  assert.deepEqual(calls.map((c) => c.body.model), ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.1-flash-lite']);
});

test('a stream that breaks half way is reported, not written twice by a second model', async () => {
  const form = rawForm([rawField(), rawField()]);
  script.reply = () => streams(form, { cutAt: JSON.stringify(form).length - 30 });
  const events = await lines(await read(ask('/api/read', { lang: 'en', image: picture })));
  assert.deepEqual(events.map((e) => e.type), ['form', 'field', 'error']);
  assert.equal(events.at(-1).error, 'cut_off');
  assert.equal(calls.length, 1);
});

test('a picture that is not a form is refused, and so is a file that is not a picture', async () => {
  script.reply = () => streams(rawForm([], { is_form: false }));
  assert.equal((await lines(await read(ask('/api/read', { lang: 'en', image: picture }))))[0].error, 'not_a_form');
  assert.equal((await read(ask('/api/read', { lang: 'en', image: { type: 'image/svg+xml', data: picture.data } }))).status, 415);
  assert.equal((await read(ask('/api/read', { lang: 'xx', image: picture }))).status, 400);
});

test('a refused key stops at once instead of trying every model', async () => {
  script.reply = () => fails(403);
  assert.equal((await lines(await read(ask('/api/read', { lang: 'en', image: picture }))))[0].error, 'not_configured');
  assert.equal(calls.length, 1);
});

test('one sentence fills several fields, and values that do not fit are left out', async () => {
  const fields = [field(), field({ id: 'p0f1', label: 'Date of birth', kind: 'date' }), field({ id: 'p0f2', label: 'Gender', kind: 'choice', options: ['Male', 'Female'] }), field({ id: 'p0f3', label: 'PIN code', kind: 'number', cells: 6 })];
  script.reply = () => says({ heard: 'x', intent: 'answer', reply: 'Written.', writes: [
    { id: 'p0f0', value: 'RAMESH PATEL' }, { id: 'p0f1', value: '5/5/1980' }, { id: 'p0f2', value: 'male' }, { id: 'p0f3', value: '38426512' }, { id: 'nope', value: 'x' }] });
  const result = await (await answer(ask('/api/answer', { lang: 'en', fields, current: 'p0f0', text: 'I am Ramesh' }))).json();
  assert.deepEqual(result.writes, [{ id: 'p0f0', value: 'RAMESH PATEL' }, { id: 'p0f1', value: '05/05/1980' }, { id: 'p0f2', value: 'Male' }]);
  assert.deepEqual(result.rejected, ['p0f3']);
});

test('the server drops a locked field even when a changed page sends one', async () => {
  script.reply = () => says({ heard: '', intent: 'answer', reply: 'ok', writes: [{ id: 'p0f1', value: '999999999999' }] });
  const fields = [field(), field({ id: 'p0f1', label: 'Aadhaar number', value: '123412341234' }), field({ id: 'p0f2', label: 'Code', private: true, value: 'SECRET77' })];
  const result = await (await answer(ask('/api/answer', { lang: 'en', fields, current: 'p0f0', text: 'hello' }))).json();
  assert.doesNotMatch(calls[0].raw, /123412341234|SECRET77|Aadhaar number/);
  assert.deepEqual(result.writes, []);
  assert.equal(result.intent, 'unclear');
});

test('speech is sent as sound', async () => {
  script.reply = () => says({ heard: 'x', intent: 'skip', reply: 'ok', writes: [] });
  await answer(ask('/api/answer', { lang: 'hi', fields: [field()], current: 'p0f0', audio: { type: 'audio/webm', data: picture.data } }));
  assert.deepEqual(calls[0].body.input[1], { type: 'audio', data: picture.data, mime_type: 'audio/webm' });
});

test('only sentences that this server wrote are read aloud', async () => {
  script.reply = () => speaks('RIFFxxxx');
  assert.equal((await speak(ask('/api/speak', { text: 'Anything', signature: 'made-up' }))).status, 403);
  const response = await speak(ask('/api/speak', { text: 'નામ શું છે?', signature: sign('નામ શું છે?') }));
  assert.equal(response.headers.get('content-type'), 'audio/wav');
  assert.equal(await response.text(), 'RIFFxxxx');
  assert.equal(calls[0].body.model, 'gemini-3.8-flash-tts');
});

test('a visitor is slowed down after too many tries', () => {
  const request = ask('/x', {}, { 'x-forwarded-for': '10.9.9.9' });
  for (let i = 0; i < 3; i++) limit(request, 'job', 3);
  assert.throws(() => limit(request, 'job', 3), { code: 'slow_down' });
});

test('labels that lock a field, and labels that do not', () => {
  for (const label of ['Aadhaar No.', 'PAN', 'Account Number', 'A/c No', 'आधार संख्या', 'खाता संख्या', 'આધાર નંબર', 'ખાતા નંબર', 'Passport No', 'SSN', 'Driving licence no']) assert.ok(isPrivateLabel(label), label);
  for (const label of ['Full name', 'PIN code', 'Gram Panchayat', 'Company', 'Mobile number', 'Account holder name', 'गाँव', 'Type of account']) assert.ok(!isPrivateLabel(label), label);
});

test('dates, cells and choices are checked by code', () => {
  const f = (over) => ({ kind: 'text', cells: 0, options: [], ...over });
  assert.equal(fitValue(f({ kind: 'date' }), '29/02/2023'), null);
  assert.equal(fitValue(f({ kind: 'date' }), '29-2-2024'), '29/02/2024');
  assert.equal(fitValue(f({ kind: 'date', cells: 8 }), '15081975'), '15/08/1975');
  assert.equal(fitValue(f({ kind: 'number', cells: 10 }), '98765 43210'), '9876543210');
  assert.equal(fitValue(f({ kind: 'choice', options: ['Yes'] }), 'maybe'), null);
  assert.equal(fitValue(f({ kind: 'signature' }), 'Ramesh'), null, 'a signature is never written');
});

test('odd fields from the model are made safe', () => {
  assert.equal(cleanField(rawField({ box_2d: [5, 5, 5, 5] }), 0), null);
  assert.equal(cleanField(rawField({ kind: 'choice' }), 0).kind, 'text', 'a choice without options is asked as text');
  assert.deepEqual(cleanField(rawField({ box_2d: [-5, 0, 40, 1200] }), 0).box, [0, 0, 40, 1000]);
  assert.equal(partialFields('{"fields":[{"label":"a } \\" {"},{"label').items.length, 1);
});
