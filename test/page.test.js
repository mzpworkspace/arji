// Drives the real page against the real server, with only Gemini replaced. Pictures are blank here: jsdom has no canvas.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { calls, rawField, rawForm, fails, says, script, speaks, streams } from './fake-gemini.js';
import { server } from '../server.js';
import { makePdf } from '../public/lib/pdf.js';

await new Promise((ready) => server.listen(0, ready));
const base = `http://localhost:${server.address().port}`;
after(() => server.close());

const dom = new JSDOM(readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), { url: base, pretendToBeVisual: true });
const { window } = dom;
const drawn = [];
/** What a photographed page looks like to the page's own measuring: white, with a ruled line at each of these heights. @type {number[]} */
let ruled = [];
const paper = (w, h) => {
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  for (const y of ruled) data.fill(40, y * w * 4, (y + 1) * w * 4);
  return data;
};
const context = new Proxy({}, { get: (_, name) => {
  if (name === 'measureText') return (s) => ({ width: s.length * 6 });
  if (name === 'getImageData') return (_x, _y, w, h) => ({ width: w, height: h, data: paper(w, h) });
  if (name === 'createImageData') return (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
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
for (const name of ['window', 'document', 'FileReader', 'addEventListener', 'scrollTo', 'innerWidth', 'requestAnimationFrame']) globalThis[name] = name === 'window' ? window : window[name];
globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
Object.defineProperty(globalThis, 'navigator', { value: {
  languages: ['gu-IN'], mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() { mic.open--; } }] }) },
}, configurable: true });
/** A microphone that hears someone talk for most of a second each time it is opened, and then a quiet room. */
const mic = { open: 0, times: 0 };
globalThis.MediaRecorder = class {
  static isTypeSupported = () => true;
  state = 'inactive';
  mimeType = 'audio/webm;codecs=opus';
  start() { this.state = 'recording'; mic.open++; mic.times++; mic.since = performance.now(); }
  stop() { this.state = 'inactive'; queueMicrotask(() => { this.ondataavailable?.({ data: new window.Blob([new Uint8Array(900).fill(9)]) }); this.onstop?.(); }); }
};
globalThis.AudioContext = class {
  state = 'running';
  async resume() {}
  createMediaStreamSource = () => ({ connect() {}, disconnect() {} });
  createAnalyser = () => ({ fftSize: 0, getFloatTimeDomainData(wave) { wave.fill(performance.now() - mic.since < 800 ? 0.2 : 0.002); } });
};
globalThis.Blob = window.Blob;
globalThis.createImageBitmap = async () => ({ width: 1000, height: 1400, close() {} });
globalThis.Audio = class { src = ''; async play() { queueMicrotask(() => this.onended?.()); } pause() { this.onpause?.(); } };
globalThis.fetch = (url, init) => {
  if (typeof url !== 'string' || !url.startsWith('/')) return serverFetch(url, init);
  sent.push({ url, body: String(init?.body ?? '') });
  return serverFetch(base + url, init);
};

const $ = (selector) => window.document.querySelector(selector);
const until = async (check, what) => { for (let i = 0; i < 800; i++) { if (check()) return; await wait(10); } assert.fail(`waited for ${what}; the desk says: ${$('#desk').textContent}`); };
const button = (text) => [...window.document.querySelectorAll('button')].find((b) => b.textContent === text);
const typeAnswer = async (text) => {
  if (!$('#desk .entry')) $('#desk .secondary').click();
  $('#desk .entry input').value = text;
  $('#desk .entry').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
};

/** The name that the page gave to a blank. @param {any} body @param {string} label */
const idOf = (body, label) => JSON.parse(body.input[0].text.split('\n')[1]).find((f) => f.label === label)?.id ?? 'none';

const AADHAAR = '4821 7733 9056';

test('a form is filled from start to finish, and a locked number never leaves the page', async () => {
  const row = (n) => [100 + n * 60, 200, 130 + n * 60, 800];
  let readOn;
  const gate = new Promise((done) => { readOn = done; });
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
      ]), body.model.includes('lite') ? {} : { gate });
    }
    if (body.input.length === 1) return says({ read_back: 'તમારું નામ રમેશ પટેલ છે.', doubts: [{ id: JSON.parse(body.input[0].text).find((f) => f.label === 'Village').id, say: 'આ ગામ છે કે તાલુકો?' }] });
    const said = body.input[1].text;
    if (said.includes('ગામ')) return fails(503);
    if (said.includes('Ramesh')) return says({ heard: said, intent: 'answer', reply: 'લખી દીધું.', writes: [{ id: idOf(body, 'Full name'), value: 'RAMESH PATEL' }, { id: idOf(body, 'Date of birth'), value: '05/05/1980' }] });
    return says({ heard: said, intent: 'answer', reply: 'લખી દીધું.', writes: [{ id: idOf(body, 'Village'), value: 'VAGHROL' }] });
  };

  await import('../public/app.js');
  assert.equal($('#languages [aria-checked=true]').value, 'gu', 'starts in the phone\'s language');
  $('#samples button').click();
  await until(() => !$('#cover').hidden, 'the page to cover');
  $('#read').click();
  await until(() => $('#desk h2')?.textContent === 'તમારું નામ શું છે?', 'the first question');
  assert.match($('#count').textContent, /…$/, 'the first question is asked while the page is still being read');

  await typeAnswer(`my number is ${AADHAAR}`);
  assert.equal($('#desk h2').textContent, 'તમારું નામ શું છે?', 'a long number typed in the wrong place is held back');

  await typeAnswer('Ramesh Patel, born 5 May 1980');
  await until(() => $('.locked-note'), 'the locked question, past the date that the same sentence answered');
  assert.ok(!drawn.includes('RAMESH PATEL'), 'nothing is written before the places are known');
  readOn();
  await until(() => drawn.includes('RAMESH PATEL') && $('#count').textContent === '3 / 5', 'the answers that were waiting for their places');
  assert.equal(window.document.querySelectorAll('.spot').length, 7);
  assert.equal($('.mic'), null, 'a locked field has no microphone');
  await typeAnswer(AADHAAR);
  await until(() => button('Female'), 'the choices');
  button('Female').click();
  await typeAnswer('ગામ Vaghrol');
  await until(() => button('મેં લખ્યું એમ જ લખી દો'), 'the way on when Gemini is busy');
  assert.equal($('#desk .entry input').value, 'ગામ Vaghrol', 'nothing that was typed is lost');
  await typeAnswer('Vaghrol');
  await until(() => button('PDF ડાઉનલોડ કરો'), 'the finished form');
  await until(() => /આ ગામ છે કે તાલુકો/.test($('#desk').textContent), 'the doubt that the check raised');
  button('ફોર્મ વાંચી સંભળાવો').click();
  button('ફોર્મ ફરી ભરાતું જુઓ').click();

  assert.ok(drawn.includes('RAMESH PATEL') && drawn.includes('VAGHROL'));
  assert.ok(drawn.includes('4') && drawn.includes('0'), 'the locked number is on the form');
  assert.match($('#desk').textContent, /I declare this is true/);
  const traffic = sent.map((s) => s.url + s.body).join('\n') + calls.map((c) => c.raw).join('\n');
  assert.equal(sent.filter((s) => s.url === '/api/answer').length, 3);
  assert.equal(sent.filter((s) => s.url === '/api/review').length, 1);
  assert.ok(!traffic.includes(AADHAAR) && !traffic.includes(AADHAAR.replaceAll(' ', '')), 'the number is in no request');
  for (const s of sent.filter((r) => /answer|review/.test(r.url))) assert.doesNotMatch(s.body, /Aadhaar/);
});

test('a form is filled by someone who only speaks: no language chosen, a page on its side, and one tap on the microphone', async () => {
  button('ફરી શરૂ કરો').click();
  sent.length = calls.length = 0;
  let readings = 0;
  const heard = [];
  script.reply = (body) => {
    if (body.model.includes('tts')) return speaks('RIFF');
    if (body.stream) {
      return streams(rawForm([rawField({ question: 'نام؟', box_2d: [100, 200, 130, 800] }), rawField({ label: 'Village', question: 'گاؤں؟', box_2d: [200, 200, 230, 800] })], { turn: body.model.includes('lite') || readings++ ? 'none' : 'left', purpose: 'بینک کا فارم' }));
    }
    if (body.input.length === 1 && body.input[0].type === 'audio') return says({ language: 'ur', reply: 'فارم کی تصویر لیجیے' });
    if (body.input.length === 1) return says({ read_back: 'x', doubts: [] });
    heard.push(body.input[1].type);
    return says({ heard: 'x', intent: 'answer', reply: 'لکھ دیا', writes: [heard.length === 1 ? { id: idOf(body, 'Full name'), value: 'RAMESH' } : { id: idOf(body, 'Village'), value: 'VAGHROL' }] });
  };

  $('#guess').click();
  await until(() => window.document.documentElement.dir === 'rtl', 'Urdu, heard from the microphone');
  assert.equal($('#languages [aria-checked=true]').value, 'ur');

  $('#samples button:last-child').click();
  await until(() => !$('#cover').hidden, 'the page to cover');
  $('.tools button').click();
  const dots = [...window.document.querySelectorAll('.dot')];
  assert.equal(dots.length, 4);
  assert.ok($('#read').disabled, 'a page is not sent while its corners are being moved');
  const before = dots[0].style.left;
  dots[0].dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight' }));
  assert.notEqual(dots[0].style.left, before, 'a corner moves with the arrow keys');
  $('.tools .primary').click();
  $('#read').click();
  await until(() => $('#desk h2')?.textContent === 'نام؟', 'the first question, after the page was turned');

  $('.mic').click();
  await until(() => $('#desk .primary')?.textContent === 'PDF ڈاؤن لوڈ کیجیے', 'the finished form');
  assert.deepEqual(heard, ['audio', 'audio'], 'the second answer was heard without another tap');
  assert.ok(drawn.includes('VAGHROL'));
  assert.equal(readings, 2, 'the page was turned and measured again');
  assert.equal(mic.open, 0, 'the microphone is closed');
});

test('when places miss the printed lines the page is measured again, and what was said lands in the new places', async () => {
  const labels = ['Name', 'Village', 'District', 'Work', 'Father'];
  const bottoms = [200, 300, 400, 500, 600];
  ruled = bottoms.map((b) => Math.round(b * 1.4));
  const asked = [];
  script.reply = (body) => {
    if (body.model.includes('tts')) return speaks('RIFF');
    if (!body.stream) return says({ read_back: 'x', doubts: [] });
    asked.push(body.model);
    const slip = body.model === 'gemini-3.6-flash' ? 45 : 0;
    return streams(rawForm(labels.map((label, i) => {
      const b = bottoms[i] + (i > 2 ? slip : 0);
      return rawField({ label, box_2d: [b - 25, 200, b, 800] });
    })));
  };
  $('#home').click();
  $('#samples button:last-child').click();
  await until(() => !$('#cover').hidden, 'the page to cover');
  $('#read').click();
  await until(() => asked.includes('gemini-4-hydrogen') && $('#count')?.textContent === '1 / 5', 'the second measuring');
  const tops = [...window.document.querySelectorAll('.spot')].map((spot) => Number.parseFloat(spot.style.top) + Number.parseFloat(spot.style.height));
  assert.equal(tops.length, 5, 'the places of the first look are gone');
  bottoms.forEach((b, i) => assert.ok(Math.abs(tops[i] - b / 10) < 0.4, `${labels[i]} ends at ${tops[i]}`));
  ruled = [];
});

test('every language can be chosen, and every line of the page is then in it', async () => {
  for (const choice of window.document.querySelectorAll('#languages button')) {
    choice.click();
    await until(() => window.document.documentElement.lang === choice.value && choice.getAttribute('aria-checked') === 'true', choice.value);
    for (const node of window.document.querySelectorAll('[data-t]')) assert.ok(node.textContent && node.textContent !== 'undefined', `${choice.value} ${node.dataset.t}`);
    assert.equal(window.document.querySelectorAll('#samples button').length, 4);
    assert.doesNotMatch($('#samples').textContent, /undefined/);
  }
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
