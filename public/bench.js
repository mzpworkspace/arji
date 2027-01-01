import { blobToBase64, cornersOf, jpegOf, layFlat, openFile, post, postStream, sound } from './lib/device.js';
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

const why = ({ model, status, reason, ms }) => `${model}: ${status || ''} ${reason}, ${(ms / 1000).toFixed(1)} s`;

const chosen = new URLSearchParams(location.search).get('model') ?? undefined; // /bench?model=... reads with that model alone

/** @param {(name: string) => Promise<{ image: { type: string, data: string }, note?: string }>} take how to get the picture of a form */
const readForms = async (take) => {
  $('form-rows').replaceChildren();
  for (const { form, fields } of await load('/bench-data/truth.json')) {
    const { image, note = '' } = await take(form);
    const started = performance.now();
    const found = [];
    let model = '', asked = 0;
    const tried = [];
    try {
      await postStream('/api/read', { lang: 'en', model: chosen, image }, (event) => {
        if (event.type === 'draft' || event.type === 'field') asked ||= performance.now() - started;
        if (event.type === 'field') found.push(event.field);
        if (event.type === 'tried') tried.push(why(event));
        if (event.type === 'done') model = event.model;
      });
    } catch (error) {
      row('form-rows', cell(form + note), cell(`Failed: ${error.code ?? error.message}. ${tried.join('; ')}`, 'bad'));
      continue;
    }
    const s = scoreForm(fields, found);
    row('form-rows', cell(form + note), out(s.found, s.blanks), out(s.kind, s.blanks), out(s.place, s.blanks), out(s.locked, s.secrets),
      cell(String(s.extra), s.extra ? 'bad' : 'ok'), cell((asked / 1000).toFixed(1)), seconds(started), cell([model, ...tried.map((t) => `after ${t}`)].join(', ')));
  }
};

const picture = async (name) => (await fetch(`/forms/${name}.jpg`)).blob();
$('forms').onclick = (e) => run(e.currentTarget, () => readForms(async (form) => ({ image: { type: 'image/jpeg', data: await blobToBase64(await picture(form)) } })));

$('photos').onclick = (e) => run(e.currentTarget, async () => {
  const places = await load('/bench-data/photos.json');
  await readForms(async (form) => {
    const [{ canvas }] = await openFile(await picture(`${form}-photo`), 1);
    const corners = cornersOf(canvas);
    if (!corners) return { image: await jpegOf(canvas), note: ', photo, page not found' };
    const truth = places.find((p) => p.form === form).corners;
    const off = Math.max(...corners.map(([x, y], i) => Math.hypot(x - truth[i][0], y - truth[i][1]))) / Math.max(canvas.width, canvas.height);
    return { image: await jpegOf(layFlat(canvas, corners)), note: `, photo, corners within ${(off * 100).toFixed(1)}%` };
  });
});

$('checks').onclick = (e) => run(e.currentTarget, async () => {
  $('check-rows').replaceChildren();
  const { fields, cases } = await load('/bench-data/checks.json');
  for (const c of cases) {
    const started = performance.now();
    try {
      const result = await post('/api/review', { lang: 'en', fields: fields.map((f) => ({ cells: 0, options: [], format: '', help: '', ...f, value: c.values[f.id] ?? '' })) });
      const named = result.doubts.map((d) => d.id);
      const ok = c.wrong.length ? named.some((id) => c.wrong.includes(id)) : named.length === 0;
      row('check-rows', cell(c.name), cell(result.doubts.map((d) => d.say).join(' ') || '(nothing)'), cell(ok ? 'Right' : 'Wrong', ok ? 'ok' : 'bad'), seconds(started), cell(result.model));
    } catch (error) {
      row('check-rows', cell(c.name), cell(`Not run: ${error.code ?? error.message}`, 'bad'));
    }
  }
});

$('voice').onclick = (e) => run(e.currentTarget, async () => {
  const show = (text) => { $('voice-result').textContent = text; };
  try {
    const field = { id: 'name', label: 'Full name', kind: 'text', format: 'BLOCK LETTERS', help: '', cells: 0, options: [], value: '' };
    const ask = (said) => post('/api/answer', { lang: 'gu', fields: [field], current: 'name', ...said });
    const written = await ask({ text: 'મારું નામ રમેશ પટેલ છે' });
    let started = performance.now();
    const blob = await sound({ text: written.reply, signature: written.signature });
    const spoke = ((performance.now() - started) / 1000).toFixed(1);
    $('voice-sound').src = URL.createObjectURL(blob);
    $('voice-sound').hidden = false;
    started = performance.now();
    const heard = await ask({ audio: { type: 'audio/wav', data: await blobToBase64(blob) } });
    const listened = ((performance.now() - started) / 1000).toFixed(1);
    show(`Said: ${written.reply} (${spoke} s). Heard: ${heard.heard} Wrote: ${heard.writes.map((w) => w.value).join(', ') || 'nothing'} (${listened} s, ${heard.model}).`);
  } catch (error) {
    show(`Did not work: ${error.code ?? error.message}. ${(error.tried ?? []).map(why).join('; ')}`);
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
