import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cellLetters, layoutText, snapToLine } from '../public/lib/draw.js';
import { TEXT } from '../public/i18n.js';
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
  assert.equal(snapToLine(page(106), { x: 10, y: 80, w: 300, h: 20 }, 1400).h, 25);
  assert.equal(snapToLine(page(300), { x: 10, y: 80, w: 300, h: 20 }, 1400).h, 20);
});

test('letters go one to a box', () => {
  assert.equal(cellLetters({ kind: 'date', cells: 8 }, '05/05/1980').join(''), '05051980');
  assert.deepEqual(cellLetters({ kind: 'text', cells: 5 }, 'रमेश'), ['र', 'मे', 'श']);
});

test('identity and account numbers are noticed, phone numbers and dates pass', () => {
  for (const s of ['4821 7733 9056', 'my no is 123456789012', '४८२१७७३३९०५६', '૪૮૨૧ ૭૭૩૩ ૯૦૫૬', '00112233445566']) assert.ok(hasLongNumber(s), s);
  for (const s of ['9876543210', '+91 98765 43210', '05/05/1980', 'house 12, 384265', 'born 1980 in 384265 Patan']) assert.ok(!hasLongNumber(s), s);
});

test('every language has every line', () => {
  const keys = (o) => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v).map((x) => `${k}.${x}`) : v ? [k] : [])).sort();
  for (const lang of Object.keys(TEXT)) assert.deepEqual(keys(TEXT[lang]), keys(TEXT.en), lang);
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
