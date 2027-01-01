import { blobToBase64, post, postStream } from './lib/device.js';
import { scoreAnswer, scoreForm } from './lib/score.js';

const $ = (id) => document.getElementById(id);
const cell = (text, className = '') => { const td = document.createElement('td'); td.textContent = text; td.className = className; return td; };
const row = (id, ...cells) => { const tr = document.createElement('tr'); tr.append(...cells); $(id).append(tr); };
const load = async (path) => (await fetch(path)).json();
const out = (n, of) => cell(`${n} of ${of}`, n === of ? 'ok' : 'bad');

const seconds = (started) => cell(((performance.now() - started) / 1000).toFixed(1));

async function run(button, job) {
  button.disabled = true;
  try { await job(); } finally { button.disabled = false; }
}

$('forms').onclick = (e) => run(e.currentTarget, async () => {
  $('form-rows').replaceChildren();
  for (const { form, fields } of await load('/bench-data/truth.json')) {
    const started = performance.now();
    const found = [];
    let model = '';
    try {
      const blob = await (await fetch(`/forms/${form}.jpg`)).blob();
      await postStream('/api/read', { lang: 'en', image: { type: 'image/jpeg', data: await blobToBase64(blob) } }, (event) => { if (event.type === 'field') found.push(event.field); if (event.type === 'done') model = event.model; });
    } catch (error) {
      row('form-rows', cell(form), cell(`Failed: ${error.code ?? error.message}`, 'bad'));
      continue;
    }
    const s = scoreForm(fields, found);
    row('form-rows', cell(form), out(s.found, s.blanks), out(s.kind, s.blanks), out(s.place, s.blanks), out(s.locked, s.secrets),
      cell(String(s.extra), s.extra ? 'bad' : 'ok'), seconds(started), cell(model));
  }
});

$('answers').onclick = (e) => run(e.currentTarget, async () => {
  $('answer-rows').replaceChildren();
  const { fields, cases } = await load('/bench-data/cases.json');
  let right = 0, done = 0;
  for (const c of cases) {
    const filled = fields.map((f) => ({ cells: 0, options: [], format: '', help: '', ...f, value: c.values?.[f.id] ?? '' }));
    const started = performance.now();
    try {
      const result = await post('/api/answer', { lang: c.lang, fields: filled, current: c.current, text: c.say });
      const ok = scoreAnswer(c, result);
      right += ok;
      done++;
      row('answer-rows', cell(c.name), cell(c.say), cell(result.writes.map((w) => `${w.id}: ${w.value}`).join(', ') || `(nothing, ${result.intent})`), cell(ok ? 'Right' : 'Wrong', ok ? 'ok' : 'bad'), seconds(started), cell(result.model));
    } catch (error) {
      row('answer-rows', cell(c.name), cell(c.say), cell(''), cell(`Not run: ${error.code ?? error.message}`, 'bad'));
    }
    $('score').textContent = `${right} right of ${done} run, ${cases.length} in all.`;
    await new Promise((next) => { setTimeout(next, 4200 - Math.min(4200, performance.now() - started)); }); // The free tier allows 15 a minute.
  }
});
