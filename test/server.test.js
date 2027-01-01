import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { ask, calls, fails, picture, rawField, rawForm, says, script, speaks, streams } from './fake-gemini.js';
import { answer } from '../server/answer.js';
import { cleanField, fitValue, isPrivateLabel } from '../server/fields.js';
import { limit, sign } from '../server/http.js';
import { hello } from '../server/hello.js';
import { partialFields, read, readSample } from '../server/read.js';
import { review } from '../server/review.js';
import { speak, speakSample } from '../server/speak.js';

beforeEach(() => { calls.length = 0; });
const lines = async (response) => (await response.text()).trim().split('\n').map((l) => JSON.parse(l));
const field = (over = {}) => ({ id: 'p0f0', label: 'Full name', kind: 'text', format: '', help: '', cells: 0, private: false, options: [], value: '', ...over });

test('a page is read: fields stream out cleaned, and the request is what the API expects', async () => {
  script.reply = () => streams(rawForm([rawField(), rawField({ label: 'Aadhaar number', kind: 'number', cells: 12 }), rawField({ label: 'No box', box_2d: [1, 2] })]));
  const events = await lines(await read(ask('/api/read', { lang: 'gu', glance: false, image: picture })));
  assert.deepEqual(events.map((e) => e.type), ['form', 'field', 'field', 'done']);
  assert.deepEqual(events.at(-1).carry, ['Ration card']);
  assert.equal(events[2].field.private, true, 'an Aadhaar box is locked even when the model did not say so');
  const { url, body } = calls[0];
  assert.match(url, /\/v1beta\/interactions$/);
  assert.equal(body.model, 'gemini-4-hydrogen');
  assert.equal(body.store, false);
  assert.match(body.system_instruction, /Gujarati/);
  assert.equal(body.input[1].type, 'image');
  assert.equal(body.input[1].mime_type, 'image/jpeg');
  assert.equal(body.response_format.type, 'text');
  assert.ok(body.response_format.schema.properties.fields);
});

test('a busy model is replaced by the next, and when all are busy the page is told so', async () => {
  script.reply = (body) => (body.model === 'gemini-4-hydrogen' ? fails(429) : streams(rawForm([rawField()])));
  const events = await lines(await read(ask('/api/read', { lang: 'en', glance: false, image: picture })));
  assert.equal(events.at(-1).model, 'gemini-3.8-flash');
  script.reply = () => fails(429);
  assert.deepEqual((await lines(await read(ask('/api/read', { lang: 'en', glance: false, image: picture })))).at(-1), { type: 'error', error: 'busy' });
});

test('the heading above a blank travels with it, so that the age of a nominee is not taken for the age of the applicant', async () => {
  assert.equal(cleanField(rawField({ label: 'Age', section: 'Nominee' }), 0)?.section, 'Nominee');
  script.reply = () => says({ doubts: [], read_back: 'ok' });
  await review(ask('/api/review', { lang: 'en', fields: [field({ label: 'Age', section: 'Nominee', value: '34' })] }));
  assert.match(JSON.stringify(calls[0].body.input), /Nominee/);
});

test('a model that failed is left alone for a minute', async () => {
  script.reply = (body) => (body.model === 'gemini-3.5-flash-lite' ? fails(429) : says({ heard: '', intent: 'skip', reply: 'ok', writes: [] }));
  const say = () => answer(ask('/api/answer', { lang: 'en', fields: [field()], current: 'p0f0', text: 'hello' }));
  await say();
  await say();
  assert.deepEqual(calls.map((c) => c.body.model), ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.1-flash-lite']);
});

const until = async (check) => { while (!check()) await new Promise((go) => { setImmediate(go); }); };

test('while a model says nothing, the next one is asked as well, and the silent one is then left alone', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  script.reply = (body) => (body.model === 'gemini-4-hydrogen' ? new Promise(() => {}) : streams(rawForm([rawField()])));
  const reading = read(ask('/api/read', { lang: 'en', glance: false, image: picture })).then(lines);
  await until(() => calls.length === 1);
  t.mock.timers.tick(32_000);
  const events = await reading;
  assert.deepEqual(events.map((e) => e.type), ['form', 'field', 'done']);
  assert.equal(events.at(-1).model, 'gemini-3.8-flash');
  assert.ok(calls[0].signal.aborted, 'the silent request is stopped');
  assert.equal((await lines(await read(ask('/api/read', { lang: 'en', glance: false, image: picture })))).at(-1).model, 'gemini-3.8-flash');
  assert.equal(calls.length, 3, 'the silent model was not asked again');
});

test('a slow model still wins when it answers before the one that was asked after it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let speakUp;
  const ok = { heard: '', intent: 'skip', reply: 'ok', writes: [] };
  script.reply = (body) => (body.model === 'gemini-3.5-flash-lite' ? new Promise((go) => { speakUp = () => go(says(ok)); }) : new Promise(() => {}));
  const answering = answer(ask('/api/answer', { lang: 'en', fields: [field()], current: 'p0f0', text: 'hello' }));
  await until(() => calls.length === 1);
  t.mock.timers.tick(4000);
  await until(() => calls.length === 2);
  speakUp();
  assert.equal((await (await answering).json()).model, 'gemini-3.5-flash-lite');
});

test('the test page can compare models, but only ones the app uses', async () => {
  script.reply = () => streams(rawForm([rawField()]));
  await lines(await read(ask('/api/read', { lang: 'en', glance: false, image: picture, model: 'gemini-4-hydrogen' })));
  assert.equal(calls[0].body.model, 'gemini-4-hydrogen');
  assert.equal((await read(ask('/api/read', { lang: 'en', glance: false, image: picture, model: 'something-else' }))).status, 400);
});

test('when a stream breaks half way, the next model reads the rest and nothing is written twice', async () => {
  const row = (n) => [n * 100, 200, n * 100 + 30, 800];
  const form = rawForm([1, 2, 3].map((n) => rawField({ label: `Line ${n}`, box_2d: row(n) })));
  const other = rawForm([1, 2, 3].map((n) => rawField({ label: `Line ${n}`, box_2d: row(n).map((v) => v + 4) })));
  script.reply = (body) => (body.model === 'gemini-4-hydrogen' ? streams(form, { cutAt: JSON.stringify(form).length - 250 }) : streams(other));
  const events = await lines(await read(ask('/api/read', { lang: 'en', glance: false, image: picture })));
  assert.deepEqual(events.filter((e) => e.type === 'field').map((e) => [e.field.id, e.field.label]), [['f0', 'Line 1'], ['f1', 'Line 2'], ['f2', 'Line 3']]);
  assert.equal(events.filter((e) => e.type === 'form').length, 1);
  assert.equal(events.at(-1).type, 'done');
  script.reply = () => streams(form, { cutAt: JSON.stringify(form).length - 250 });
  assert.equal((await lines(await read(ask('/api/read', { lang: 'en', glance: false, image: picture })))).at(-1).error, 'cut_off', 'when nobody can finish it, the page is told');
});

test('a page lying on its side is sent back to be turned, unless it was turned already', async () => {
  script.reply = () => streams(rawForm([rawField()], { turn: 'left' }));
  const first = await lines(await read(ask('/api/read', { lang: 'en', glance: false, image: picture, may_turn: true })));
  assert.deepEqual(first.map((e) => e.type), ['turn']);
  assert.equal(first[0].turn, 'left');
  assert.equal((await lines(await read(ask('/api/read', { lang: 'en', glance: false, image: picture })))).at(-1).type, 'done');
});

test('a sample form can be kept by the network in front, a form of your own cannot', async () => {
  script.reply = () => streams(rawForm([rawField()]));
  const get = (path) => new Request(`http://arji.test${path}`, { headers: { 'x-forwarded-for': '10.1.1.1' } });
  script.reply = (body) => (body.model.includes('lite') ? fails(500) : streams(rawForm([rawField()])));
  const sample = await readSample(get('/api/read?sample=clinic&lang=hi'));
  assert.match(sample.headers.get('cache-control'), /s-maxage/);
  assert.equal((await lines(sample)).at(-1).type, 'done');
  assert.match(calls.at(-1).body.input[1].data, /^\/9j\//, 'the picture of the sample was sent');
  assert.equal((await readSample(get('/api/read?sample=../secret&lang=hi'))).status, 404);
  assert.equal((await read(ask('/api/read', { lang: 'en', glance: false, image: picture }))).headers.get('cache-control'), 'no-store');
  script.reply = () => fails(500);
  await assert.rejects(async () => (await readSample(get('/api/read?sample=clinic&lang=hi'))).text(), 'a failed reading ends broken, so that nobody keeps it');
  script.reply = () => speaks('RIFF');
  const q = new URLSearchParams({ text: 'Name?', signature: sign('Name?') });
  assert.match((await speakSample(get(`/api/speak?${q}`))).headers.get('cache-control'), /s-maxage/);
  assert.equal((await speakSample(get('/api/speak?text=Name%3F&signature=x'))).status, 403);
});

test('the finished form is checked without the locked boxes, and doubts about unknown fields are dropped', async () => {
  const fields = [field({ value: 'RAMESH' }), field({ id: 'p0f1', label: 'Aadhaar number', value: '482177339056' }), field({ id: 'p0f2', label: 'Age', value: '5' })];
  script.reply = () => says({ read_back: 'Your name is Ramesh.', doubts: [{ id: 'p0f2', say: 'Is the age right?' }, { id: 'p0f2', say: 'Again' }, { id: 'p0f1', say: 'Give the number' }] });
  const result = await (await review(ask('/api/review', { lang: 'en', fields }))).json();
  assert.deepEqual(result.doubts.map((d) => d.id), ['p0f2']);
  assert.equal(result.signature, sign('Your name is Ramesh.'));
  assert.doesNotMatch(calls[0].raw, /482177339056|Aadhaar/);
  assert.equal((await review(ask('/api/review', { lang: 'en', fields: [field()] }))).status, 400, 'an empty form is not sent');
});

test('the language is heard, and an unknown one is not guessed', async () => {
  const say = () => hello(ask('/api/hello', { audio: { type: 'audio/webm', data: picture.data } })).then((r) => r.json());
  script.reply = () => says({ language: 'ta', reply: 'வணக்கம்' });
  assert.equal((await say()).lang, 'ta');
  script.reply = () => says({ language: 'constructor', reply: 'x' });
  assert.deepEqual(await say().then(({ lang, reply }) => [lang, reply]), [null, '']);
});

test('a picture that is not a form is refused, and so is a file that is not a picture', async () => {
  script.reply = () => streams(rawForm([], { is_form: false }));
  assert.equal((await lines(await read(ask('/api/read', { lang: 'en', glance: false, image: picture }))))[0].error, 'not_a_form');
  assert.equal((await read(ask('/api/read', { lang: 'en', image: { type: 'image/svg+xml', data: picture.data } }))).status, 415);
  assert.equal((await read(ask('/api/read', { lang: 'xx', image: picture }))).status, 400);
});

test('a refused key stops at once instead of trying every model', async () => {
  script.reply = () => fails(401);
  assert.equal((await lines(await read(ask('/api/read', { lang: 'en', glance: false, image: picture })))).at(-1).error, 'not_configured');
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
  assert.equal(calls[0].body.model, 'gemini-3.8-flash-lite-tts');
});

test('the live model speaks first, and is not believed when it says something else', async () => {
  const request = () => ask('/api/speak', { text: 'તમારું નામ શું છે?', signature: sign('તમારું નામ શું છે?') });
  script.reply = () => speaks('RIFFtts');
  script.live = ({ callbacks }) => {
    callbacks.onmessage({ serverContent: { modelTurn: { parts: [{ inlineData: { data: Buffer.alloc(6000, 1).toString('base64') } }] }, outputTranscription: { text: 'તમારું નામ શું છે' } } });
    callbacks.onmessage({ serverContent: { turnComplete: true } });
  };
  const sound = Buffer.from(await (await speak(request())).arrayBuffer());
  assert.equal(sound.toString('latin1', 0, 4), 'RIFF');
  assert.equal(sound.length, 6044);
  assert.equal(sound.readUInt32LE(24), 24_000);
  assert.equal(calls.length, 0, 'the scarce speech models were not used');
  script.live = ({ callbacks }) => {
    callbacks.onmessage({ serverContent: { modelTurn: { parts: [{ inlineData: { data: Buffer.alloc(6000, 1).toString('base64') } }] }, outputTranscription: { text: 'I am an assistant' } } });
    callbacks.onmessage({ serverContent: { turnComplete: true } });
  };
  assert.equal(await (await speak(request())).text(), 'RIFFtts');
});

test('a page is read twice at once: quick questions first, exact places after', async () => {
  script.reply = (body) => streams(rawForm([rawField({ question: body.model.includes('lite') ? 'Quick?' : 'Careful?' })], { carry: ['Photo'] }));
  const events = await lines(await read(ask('/api/read', { lang: 'en', image: picture })));
  const types = events.map((e) => e.type);
  assert.equal(types.filter((x) => x === 'form').length, 1);
  assert.ok(types.includes('draft') && types.includes('field'));
  assert.equal(events.find((e) => e.type === 'draft').field.id, 'd0');
  assert.equal(events.at(-1).type, 'done');
  assert.ok(!events.at(-1).rough);
});

test('when nobody can point exactly, the quick look is enough to go on with, and a page that is no form stays refused', async () => {
  script.reply = (body) => (body.model.includes('lite') ? streams(rawForm([rawField()])) : fails(503));
  const events = await lines(await read(ask('/api/read', { lang: 'en', image: picture })));
  assert.equal(events.at(-1).rough, true);
  assert.equal(events.filter((e) => e.type === 'draft').length, 1);
  script.reply = (body) => streams(rawForm(body.model.includes('lite') ? [rawField()] : [], { is_form: body.model.includes('lite') }));
  assert.equal((await lines(await read(ask('/api/read', { lang: 'en', image: picture })))).at(-1).error, 'not_a_form');
});

test('the page is told which models were asked in vain, but not what they answered', async () => {
  script.reply = () => new Response(JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'project 123 is out' } }), { status: 429, headers: { 'content-type': 'application/json' } });
  const body = await (await answer(ask('/api/answer', { lang: 'en', fields: [field()], current: 'p0f0', text: 'hi' }))).json();
  assert.equal(body.error, 'busy');
  assert.equal(body.tried.length, 4);
  assert.doesNotMatch(JSON.stringify(body), /project 123/);
});

test('a phone number is not a secret, an identity number is, whatever the model thinks', () => {
  assert.equal(cleanField(rawField({ label: 'Mobile number', kind: 'number', private: true }), 0).private, false);
  assert.equal(cleanField(rawField({ label: 'PIN code', kind: 'number', private: true }), 0).private, false);
  assert.equal(cleanField(rawField({ label: 'Aadhaar linked mobile', kind: 'number' }), 0).private, true);
  assert.equal(cleanField(rawField({ label: 'Secret word', private: true }), 0).private, true);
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
  assert.equal(fitValue(f({ kind: 'number', cells: 10, label: 'Mobile number' }), '98765'), null, 'half a phone number is not written');
  assert.equal(fitValue(f({ kind: 'number', cells: 10, label: 'Amount' }), '500'), '500');
  assert.equal(fitValue(f({ kind: 'choice', options: ['Yes'] }), 'maybe'), null);
  assert.equal(fitValue(f({ kind: 'choice', options: ['Passbook', 'ATM card', 'SMS'] }), 'passbook; ATM card'), 'Passbook; ATM card', 'several boxes can be ticked');
  assert.equal(fitValue(f({ kind: 'choice', options: ['Passbook', 'ATM card'] }), 'Passbook; loan'), null);
  assert.equal(fitValue(f({ kind: 'signature' }), 'Ramesh'), null, 'a signature is never written');
});

test('odd fields from the model are made safe', () => {
  assert.equal(cleanField(rawField({ box_2d: [5, 5, 5, 5] }), 0), null);
  assert.equal(cleanField(rawField({ kind: 'choice' }), 0).kind, 'text', 'a choice without options is asked as text');
  assert.deepEqual(cleanField(rawField({ box_2d: [-5, 0, 40, 1200] }), 0).box, [0, 0, 40, 1000]);
  assert.equal(partialFields('{"fields":[{"label":"a } \\" {"},{"label').items.length, 1);
});
