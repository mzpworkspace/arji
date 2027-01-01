import assert from 'node:assert/strict';
import { test } from 'node:test';
import { align, alike } from '../public/lib/align.js';
import { LANGUAGES, textFor } from '../public/i18n.js';
import { cellLetters, layoutText, planInk, snapCells, snapToLine, writeOn } from '../public/lib/draw.js';
import { EndOfSpeech } from '../public/lib/listen.js';
import { evenLight, findPage, flatSize, straighten } from '../public/lib/page.js';
import { hasLongNumber } from '../public/lib/privacy.js';

const measure = (text, size) => text.length * size * 0.6;

test('a long value shrinks and wraps until it fits', () => {
  const short = layoutText(measure, 'Patan', 400, 30, 1400);
  assert.deepEqual(short.lines, ['Patan']);
  const long = layoutText(measure, 'Survey 12 near the old well behind the school Vaghrol', 300, 70, 1400);
  assert.ok(long.lines.length > 1 && long.lines.every((l) => measure(l, long.size) <= 300));
});

test('writing sits on a ruled line that is close by, and stays put when there is none', () => {
  const page = (line) => (_x, y) => (y === line ? 40 : 240);
  { const r = snapToLine(page(106), { x: 10, y: 80, w: 300, h: 20 }, 1400); assert.equal(r.y + r.h, 105); }
  const r = snapToLine(page(300), { x: 10, y: 80, w: 300, h: 20 }, 1400);
  assert.equal(r.y + r.h, 99);
});

test('a blank marked as thin as its line still gives words room above it', () => {
  const r = snapToLine((_x, y) => (y === 200 ? 90 : 240), { x: 10, y: 196, w: 300, h: 3 }, 1400);
  assert.equal(r.y + r.h, 199);
  assert.ok(r.h > 20);
});

test('the boxes of a row are counted from their lines, not believed', () => {
  const grey = (x) => (x >= 200 && x <= 560 && (x - 200) % 20 === 0 ? 60 : 240);
  const given = { x: 195, y: 100, w: 372, h: 24 };
  const { rect, cells } = snapCells(grey, given, 17, 1000, 1400);
  assert.equal(cells, 18);
  assert.ok(Math.abs(rect.x - 200) <= 2 && Math.abs(rect.w - 360) <= 3, JSON.stringify(rect));
  assert.deepEqual(snapCells(() => 240, given, 17, 1000, 1400), { rect: given, cells: 17, sure: false });
});

test('the quick questions find their exact places, also when two blanks have the same name', () => {
  const q = (label, kind = 'text') => ({ label, kind });
  const quick = ['Name', 'Phone', 'Photo', 'Relation to patient', 'Phone', 'Not on the page'].map((l) => q(l));
  const exact = ['Photo', 'Name', 'Phone:', 'Relation to patient', 'Phone', 'Signature'].map((l) => q(l));
  const pairs = align(quick, exact);
  assert.deepEqual(exact.map((e) => quick.indexOf(pairs.get(e))), [2, 0, 1, 3, 4, -1]);
  assert.ok(alike('जन्म तिथि', 'जन्म तिथि:') > 0.9 && alike('आवेदक का नाम', 'मोबाइल नंबर') < 0.45);
});

test('letters go one to a box', () => {
  assert.equal(cellLetters({ kind: 'date', cells: 8 }, '05/05/1980').join(''), '05051980');
  assert.deepEqual(cellLetters({ kind: 'text', cells: 5 }, 'रमेश'), ['र', 'मे', 'श']);
});

test('identity and account numbers are noticed, phone numbers and dates pass', () => {
  for (const s of ['4821 7733 9056', 'my no is 123456789012', '४८२१७७३३९०५६', '૪૮૨૧ ૭૭૩૩ ૯૦૫૬', '00112233445566']) assert.ok(hasLongNumber(s), s);
  for (const s of ['9876543210', '+91 98765 43210', '05/05/1980', 'house 12, 384265', 'born 1980 in 384265 Patan']) assert.ok(!hasLongNumber(s), s);
});

test('every language has every line', async () => {
  const keys = (o) => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v).map((x) => `${k}.${x}`) : v ? [k] : [])).sort();
  const english = keys(await textFor('en'));
  for (const [code] of LANGUAGES) assert.deepEqual(keys(await textFor(code)), english, code);
});

test('ink appears from left to right, and Arabic from right to left', () => {
  const clips = [];
  const ctx = new Proxy({}, { get: (_, name) => (...args) => (name === 'measureText' ? { width: args[0].length * 6 } : name === 'rect' ? clips.push(args) : undefined), set: () => true });
  const field = { kind: 'text', cells: 0, rect: { x: 100, y: 100, w: 400, h: 24 }, options: [] };
  for (const [value, goesRight] of [['RAMESH', true], ['أحمد', false]]) {
    clips.length = 0;
    const ink = planInk(ctx, field, value, 1400);
    for (let i = 0; i < 5; i++) writeOn(ctx, ink, i / 5, (i + 1) / 5);
    const x = clips.map((c) => c[0]);
    assert.ok(x.every((v, i) => !i || (goesRight ? v > x[i - 1] : v < x[i - 1])), value);
    const sorted = [...clips].sort((p, q) => p[0] - q[0]);
    sorted.forEach(([left], i) => assert.ok(!i || left === sorted[i - 1][0] + sorted[i - 1][2], 'no gap and no overlap between slices'));
  }
});

test('the end of an answer is noticed, in a quiet room and in a loud one', () => {
  const run = (sound, ms = 12_000) => { const e = new EndOfSpeech(); for (let t = 0; t < ms; t += 60) { const s = e.hear(sound(t), t); if (s !== 'listening') return [s, t]; } return ['listening', ms]; };
  for (const room of [0.002, 0.03]) {
    const [state, at] = run((t) => (t > 2000 && t < 4000 && t % 600 < 420 ? 0.15 : room));
    assert.equal(state, 'finished');
    assert.ok(at > 5000 && at < 6000, `ended at ${at}`);
  }
  assert.equal(run(() => 0.002)[0], 'nothing');
  assert.equal(run((t) => (t === 1200 ? 0.4 : 0.002))[0], 'nothing', 'a cough is not an answer');
  assert.equal(run((t) => (t < 1500 ? 0.1 : 0.002))[0], 'finished', 'someone who speaks at once is heard too');
});

/** A grey page on a darker table, drawn by the same mathematics backwards. */
function photoOf(corners, { table = [110, 80, 50], shadow = 0 } = {}) {
  const width = 300, height = 400, data = new Uint8ClampedArray(width * height * 4);
  const inside = (x, y) => corners.every(([a, b], i) => { const [c, d] = corners[(i + 1) % 4]; return (c - a) * (y - b) - (d - b) * (x - a) >= 0; });
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const light = 1 - shadow / (1 + Math.exp((200 - x - y / 3) / 20));
    const colour = inside(x, y) ? [235, 230, 215] : table;
    for (let c = 0; c < 3; c++) data[(y * width + x) * 4 + c] = colour[c] * light;
    data[(y * width + x) * 4 + 3] = 255;
  }
  return { data, width, height };
}

test('the page is found in a crooked photo, also under a shadow, and laid flat and evenly lit', () => {
  const truth = [[52, 40], [251, 62], [262, 352], [30, 331]];
  for (const shadow of [0, 0.45]) {
    const photo = photoOf(truth, { shadow });
    const found = findPage(photo);
    assert.ok(found, 'found');
    found.forEach(([x, y], i) => assert.ok(Math.hypot(x - truth[i][0], y - truth[i][1]) < 5, `corner ${i}: ${x}, ${y}`));
    const size = flatSize(found, 400);
    const flat = { ...size, data: new Uint8ClampedArray(size.width * size.height * 4) };
    straighten(photo, found, flat);
    evenLight(flat);
    const at = (x, y) => flat.data[(Math.round(y * size.height) * size.width + Math.round(x * size.width)) * 4];
    for (const [x, y] of [[0.1, 0.1], [0.9, 0.1], [0.5, 0.5], [0.1, 0.9], [0.9, 0.9]]) assert.ok(at(x, y) > 215, `paper is white at ${x}, ${y}: ${at(x, y)}`);
  }
});

test('a picture that is all page is left as it is', () => {
  assert.equal(findPage(photoOf([[-5, -5], [305, -5], [305, 405], [-5, 405]])), null);
});

test('a page on its side keeps its shape, and A4 is recognised', () => {
  const { width, height } = flatSize([[0, 0], [1400, 10], [1400, 1000], [0, 990]], 2400);
  assert.ok(width > height && Math.abs(width / height - Math.SQRT2) < 0.01);
});

test('the bench counts a perfect reading as perfect, and notices a miss, a wrong place and an unlocked secret', async () => {
  const { scoreAnswer, scoreForm } = await import('../public/lib/score.js');
  const { readFileSync } = await import('node:fs');
  for (const { fields } of JSON.parse(readFileSync(new URL('../public/bench-data/truth.json', import.meta.url), 'utf8'))) {
    const s = scoreForm(fields, fields);
    assert.deepEqual([s.found, s.kind, s.place, s.locked, s.extra], [fields.length, fields.length, fields.length, s.secrets, 0]);
  }
  const t = (over) => ({ label: 'x', kind: 'text', box: [100, 100, 120, 300], private: true, ...over });
  assert.deepEqual(scoreForm([t({}), t({ box: [500, 100, 520, 300] })], [t({ private: false }), t({ box: [800, 0, 820, 9] })]), { blanks: 2, found: 1, kind: 1, place: 1, secrets: 2, locked: 0, extra: 1 });
  assert.equal(scoreAnswer({ writes: {} }, { intent: 'answer', writes: [{ id: 'a', value: 'made up' }] }), false);
});
