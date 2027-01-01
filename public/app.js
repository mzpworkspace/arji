import { LANGUAGES, textFor } from './i18n.js';
import { snapToLine, toPixels, write } from './lib/draw.js';
import { makePdf } from './lib/pdf.js';
import { answerRequest, canBeSpoken, hasLongNumber } from './lib/privacy.js';
import { ApiError, blobToBase64, openFile, post, postStream, Recorder, Speaker } from './lib/device.js';

const SAMPLES = [
  { file: 'bank', name: { en: 'Open a bank account', hi: 'बैंक खाता खोलना', gu: 'બેંકમાં ખાતું ખોલવું' } },
  { file: 'pension', name: { en: 'Old-age pension (Hindi form)', hi: 'वृद्धावस्था पेंशन', gu: 'વૃદ્ધ પેન્શન (હિન્દી ફોર્મ)' } },
  { file: 'clinic', name: { en: 'Register at a clinic', hi: 'दवाखाने में नाम लिखाना', gu: 'દવાખાને નામ લખાવવું' } },
];
const MAX_PAGES = 4;
const MIC = '<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
const STOP = '<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor"/></svg>';
const LOCK = '<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="9" rx="1.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';

const $ = (id) => document.getElementById(id);

/** Makes an element. Text always goes in as text, never as HTML, because most of it was read off a stranger's form. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (name === 'icon') node.insertAdjacentHTML('afterbegin', value);
    else if (name in node && name !== 'list') node[name] = value;
    else node.setAttribute(name, value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

let lang = 'en';
let t = textFor(lang);
const speaker = new Speaker();
const recorder = new Recorder();

/** Everything about the form on the desk. Lives in memory only, and is gone when the page closes. */
const blank = () => ({ pages: [], strokes: [], fields: [], values: new Map(), skipped: new Set(), current: null, carry: [], note: null, reading: false, run: 0 });
let form = blank();

const isOpen = (f) => canBeSpoken(f) || f.private;
const fieldById = (id) => form.fields.find((f) => f.id === id);

// Language, notices and screens

function setLanguage(code) {
  lang = code;
  t = textFor(code);
  document.documentElement.lang = code in { en: 1, hi: 1, gu: 1 } ? code : 'en';
  for (const node of document.querySelectorAll('[data-t]')) node.textContent = t[node.dataset.t];
  for (const button of $('languages').children) {
    const on = button.value === code;
    button.setAttribute('aria-checked', String(on));
    button.tabIndex = on ? 0 : -1;
  }
  $('samples').replaceChildren(...SAMPLES.map((s) => el('button', { onclick: () => openSample(s.file) },
    el('img', { src: `/forms/${s.file}-small.jpg`, alt: '', loading: 'lazy' }), s.name[code] ?? s.name.en)));
  showVoice();
}

function showVoice() {
  $('voice').textContent = speaker.on ? t.mute : t.unmute;
  $('voice').setAttribute('aria-pressed', String(speaker.on));
}

let noticeTimer;
function notice(message) {
  $('notice').textContent = message;
  $('notice').hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 7000);
}

const explain = (error) => {
  if (!(error instanceof ApiError)) console.error(error);
  notice(t.errors[error?.code] ?? t.errors.other);
};

function screen(name) {
  document.body.dataset.screen = name;
  for (const id of ['start', 'cover', 'fill']) $(id).hidden = id !== name;
  $('notice').hidden = true;
  scrollTo(0, 0);
}

function startOver() {
  speaker.stop();
  recorder.cancel();
  form.run = -1;
  form = blank();
  screen('start');
}

// Step 1: get a picture of the form, and cover what should not be sent

async function addFiles(files) {
  const mine = form;
  try {
    for (const file of files) {
      for (const canvas of await openFile(file, MAX_PAGES - form.pages.length)) {
        if (mine !== form) return;
        form.pages.push({ original: canvas });
      }
    }
  } catch (error) {
    explain(error);
  }
  if (form.pages.length) showCover();
}

async function openSample(name) {
  try {
    const response = await fetch(`/forms/${name}.jpg`);
    if (!response.ok) throw new ApiError('other');
    form = blank();
    await addFiles([await response.blob()]);
  } catch (error) {
    explain(error);
  }
}

function showCover() {
  screen('cover');
  $('cover-pages').replaceChildren(...form.pages.map((page, index) => {
    page.cover = el('canvas', { width: page.original.width, height: page.original.height });
    paintCover(page, index);
    const at = (e) => {
      const r = page.cover.getBoundingClientRect();
      return [((e.clientX - r.left) / r.width) * page.cover.width, ((e.clientY - r.top) / r.height) * page.cover.height];
    };
    let stroke = null;
    page.cover.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary) return;
      page.cover.setPointerCapture(e.pointerId);
      stroke = { page: index, points: [at(e)] };
      form.strokes.push(stroke);
      paintCover(page, index);
    });
    page.cover.addEventListener('pointermove', (e) => {
      if (!stroke || !e.isPrimary) return;
      stroke.points.push(at(e));
      paintCover(page, index);
    });
    const end = () => { stroke = null; $('undo').disabled = form.strokes.length === 0; };
    page.cover.addEventListener('pointerup', end);
    page.cover.addEventListener('pointercancel', end);
    return el('div', { className: 'sheet' }, page.cover);
  }));
  $('undo').disabled = form.strokes.length === 0;
  $('add-page').disabled = form.pages.length >= MAX_PAGES;
}

/** The covered page is a new picture with the ink in its pixels, so what is underneath is not in what gets sent. */
function paintCover(page, index) {
  const ctx = page.cover.getContext('2d');
  ctx.drawImage(page.original, 0, 0);
  ctx.strokeStyle = ctx.fillStyle = '#000';
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.lineWidth = page.cover.width * 0.028;
  for (const { page: on, points } of form.strokes) {
    if (on !== index) continue;
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const point of points) ctx.lineTo(...point);
    ctx.stroke();
  }
}

/** A JPEG of the covered page, small enough to send. */
async function coveredJpeg(page) {
  const scale = Math.min(1, 2000 / Math.max(page.cover.width, page.cover.height));
  const small = el('canvas', { width: Math.round(page.cover.width * scale), height: Math.round(page.cover.height * scale) });
  small.getContext('2d').drawImage(page.cover, 0, 0, small.width, small.height);
  for (const quality of [0.88, 0.75, 0.6, 0.45]) {
    const blob = await new Promise((done) => { small.toBlob(done, 'image/jpeg', quality); });
    if (blob && blob.size < 2_900_000) return { type: 'image/jpeg', data: await blobToBase64(blob) };
  }
  throw new ApiError('too_big');
}

// Step 2: Gemini reads the form, and each place to write appears as it is found

async function readForm() {
  speaker.unlock();
  const mine = form;
  const run = ++form.run;
  Object.assign(form, { fields: [], values: new Map(), skipped: new Set(), current: null, title: null, carry: [], note: null, reading: true });
  screen('fill');
  $('pages').replaceChildren(...form.pages.map((page) => {
    page.canvas = el('canvas', { width: page.original.width, height: page.original.height });
    page.canvas.getContext('2d').drawImage(page.original, 0, 0);
    const pixels = page.canvas.getContext('2d').getImageData(0, 0, page.canvas.width, page.canvas.height);
    page.grey = (x, y) => {
      const i = (Math.round(y) * pixels.width + Math.round(x)) * 4;
      return (pixels.data[i] * 3 + pixels.data[i + 1] * 6 + pixels.data[i + 2]) / 10;
    };
    page.sheet = el('div', { className: 'sheet' }, page.canvas);
    return page.sheet;
  }));
  zoom(1);
  showDesk();
  try {
    for (const [index, page] of form.pages.entries()) {
      const image = await coveredJpeg(page);
      await postStream('/api/read', { lang, image }, (event) => {
        if (mine !== form || run !== form.run) return;
        if (event.type === 'form') {
          form.title ??= event.title;
          form.carry.push(...event.carry);
        } else if (event.type === 'field') addField(event, index);
      });
      if (mine !== form || run !== form.run) return;
    }
    form.reading = false;
    // A canvas draws with whatever is loaded, so the pen's typefaces have to be here before the first word.
    await Promise.all([['Courier Prime', 'A'], ['Anek Devanagari', 'अ'], ['Anek Gujarati', 'અ']].map(([face, letter]) => document.fonts.load(`700 20px "${face}"`, letter)));
    ask(nextOpen());
  } catch (error) {
    if (mine !== form || run !== form.run) return;
    form.reading = false;
    explain(error);
    if (form.fields.some(isOpen)) ask(nextOpen());
    else showCoverAgain();
  }
}

function showCoverAgain() {
  const message = $('notice').textContent;
  showCover();
  notice(message);
}

function addField({ field, signatures }, index) {
  const page = form.pages[index];
  const { width: W, height: H } = page.canvas;
  const rect = field.kind === 'choice' || field.cells ? toPixels(field.box, W, H) : snapToLine(page.grey, toPixels(field.box, W, H), H);
  const added = {
    ...field, signatures, page, rect, id: `p${index}${field.id}`,
    options: field.options.map((o) => ({ label: o.label, rect: toPixels(o.box, W, H) })),
  };
  added.spot = el('button', { className: 'spot', ariaLabel: field.label, onclick: () => { if (!form.reading && isOpen(added)) ask(added); } });
  Object.assign(added.spot.style, {
    left: `${(rect.x / W) * 100}%`, top: `${(rect.y / H) * 100}%`, width: `${(rect.w / W) * 100}%`, height: `${(rect.h / H) * 100}%`,
  });
  form.fields.push(added);
  page.sheet.append(added.spot);
  markSpots();
  const count = $('found');
  if (count) count.textContent = `${form.fields.length} ${t.found}`;
}

// Step 3: one question at a time

const nextOpen = (after) => {
  const open = form.fields.filter(isOpen);
  const from = after ? open.indexOf(after) + 1 : 0;
  return [...open.slice(from), ...open.slice(0, from)].find((f) => !form.values.has(f.id) && !form.skipped.has(f.id)) ?? null;
};

function markSpots(fresh = []) {
  for (const f of form.fields) {
    f.spot.className = ['spot', form.values.has(f.id) && 'done', f.private && 'locked', !isOpen(f) && 'hand',
      form.current === f && 'current', fresh.includes(f.id) && 'fresh'].filter(Boolean).join(' ');
  }
}

function repaint() {
  for (const page of form.pages) {
    const ctx = page.canvas.getContext('2d');
    ctx.drawImage(page.original, 0, 0);
    for (const f of form.fields) if (f.page === page && form.values.has(f.id)) write(ctx, f, form.values.get(f.id), page.canvas.height);
  }
}

const zoom = (by) => $('pages').style.setProperty('--zoom', String(by));

function bringIntoView(field) {
  const box = $('pages');
  const wide = field.rect.w / field.page.canvas.width;
  zoom(innerWidth < 860 ? Math.min(2.2, Math.max(1, 0.8 / Math.max(wide, 0.36))) : 1);
  // The sheet changes width as it zooms, so the place to scroll to is only known once that has settled.
  setTimeout(() => {
    const spot = field.spot.getBoundingClientRect();
    const frame = box.getBoundingClientRect();
    box.scrollBy({ left: spot.left + spot.width / 2 - frame.left - frame.width / 2, top: spot.top + spot.height / 2 - frame.top - frame.height / 2, behavior: 'smooth' });
  }, 380);
}

/** Steps back for a moment, so that the person sees the ink land on the page, and then goes on. */
function showInk(ids, next) {
  zoom(1);
  const first = fieldById(ids[0]);
  setTimeout(() => $('pages').scrollTo({ top: Math.max(0, first.page.sheet.offsetTop + first.spot.offsetTop - 60), left: 0, behavior: 'smooth' }), 360);
  setTimeout(next, ids.length > 1 ? 2600 : 1500);
}

function ask(field, { speakNote = false } = {}) {
  form.current = field;
  form.typing = false;
  markSpots(form.note?.ids);
  showDesk();
  if (!field) {
    zoom(1);
    $('pages').scrollTo({ top: 0, behavior: 'smooth' });
    if (speakNote && form.note) speaker.say([form.note.spoken], lang);
    return;
  }
  if (speakNote && form.note?.ids.length) showInk(form.note.ids, () => { if (form.current === field) bringIntoView(field); });
  else bringIntoView(field);
  $('live').textContent = field.question;
  speaker.say([speakNote && form.note?.spoken, { text: field.question, signature: field.signatures.question }], lang);
}

function setValue(field, value) {
  form.values.set(field.id, value);
  form.skipped.delete(field.id);
}

/** Sends what was said about the current field, and writes whatever it answers. */
async function tell(said) {
  const field = form.current;
  const mine = form;
  speaker.stop();
  form.busy = true;
  showDesk();
  try {
    const result = await post('/api/answer', answerRequest(form.fields, form.values, field.id, lang, said));
    if (mine !== form) return;
    form.busy = false;
    const spoken = { text: result.reply, signature: result.signature };
    for (const { id, value } of result.writes) setValue(fieldById(id), value);
    form.note = { ...result, spoken, ids: result.writes.map((w) => w.id) };
    if (result.writes.length) repaint();
    if (result.intent === 'skip') form.skipped.add(field.id);
    const moveOn = result.intent === 'skip' || form.values.has(field.id) && result.writes.length > 0;
    if (moveOn) return ask(nextOpen(field), { speakNote: true });
    if (result.rejected.length) notice(t.misfit);
    markSpots(form.note.ids);
    showDesk();
    speaker.say([spoken], lang);
  } catch (error) {
    if (mine !== form) return;
    form.busy = false;
    showDesk();
    explain(error);
  }
}

async function toggleMic() {
  if (recorder.active) {
    const audio = await recorder.stop();
    if (!audio) { showDesk(); notice(t.errors.quiet); return; }
    return tell({ audio });
  }
  speaker.stop();
  try {
    await recorder.start((level) => document.querySelector('.mic')?.style.setProperty('--level', level.toFixed(2)), toggleMic);
    showDesk();
  } catch {
    notice(t.errors.mic);
  }
}

function submitTyped(event) {
  event.preventDefault();
  const field = form.current;
  const text = event.target.elements.answer.value.trim();
  if (!text) return;
  if (field.private) {
    // Written here, on this device. This branch makes no request.
    setValue(field, text);
    form.note = null;
    repaint();
    return ask(nextOpen(field));
  }
  if (hasLongNumber(text)) return notice(t.long_number);
  return tell({ text });
}

function choose(field, option) {
  setValue(field, option.label);
  form.note = null;
  repaint();
  ask(nextOpen(field));
}

function skip() {
  const field = form.current;
  form.values.delete(field.id);
  form.skipped.add(field.id);
  form.note = null;
  repaint();
  ask(nextOpen(field));
}

// The desk

function showDesk() {
  const desk = $('desk');
  if (desk.shown !== form.current) desk.scrollTop = 0;
  desk.shown = form.current;
  if (form.reading) {
    desk.replaceChildren(el('h2', {}, t.reading), el('p', { className: 'working', id: 'found' }, `${form.fields.length} ${t.found}`));
    return;
  }
  const field = form.current;
  if (!field) return showReady(desk);
  const open = form.fields.filter(isOpen);
  const settled = open.filter((f) => form.values.has(f.id) || form.skipped.has(f.id)).length;
  const bar = el('i');
  bar.style.transform = `scaleX(${settled / open.length})`;
  const hearAgain = el('button', { className: 'quiet', onclick: () => speaker.say([{ text: field.question, signature: field.signatures.question }], lang) }, t.listen);
  desk.replaceChildren(
    el('div', { className: 'progress' }, el('span', {}, `${open.indexOf(field) + 1} / ${open.length}`), hearAgain),
    el('div', { className: 'bar' }, bar),
    ...noteLines(),
    el('div', {}, el('h2', { lang, dir: 'auto' }, field.question || field.label), el('p', { className: 'printed', dir: 'auto' }, field.label)),
    ...(form.busy ? [el('p', { className: 'working' }, t.thinking)] : inputsFor(field)),
    field.help ? el('p', { className: 'help', lang, dir: 'auto' }, field.help) : '',
    el('div', { className: 'links' },
      open.indexOf(field) > 0 && el('button', { className: 'quiet', onclick: () => { form.note = null; ask(open[open.indexOf(field) - 1]); } }, t.back),
      el('button', { className: 'quiet', onclick: skip }, t.skip),
      el('button', { className: 'quiet', onclick: () => { form.note = null; speaker.stop(); ask(null); } }, t.finish)),
  );
}

function noteLines() {
  const { note } = form;
  if (!note) return [];
  const lines = note.ids.map((id) => el('span', { className: 'ink', dir: 'auto' }, `${fieldById(id).label}: `, el('b', {}, form.values.get(id))));
  return [el('div', { className: 'said' }, ...(lines.length ? [el('strong', {}, t.wrote), ...lines] : [el('span', { lang, dir: 'auto' }, note.reply)]))];
}

function inputsFor(field) {
  if (field.private) {
    return [
      el('p', { className: 'locked-note', icon: LOCK }, el('span', {}, `${t.locked_title}. ${t.locked}`)),
      typeBox(field),
    ];
  }
  const recording = recorder.active;
  return [
    field.options.length > 0 && el('div', { className: 'options' }, ...field.options.map((o) => el('button', { onclick: () => choose(field, o) }, o.label))),
    el('div', { className: 'talk' },
      el('button', { className: 'mic', icon: recording ? STOP : MIC, ariaPressed: String(recording), ariaLabel: recording ? t.stop : t.speak, onclick: toggleMic }),
      el('span', {}, recording ? t.stop : t.speak)),
    !recording && (form.typing ? typeBox(field)
      : el('button', { className: 'secondary', onclick: () => { form.typing = true; showDesk(); document.querySelector('.entry input').focus(); } }, t.type)),
  ].filter(Boolean);
}

function typeBox(field) {
  return el('form', { className: 'entry', onsubmit: submitTyped },
    el('input', {
      name: 'answer', autocomplete: 'off', ariaLabel: field.label, placeholder: t.type_here, maxLength: field.private && field.cells ? field.cells : 300,
      inputMode: field.kind === 'number' ? 'numeric' : 'text', value: field.private ? form.values.get(field.id) ?? '' : '',
    }),
    el('button', { className: 'primary' }, t.write));
}

// Step 4: the finished form

function showReady(desk) {
  const empty = form.fields.filter((f) => isOpen(f) && !form.values.has(f.id));
  const byHand = form.fields.filter((f) => !isOpen(f));
  const hear = (f) => f.help && el('button', { className: 'quiet', onclick: () => speaker.say([{ text: f.help, signature: f.signatures.help }], lang) }, t.listen);
  desk.replaceChildren(...[
    el('h2', {}, t.done_title),
    el('p', {}, t.done),
    ...noteLines(),
    el('div', { className: 'row' },
      el('button', { className: 'primary', onclick: () => save(false) }, t.pdf),
      navigator.canShare && el('button', { className: 'secondary', onclick: () => save(true) }, t.share)),
    empty.length > 0 && el('h3', {}, t.blank),
    empty.length > 0 && el('div', { className: 'options' }, ...empty.map((f) => el('button', { dir: 'auto', onclick: () => { form.skipped.delete(f.id); ask(f); } }, f.label))),
    byHand.length > 0 && el('h3', {}, t.by_hand),
    byHand.length > 0 && el('ul', { className: 'todo' }, ...byHand.map((f) => el('li', {}, el('strong', {}, t[f.kind]),
      el('span', { className: 'printed', dir: 'auto' }, f.label), f.kind !== 'office' && el('p', { className: 'help', lang, dir: 'auto' }, f.help), f.kind !== 'office' && hear(f)))),
    form.carry.length > 0 && el('h3', {}, t.carry),
    form.carry.length > 0 && el('ul', { className: 'todo', lang }, ...form.carry.map((c) => el('li', { dir: 'auto' }, c))),
    el('button', { className: 'quiet', onclick: startOver }, t.start_over),
  ].filter(Boolean));
}

async function save(share) {
  try {
    const pages = await Promise.all(form.pages.map(async ({ canvas }) => {
      const blob = await new Promise((done) => { canvas.toBlob(done, 'image/jpeg', 0.92); });
      return { jpeg: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height };
    }));
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
    const file = new File([makePdf(pages)], `arji-${stamp}.pdf`, { type: 'application/pdf' });
    if (share && navigator.canShare({ files: [file] })) return await navigator.share({ files: [file] });
    const url = URL.createObjectURL(file);
    el('a', { href: url, download: file.name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (error) {
    if (error?.name !== 'AbortError') explain(error); // Closing the share sheet is not a failure.
  }
}

// Wiring

$('languages').append(...LANGUAGES.map(([code, name]) => el('button', { value: code, lang: code, role: 'radio', onclick: () => setLanguage(code) }, name)));
$('languages').addEventListener('keydown', (e) => {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
  if (!step) return;
  e.preventDefault();
  const next = (LANGUAGES.findIndex(([c]) => c === lang) + step + LANGUAGES.length) % LANGUAGES.length;
  setLanguage(LANGUAGES[next][0]);
  $('languages').children[next].focus();
});
for (const input of [$('camera-input'), $('file-input')]) {
  input.addEventListener('change', async () => {
    const files = [...input.files];
    input.value = '';
    if (document.body.dataset.screen === 'start') form = blank();
    await addFiles(files);
  });
}
$('camera').onclick = () => $('camera-input').click();
$('file').onclick = $('add-page').onclick = () => $('file-input').click();
$('undo').onclick = () => { const last = form.strokes.pop(); if (last) paintCover(form.pages[last.page], last.page); $('undo').disabled = form.strokes.length === 0; };
$('read').onclick = readForm;
$('home').onclick = startOver;
$('voice').onclick = () => { speaker.toggle(); showVoice(); };
addEventListener('beforeunload', (e) => { if (form.values.size) e.preventDefault(); });

const preferred = navigator.languages.map((l) => l.slice(0, 2)).find((l) => LANGUAGES.some(([c]) => c === l));
setLanguage(preferred ?? 'en');
