// Drives the real page against the real server, with only Gemini replaced. Pictures are blank here: jsdom has no canvas.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { calls, rawField, rawForm, says, script, speaks, streams } from './fake-gemini.js';
import { server } from '../server.js';
import { makePdf } from '../public/lib/pdf.js';

await new Promise((ready) => server.listen(0, ready));
const base = `http://localhost:${server.address().port}`;
after(() => server.close());

const dom = new JSDOM(readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), { url: base, pretendToBeVisual: true });
const { window } = dom;
const drawn = [];
const context = new Proxy({}, { get: (_, name) => {
  if (name === 'measureText') return (s) => ({ width: s.length * 6 });
  if (name === 'getImageData') return (_x, _y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(255) });
  return (...args) => { if (name === 'fillText') drawn.push(args[0]); };
}, set: () => true });
Object.assign(window.HTMLCanvasElement.prototype, {
  getContext: () => context,
  toBlob(done) { done(new window.Blob([new Uint8Array(600).fill(7)], { type: 'image/jpeg' })); },
});
window.Element.prototype.scrollBy = window.Element.prototype.scrollTo = window.scrollTo = () => {};
Object.defineProperty(window.document, 'fonts', { value: { load: async () => [] } });
const sent = [];
const serverFetch = globalThis.fetch;
for (const name of ['window', 'document', 'FileReader', 'addEventListener', 'scrollTo', 'innerWidth']) globalThis[name] = name === 'window' ? window : window[name];
Object.defineProperty(globalThis, 'navigator', { value: { languages: ['gu-IN'] }, configurable: true });
globalThis.createImageBitmap = async () => ({ width: 1000, height: 1400, close() {} });
globalThis.Audio = class { src = ''; async play() { queueMicrotask(() => this.onended?.()); } pause() { this.onpause?.(); } };
globalThis.fetch = (url, init) => {
  if (typeof url !== 'string' || !url.startsWith('/')) return serverFetch(url, init);
  sent.push({ url, body: String(init?.body ?? '') });
  return serverFetch(base + url, init);
};

const $ = (selector) => window.document.querySelector(selector);
const until = async (check, what) => { for (let i = 0; i < 200; i++) { if (check()) return; await wait(10); } assert.fail(`waited for ${what}; the desk says: ${$('#desk').textContent}`); };
const button = (text) => [...window.document.querySelectorAll('button')].find((b) => b.textContent === text);
const typeAnswer = async (text) => {
  if (!$('#desk .entry')) $('#desk .secondary').click();
  $('#desk .entry input').value = text;
  $('#desk .entry').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
};

const AADHAAR = '4821 7733 9056';

test('a form is filled from start to finish, and a locked number never leaves the page', async () => {
  const row = (n) => [100 + n * 60, 200, 130 + n * 60, 800];
  script.reply = (body) => {
    if (body.model.includes('tts')) return speaks('RIFF');
    if (body.stream) {
      return streams(rawForm([
        rawField({ box_2d: row(0), question: 'તમારું નામ શું છે?' }),
        rawField({ label: 'Date of birth', kind: 'date', cells: 8, box_2d: row(1), question: 'જન્મ તારીખ?' }),
        rawField({ label: 'Aadhaar number', kind: 'number', cells: 14, box_2d: row(2), question: 'આધાર નંબર જાતે લખો.' }),
        rawField({ label: 'Gender', kind: 'choice', box_2d: row(3), options: [{ label: 'Male', box_2d: [280, 200, 300, 220] }, { label: 'Female', box_2d: [280, 400, 300, 420] }], question: 'પુરુષ કે સ્ત્રી?' }),
        rawField({ label: 'Village', box_2d: row(4), question: 'કયું ગામ?' }),
        rawField({ label: 'I declare this is true', kind: 'declaration', box_2d: row(5) }),
        rawField({ label: 'Signature', kind: 'signature', box_2d: row(6) }),
      ]));
    }
    const said = body.input[1].text;
    if (said.includes('Ramesh')) return says({ heard: said, intent: 'answer', reply: 'લખી દીધું.', writes: [{ id: 'p0f0', value: 'RAMESH PATEL' }, { id: 'p0f1', value: '05/05/1980' }] });
    return says({ heard: said, intent: 'answer', reply: 'લખી દીધું.', writes: [{ id: 'p0f4', value: 'VAGHROL' }] });
  };

  await import('../public/app.js');
  assert.equal($('#languages [aria-checked=true]').value, 'gu', 'starts in the phone\'s language');
  $('#samples button').click();
  await until(() => !$('#cover').hidden, 'the page to cover');
  $('#read').click();
  await until(() => $('#desk h2')?.textContent === 'તમારું નામ શું છે?', 'the first question');

  await typeAnswer(`my number is ${AADHAAR}`);
  assert.equal($('#desk h2').textContent, 'તમારું નામ શું છે?', 'a long number typed in the wrong place is held back');

  await typeAnswer('Ramesh Patel, born 5 May 1980');
  await until(() => $('.locked-note'), 'the locked question, past the date that the same sentence answered');
  assert.equal($('.mic'), null, 'a locked field has no microphone');
  await typeAnswer(AADHAAR);
  await until(() => button('Female'), 'the choices');
  button('Female').click();
  await typeAnswer('Vaghrol');
  await until(() => button('PDF ડાઉનલોડ કરો'), 'the finished form');

  assert.ok(drawn.includes('RAMESH PATEL') && drawn.includes('VAGHROL'));
  assert.ok(drawn.includes('4') && drawn.includes('0'), 'the locked number is on the form');
  assert.match($('#desk').textContent, /I declare this is true/);
  const traffic = sent.map((s) => s.body).join('\n') + calls.map((c) => c.raw).join('\n');
  assert.ok(sent.filter((s) => s.url === '/api/answer').length === 2);
  assert.ok(!traffic.includes(AADHAAR) && !traffic.includes(AADHAAR.replaceAll(' ', '')), 'the number is in no request');
  for (const s of sent.filter((r) => r.url === '/api/answer')) assert.doesNotMatch(s.body, /Aadhaar/);
});

test('the PDF has the right structure', () => {
  const pdf = Buffer.from(makePdf([{ jpeg: new Uint8Array([255, 216, 255, 217]), width: 100, height: 140 }, { jpeg: new Uint8Array([255, 216, 255, 217]), width: 140, height: 100 }])).toString('latin1');
  const table = Number(/startxref\n(\d+)/.exec(pdf)[1]);
  assert.equal(pdf.slice(table, table + 4), 'xref');
  [...pdf.slice(table).matchAll(/^(\d{10}) 00000 n/gm)].forEach((m, i) => assert.ok(pdf.startsWith(`${i + 1} 0 obj`, Number(m[1]))));
});

test('files outside public/ are not served', async () => {
  for (const path of ['/../server.js', '/%2e%2e/package.json', '/api/read']) assert.notEqual((await serverFetch(base + path)).status, 200);
  const home = await serverFetch(base);
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-security-policy'), /default-src 'self'/);
});
