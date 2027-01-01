import { isRightToLeft, LANGUAGES, textFor } from './i18n.js';
import { loadPen, planInk, snapToLine, toPixels, write, writeOn } from './lib/draw.js';
import { makePdf } from './lib/pdf.js';
import { answerRequest, canBeSpoken, hasLongNumber } from './lib/privacy.js';
import { ApiError, blobToBase64, cornersOf, jpegOf, layFlat, openFile, post, postStream, Recorder, Speaker, turned } from './lib/device.js';

const SAMPLES = ['bank', 'pension', 'clinic', 'photo'];
const MAX_PAGES = 4;
const MIC = '<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
const STOP = '<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor"/></svg>';
const MORE = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 9v6h3l5 4V5L7 9zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/></svg>';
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
let t = await textFor(lang);
const speaker = new Speaker();
const recorder = new Recorder();

/** Everything about the form on the desk. Lives in memory only, and is gone when the page closes. */
const blank = () => ({
  pages: [], strokes: [], sample: null, // the picture
  fields: [], title: '', purpose: null, carry: [], reading: false, started: false, readDone: Promise.resolve(), run: 0, // what Gemini read
  values: new Map(), skipped: new Set(), current: null, note: null, unsent: null, review: null, // the conversation
  handsFree: false, silences: 0, inkRun: 0, shown: false,
});
let form = blank();

const isOpen = (f) => canBeSpoken(f) || f.private;
const fieldById = (id) => form.fields.find((f) => f.id === id);

// Language, notices and screens

async function setLanguage(code) {
  lang = code;
  const words = await textFor(code);
  if (lang !== code) return;
  t = words;
  document.documentElement.lang = code;
  document.documentElement.dir = isRightToLeft(code) ? 'rtl' : 'ltr';
  for (const node of document.querySelectorAll('[data-t]')) node.textContent = t[node.dataset.t];
  for (const button of $('languages').children) {
    const on = button.value === code;
    button.setAttribute('aria-checked', String(on));
    button.tabIndex = on ? 0 : -1;
  }
  $('samples').replaceChildren(...SAMPLES.map((name) => el('button', { onclick: () => openSample(name) },
    el('img', { src: `/forms/${name === 'photo' ? 'bank-photo' : name}-small.jpg`, alt: '', loading: 'lazy' }), t[`sample_${name}`])));
  showVoice();
}

/** For someone who cannot read the list: whatever they say, Gemini hears which language it is. */
async function guessLanguage() {
  const button = $('guess');
  const show = (state) => { button.dataset.state = state; button.setAttribute('aria-pressed', String(state === 'listening')); };
  if (recorder.active) return finishGuess();
  speaker.stop();
  speaker.unlock();
  try {
    await recorder.start((level) => button.style.setProperty('--level', level.toFixed(2)), finishGuess);
    show('listening');
  } catch {
    notice(t.errors.mic);
  }
  async function finishGuess() {
    if (!recorder.active) return;
    const audio = await recorder.stop();
    show('');
    if (!audio) return notice(t.errors.quiet);
    show('thinking');
    try {
      const heard = await post('/api/hello', { audio });
      if (!heard.lang) return notice(t.no_language);
      await setLanguage(heard.lang);
      speaker.say([{ text: heard.reply, signature: heard.signature }], lang);
    } catch (error) {
      explain(error);
    } finally {
      show('');
    }
  }
}

function showVoice() {
  $('voice').textContent = speaker.on ? t.mute : t.unmute;
  $('voice').setAttribute('aria-pressed', String(speaker.on));
}

let noticeTimer;
function notice(message) {
  $('notice').textContent = message;
  speaker.tell(message, lang);
  $('notice').hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 7000);
}

const explain = (error) => {
  if (!(error instanceof ApiError)) console.error(error);
  notice(t.errors[error?.code === 'gemini_failed' ? 'busy' : error?.code] ?? t.errors.other);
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
  form.inkRun++;
  form = blank();
  screen('start');
}

// Step 1: get a picture of the form, and cover what should not be sent

async function addFiles(files) {
  const mine = form;
  try {
    for (const file of files) {
      for (const { canvas, photo } of await openFile(file, MAX_PAGES - form.pages.length)) {
        if (mine !== form) return;
        const corners = photo ? cornersOf(canvas) : null;
        form.pages.push({ photo: canvas, corners, original: corners ? layFlat(canvas, corners) : canvas, fresh: !!corners });
        form.sample = null;
      }
    }
  } catch (error) {
    explain(error);
  }
  if (form.pages.length) showCover();
}

async function openSample(name) {
  try {
    const response = await fetch(`/forms/${name === 'photo' ? 'bank-photo' : name}.jpg`);
    if (!response.ok) throw new ApiError('other');
    form = blank();
    await addFiles([await response.blob()]);
    form.sample = name === 'photo' ? null : name;
  } catch (error) {
    explain(error);
  }
}

function showCover() {
  screen('cover');
  const found = form.pages.some((page) => page.fresh);
  $('cover-pages').replaceChildren(...form.pages.map(coverSheet));
  coverButtons();
  speaker.tell(`${found ? `${t.flat} ` : ''}${t.cover_title} ${t.cover}`, lang);
}

const coverButtons = () => {
  $('undo').disabled = form.strokes.length === 0;
  $('add-page').disabled = form.pages.length >= MAX_PAGES;
  $('read').disabled = form.pages.some((page) => page.editing);
};

/** One page on the cover screen, with its own two tools, since each photo is crooked in its own way. */
function coverSheet(page, index) {
  const redo = () => holder.replaceWith(coverSheet(page, index));
  const forget = () => { form.strokes = form.strokes.filter((s) => s.page !== index); };
  const sheet = el('div', { className: 'sheet' });
  const tools = el('div', { className: 'tools' });
  const holder = el('div', { className: 'holder' }, sheet, tools);

  if (page.editing) {
    const done = el('button', { className: 'primary', onclick: () => {
      page.original = layFlat(page.photo, page.corners);
      page.editing = false;
      forget();
      redo();
      coverButtons();
    } }, t.edges_done);
    sheet.append(cornerEditor(page));
    tools.append(el('p', {}, t.edges_help), done);
    return holder;
  }

  page.cover = el('canvas', { width: page.original.width, height: page.original.height, ariaLabel: t.cover });
  paintCover(page, index);
  drawToCover(page, index);
  tools.append(
    el('button', { className: 'quiet', onclick: () => {
      const { width: w, height: h } = page.photo;
      page.corners ??= [[w * 0.05, h * 0.05], [w * 0.95, h * 0.05], [w * 0.95, h * 0.95], [w * 0.05, h * 0.95]];
      page.editing = true;
      form.sample = null;
      redo();
      coverButtons();
    } }, t.edges),
    el('button', { className: 'quiet', onclick: () => {
      page.original = turned(page.original, 'right');
      form.sample = null;
      forget();
      redo();
      coverButtons();
    } }, t.turn_page),
  );
  if (page.fresh) {
    // Show the photo with the page marked in it for a moment, so that the flat page is understood to be the same one.
    page.fresh = false;
    const before = el('div', { className: 'before' }, page.photo, outline(page));
    sheet.append(before);
    setTimeout(() => { before.replaceWith(page.cover); page.cover.classList.add('laid'); }, 1300);
  } else sheet.append(page.cover);
  return holder;
}

const svg = (tag, attributes) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
};

function outline(page) {
  const box = svg('svg', { class: 'outline', viewBox: `0 0 ${page.photo.width} ${page.photo.height}`, 'aria-hidden': 'true' });
  box.append(svg('polygon', { points: page.corners.map((p) => p.join(',')).join(' '), pathLength: 1 }));
  return box;
}

/** The photo with a dot on each corner of the page. The dots can be dragged, or moved with the arrow keys. */
function cornerEditor(page) {
  const { width: w, height: h } = page.photo;
  const lines = outline(page);
  const box = el('div', { className: 'before' }, page.photo, lines);
  page.corners = page.corners.map((p) => [...p]);
  const dots = page.corners.map((corner, i) => {
    const dot = el('button', { className: 'dot', ariaLabel: `${t.edges} ${i + 1}` });
    const move = (x, y) => {
      corner[0] = Math.min(w - 1, Math.max(0, x));
      corner[1] = Math.min(h - 1, Math.max(0, y));
      dot.style.left = `${(corner[0] / w) * 100}%`;
      dot.style.top = `${(corner[1] / h) * 100}%`;
      lines.firstChild.setAttribute('points', page.corners.map((p) => p.join(',')).join(' '));
    };
    dot.addEventListener('pointerdown', (e) => { dot.setPointerCapture(e.pointerId); e.preventDefault(); });
    dot.addEventListener('pointermove', (e) => {
      if (!dot.hasPointerCapture(e.pointerId)) return;
      const frame = box.getBoundingClientRect();
      move(((e.clientX - frame.left) / frame.width) * w, ((e.clientY - frame.top) / frame.height) * h);
    });
    dot.addEventListener('keydown', (e) => {
      const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!way) return;
      e.preventDefault();
      move(corner[0] + way[0] * w * 0.005, corner[1] + way[1] * w * 0.005);
    });
    move(...corner);
    return dot;
  });
  box.append(...dots);
  return box;
}

function drawToCover(page, index) {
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
  const end = () => { stroke = null; coverButtons(); };
  page.cover.addEventListener('pointerup', end);
  page.cover.addEventListener('pointercancel', end);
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

// Step 2: Gemini reads the form, and each place to write appears as it is found

async function readForm() {
  speaker.stop();
  speaker.unlock();
  const mine = form;
  const run = ++form.run;
  const here = () => mine === form && run === form.run;
  Object.assign(form, { fields: [], values: new Map(), skipped: new Set(), current: null, title: '', purpose: null, carry: [], note: null, unsent: null, review: null, reading: true, started: false, shown: false });
  let finishReading;
  form.readDone = new Promise((done) => { finishReading = done; });
  const pen = loadPen('A');
  screen('fill');
  $('pages').replaceChildren(...form.pages.map(deskSheet));
  zoom(1);
  showDesk();
  let problem = null;
  try {
    for (const [index, page] of form.pages.entries()) {
      for (let turns = 0; ; turns++) {
        const turn = await readPage(page, turns < 2, here, (event) => {
          if (event.type === 'form') {
            form.title ||= event.title;
            form.purpose ??= { text: event.purpose, signature: event.signature, shared: !!form.sample };
            speaker.prepare(form.purpose);
            if (!form.started) showDesk();
          } else if (event.type === 'field') {
            addField(event, index);
            pen.then(() => { if (here()) keepAsking(); });
          } else if (event.type === 'done') form.carry.push(...event.carry);
        });
        if (!here()) return;
        if (!turn) break;
        page.original = turned(page.original, turn);
        page.cover = turned(page.cover, turn);
        const old = page.sheet;
        old.replaceWith(deskSheet(page));
      }
    }
    await pen;
  } catch (error) {
    if (!here()) return;
    problem = error;
  }
  if (!here()) return;
  form.reading = false;
  finishReading();
  if (problem) explain(problem);
  if (problem && !form.fields.some(isOpen)) showCoverAgain();
  else keepAsking();
}

/** Makes the page on the desk: the picture that the ink is drawn on, and the marks above it. */
function deskSheet(page) {
  const { width, height } = page.original;
  page.canvas = el('canvas', { width, height });
  const ctx = page.canvas.getContext('2d');
  ctx.drawImage(page.original, 0, 0);
  const pixels = ctx.getImageData(0, 0, width, height);
  page.grey = (x, y) => {
    const i = (Math.round(y) * width + Math.round(x)) * 4;
    return (pixels.data[i] * 3 + pixels.data[i + 1] * 6 + pixels.data[i + 2]) / 10;
  };
  page.sheet = el('div', { className: 'sheet' }, page.canvas);
  return page.sheet;
}

/** Reads one page. Gives back how it has to be turned first, when it lies on its side. */
async function readPage(page, mayTurn, here, onEvent) {
  let turn = null;
  const take = (event) => {
    if (!here()) return;
    if (event.type === 'turn') turn = event.turn;
    else onEvent(event);
  };
  if (form.sample && form.strokes.length === 0) {
    try {
      await postStream(`/api/read?${new URLSearchParams({ sample: form.sample, lang })}`, undefined, take);
      return null;
    } catch (error) {
      if (form.fields.length || !here()) throw error;
      // Nothing was kept for this sample and nothing came. It is read like any other form.
    }
  }
  await postStream('/api/read', { lang, image: await jpegOf(page.cover), may_turn: mayTurn }, take);
  return turn;
}

/** Asks the first question as soon as its blank is found, while the rest of the page is still being read. */
function keepAsking() {
  const next = form.current ? null : nextOpen();
  if (next && !form.busy) {
    form.started = true;
    ask(next, { first: true });
  } else if (!form.reading && !form.current) ask(null);
  else if (form.current && !form.busy) showCount();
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
  added.spot = el('button', { className: 'spot', ariaLabel: field.label, onclick: () => { if (form.started && !form.busy && isOpen(added)) ask(added); } });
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

function markSpots() {
  for (const f of form.fields) {
    f.spot.className = ['spot', form.values.has(f.id) && 'done', f.private && 'locked', !isOpen(f) && 'hand',
      form.current === f && 'current'].filter(Boolean).join(' ');
  }
}

/** Draws every answer at once, except those a pen is about to write. */
function repaint(except = []) {
  form.inkRun++;
  for (const page of form.pages) {
    const ctx = page.canvas.getContext('2d');
    ctx.drawImage(page.original, 0, 0);
    for (const f of form.fields) if (f.page === page && form.values.has(f.id) && !except.includes(f.id)) write(ctx, f, form.values.get(f.id), page.canvas.height);
  }
}

const calm = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const NIB = '<svg aria-hidden="true" viewBox="0 0 60 60"><path d="M2 58l6-17L44 5a6 6 0 0 1 8 0l3 3a6 6 0 0 1 0 8L19 52z" fill="#1c2230"/><path d="M2 58l6-17 11 11z" fill="#1b3a9c"/></svg>';

/** Writes answers one after the other, the way a hand with a pen would. Any other drawing in between finishes it at once. */
async function inkIn(ids, { longest = 900 } = {}) {
  if (calm()) return repaint();
  repaint(ids);
  const run = form.inkRun;
  const mine = form;
  const nib = el('i', { className: 'nib', icon: NIB });
  for (const id of ids) {
    const field = fieldById(id);
    const value = form.values.get(id);
    if (!field || value === undefined) continue;
    const { canvas, sheet } = field.page;
    const ctx = canvas.getContext('2d');
    const ink = planInk(ctx, field, value, canvas.height);
    const time = Math.min(longest, 160 + [...value].length * 38);
    sheet.append(nib);
    const started = performance.now();
    for (let from = 0; from < 1;) {
      const now = await new Promise(requestAnimationFrame);
      if (mine !== form || run !== form.inkRun) { nib.remove(); return; }
      const to = Math.min(1, Math.max(from, (now - started) / time));
      const tip = writeOn(ctx, ink, from, to);
      if (tip) Object.assign(nib.style, { left: `${(tip.x / canvas.width) * 100}%`, top: `${(tip.y / canvas.height) * 100}%` });
      from = to;
    }
  }
  nib.remove();
}

/** The whole form again, from empty to full, in a few seconds. */
async function replay() {
  const ids = form.fields.filter((f) => form.values.has(f.id)).map((f) => f.id);
  zoom(1);
  $('pages').scrollTo({ top: 0, behavior: 'smooth' });
  await inkIn(ids, { longest: Math.max(120, 4200 / Math.max(1, ids.length)) });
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

/** Steps back, so that the person sees the ink land on the page, and then goes on. */
async function showInk(ids, next) {
  const mine = form;
  zoom(1);
  const first = fieldById(ids[0]);
  repaint(ids);
  await new Promise((go) => { setTimeout(go, 360); });
  if (mine !== form) return;
  $('pages').scrollTo({ top: Math.max(0, first.page.sheet.offsetTop + first.spot.offsetTop - 60), left: 0, behavior: 'smooth' });
  await inkIn(ids);
  setTimeout(next, 700);
}

const questionOf = (field) => ({ text: field.question, signature: field.signatures.question, shared: !!form.sample });

async function ask(field, { speakNote = false, first = false } = {}) {
  recorder.cancel();
  form.current = field;
  form.typing = false;
  form.unsent = null;
  const note = speakNote ? form.note : null;
  markSpots();
  showDesk();
  const landing = note?.ids.length ? note.ids : null;
  if (!field) {
    zoom(1);
    if (landing) await showInk(landing, () => {});
    if (form.current) return;
    finished(note);
    return;
  }
  if (landing) showInk(landing, () => { if (form.current === field) bringIntoView(field); });
  else bringIntoView(field);
  $('live').textContent = field.question;
  const mine = form;
  const saying = speaker.say([first && form.purpose, note?.spoken, questionOf(field)], lang);
  speaker.prepare(questionOf(nextOpen(field) ?? field));
  const heard = await saying;
  // In a conversation nobody presses a button between sentences. The first tap on the microphone starts one.
  if (heard && mine === form && form.current === field && form.handsFree && !field.private && !form.busy && !form.typing && !recorder.active) listen();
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
  form.unsent = null;
  showDesk();
  try {
    // One sentence can answer blanks further down, so give the reading a moment to get there.
    await Promise.race([form.readDone, new Promise((go) => { setTimeout(go, 5000); })]);
    if (mine !== form) return;
    const result = await post('/api/answer', answerRequest(form.fields, form.values, field.id, lang, said));
    await loadPen(result.writes.map((w) => w.value).join(''));
    if (mine !== form) return;
    form.busy = false;
    // When something did not fit, the sentence may claim more than was written, so the question is asked again instead.
    const spoken = result.rejected.length ? null : { text: result.reply, signature: result.signature };
    for (const { id, value } of result.writes) setValue(fieldById(id), value);
    form.note = result.writes.length || spoken ? { ...result, spoken, ids: result.writes.map((w) => w.id) } : null;
    if (result.intent === 'skip') form.skipped.add(field.id);
    const moveOn = result.intent === 'skip' || form.values.has(field.id) && result.writes.length > 0;
    if (moveOn) return ask(nextOpen(field), { speakNote: true });
    if (result.writes.length) inkIn(form.note.ids);
    markSpots();
    showDesk();
    if (result.rejected.length) notice(t.misfit);
    else if (await speaker.say([spoken], lang) && mine === form && form.current === field && form.handsFree && !form.typing && !recorder.active) listen();
  } catch (error) {
    if (mine !== form) return;
    form.busy = false;
    // When Gemini cannot be reached, typed words can still go on the form as they are.
    if (said.text) Object.assign(form, { typing: true, unsent: said.text });
    showDesk();
    explain(error);
  }
}

function writeAsTyped() {
  const field = form.current;
  setValue(field, field.cells ? form.unsent.replace(/[\s/-]/g, '').slice(0, field.cells) : form.unsent);
  form.note = null;
  loadPen(form.unsent).then(() => { repaint(); ask(nextOpen(field)); });
}

async function listen() {
  const mine = form;
  try {
    await recorder.start((level) => document.querySelector('.mic')?.style.setProperty('--level', level.toFixed(2)), heardEnough);
    if (mine !== form) return recorder.cancel();
    form.handsFree = true;
    showDesk();
  } catch {
    form.handsFree = false;
    notice(t.errors.mic);
  }
}

async function heardEnough() {
  if (!recorder.active) return;
  const audio = await recorder.stop();
  if (audio) {
    form.silences = 0;
    return tell({ audio });
  }
  showDesk();
  // Someone who stays silent twice has put the phone down, or would rather tap.
  if (++form.silences >= 2) form.handsFree = false;
  else notice(t.errors.quiet);
}

function toggleMic() {
  if (recorder.active) return heardEnough();
  form.silences = 0;
  speaker.stop();
  return listen();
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
  speaker.stop();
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
  if (form.reading && !form.current) {
    desk.replaceChildren(el('h2', { dir: 'auto' }, form.title || t.reading), ...(form.purpose ? [el('p', { lang, dir: 'auto' }, form.purpose.text)] : []),
      el('p', { className: 'working', id: 'found' }, `${form.fields.length} ${t.found}`));
    return;
  }
  const field = form.current;
  if (!field) return showReady(desk);
  const open = form.fields.filter(isOpen);
  const settled = open.filter((f) => form.values.has(f.id) || form.skipped.has(f.id)).length;
  const bar = el('i');
  bar.style.transform = `scaleX(${settled / open.length})`;
  const hearAgain = el('button', { className: 'quiet', icon: MORE, onclick: () => { recorder.cancel(); showDesk(); speaker.say([questionOf(field), { text: field.help, signature: field.signatures.help, shared: !!form.sample }], lang); } }, t.listen);
  desk.replaceChildren(
    el('div', { className: 'progress' }, el('span', { id: 'count' }, countOf(field)), hearAgain),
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

const countOf = (field) => {
  const open = form.fields.filter(isOpen);
  return `${open.indexOf(field) + 1} / ${open.length}${form.reading ? '…' : ''}`;
};
const showCount = () => { const count = $('count'); if (count && form.current) count.textContent = countOf(form.current); };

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
    form.unsent && el('button', { className: 'secondary', onclick: writeAsTyped }, t.as_typed),
    !recording && (form.typing ? typeBox(field)
      : el('button', { className: 'secondary', onclick: () => { form.typing = true; form.handsFree = false; speaker.stop(); showDesk(); document.querySelector('.entry input').focus(); } }, t.type)),
  ].filter(Boolean);
}

function typeBox(field) {
  return el('form', { className: 'entry', onsubmit: submitTyped },
    el('input', {
      name: 'answer', autocomplete: 'off', ariaLabel: field.label, placeholder: t.type_here, maxLength: field.private && field.cells ? field.cells : 300,
      inputMode: field.kind === 'number' ? 'numeric' : 'text', value: field.private ? form.values.get(field.id) ?? '' : form.unsent ?? '',
    }),
    el('button', { className: 'primary' }, t.write));
}

// Step 4: the finished form

/** All questions are asked. The form fills itself in once more, and is then checked. */
async function finished(note) {
  const mine = form;
  checkForm();
  if (note?.spoken) await speaker.say([note.spoken], lang);
  if (mine !== form || form.current) return;
  if (!form.shown && form.values.size > 2) {
    form.shown = true;
    if (!form.review?.doubts?.length) speaker.tell(t.done_title, lang);
    await replay();
  }
}

/** Has Gemini look over the answers as a clerk would. Locked boxes are not part of it, like everywhere else. */
async function checkForm() {
  const mine = form;
  const { fields } = answerRequest(form.fields, form.values, null, lang, {});
  const key = JSON.stringify(fields.map((f) => f.value));
  if (form.review?.key === key || !fields.some((f) => f.value)) return;
  const review = form.review = { key, state: 'working' };
  showDesk();
  try {
    Object.assign(review, await post('/api/review', { lang, fields }), { state: 'done' });
  } catch {
    review.state = 'none'; // The form is ready without it, so this is not worth an alarm.
  }
  if (mine !== form || form.review !== review || form.current) return;
  showDesk();
  if (review.doubts?.length) speaker.say(review.doubts.map((d) => ({ text: d.say, signature: d.signature })), lang);
}

function reviewLines() {
  const { review } = form;
  if (!review || review.state === 'none') return [];
  if (review.state === 'working') return [el('p', { className: 'working small', role: 'status' }, t.checking)];
  const doubts = review.doubts.filter((d) => fieldById(d.id));
  return [
    review.read_back && el('button', { className: 'secondary', icon: MORE, onclick: () => speaker.say([{ text: review.read_back, signature: review.signature }], lang) }, t.read_all),
    ...(doubts.length ? [
      el('h3', { className: 'doubt' }, t.doubts),
      el('ul', { className: 'todo' }, ...doubts.map((d) => el('li', {},
        el('p', { lang, dir: 'auto' }, d.say),
        el('button', { className: 'quiet', onclick: () => { form.note = null; ask(fieldById(d.id)); } }, `${t.change}: ${fieldById(d.id).label}`)))),
    ] : [el('p', { className: 'fine' }, t.no_doubts)]),
  ];
}

function showReady(desk) {
  const empty = form.fields.filter((f) => isOpen(f) && !form.values.has(f.id));
  const byHand = form.fields.filter((f) => !isOpen(f));
  const hear = (f) => f.help && el('button', { className: 'quiet', icon: MORE, onclick: () => speaker.say([{ text: f.help, signature: f.signatures.help, shared: !!form.sample }], lang) }, t.listen);
  desk.replaceChildren(...[
    el('h2', {}, t.done_title),
    el('p', {}, t.done),
    el('div', { className: 'row' },
      el('button', { className: 'primary', onclick: () => save(false) }, t.pdf),
      navigator.canShare && el('button', { className: 'secondary', onclick: () => save(true) }, t.share)),
    ...reviewLines(),
    empty.length > 0 && el('h3', {}, t.blank),
    empty.length > 0 && el('div', { className: 'options' }, ...empty.map((f) => el('button', { dir: 'auto', onclick: () => { form.skipped.delete(f.id); form.note = null; ask(f); } }, f.label))),
    byHand.length > 0 && el('h3', {}, t.by_hand),
    byHand.length > 0 && el('ul', { className: 'todo' }, ...byHand.map((f) => el('li', {}, el('strong', {}, t[f.kind]),
      el('span', { className: 'printed', dir: 'auto' }, f.label), f.kind !== 'office' && el('p', { className: 'help', lang, dir: 'auto' }, f.help), f.kind !== 'office' && hear(f)))),
    form.carry.length > 0 && el('h3', {}, t.carry),
    form.carry.length > 0 && el('ul', { className: 'todo', lang }, ...form.carry.map((c) => el('li', { dir: 'auto' }, c))),
    el('div', { className: 'links' },
      form.values.size > 0 && el('button', { className: 'quiet', onclick: replay }, t.replay),
      el('button', { className: 'quiet', onclick: startOver }, t.start_over)),
  ].filter(Boolean));
}

async function save(share) {
  try {
    repaint(); // in case the pen is still writing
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

$('languages').append(...LANGUAGES.map(([code, name]) => el('button', { value: code, lang: code, role: 'radio', onclick: async () => { await setLanguage(code); speaker.tell(t.tagline, code); } }, name)));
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
$('undo').onclick = () => { const last = form.strokes.pop(); if (last) paintCover(form.pages[last.page], last.page); coverButtons(); };
$('guess').onclick = guessLanguage;
$('read').onclick = readForm;
$('home').onclick = startOver;
$('voice').onclick = () => { speaker.toggle(); showVoice(); };
addEventListener('beforeunload', (e) => { if (form.values.size) e.preventDefault(); });

const preferred = navigator.languages.map((l) => l.slice(0, 2)).find((l) => LANGUAGES.some(([c]) => c === l));
await setLanguage(preferred ?? 'en');
