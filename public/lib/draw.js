// Where ink goes on the page. Everything here works in pixels of the page picture.

/** @typedef {{ x: number, y: number, w: number, h: number }} Rect */

const INK = '#1b3a9c';
const TYPEFACE = '"Courier Prime", Anek, monospace';
/** What the page has to load before this text can be drawn. @param {string} text */
export const loadPen = (text) => Promise.all(['"Courier Prime"', 'Anek'].map((face) => document.fonts.load(`700 20px ${face}`, text)));

/** @param {number[]} box ymin, xmin, ymax, xmax on a 0-1000 scale @param {number} W @param {number} H @returns {Rect} */
export const toPixels = ([y0, x0, y1, x1], W, H) => ({ x: (x0 / 1000) * W, y: (y0 / 1000) * H, w: ((x1 - x0) / 1000) * W, h: ((y1 - y0) / 1000) * H });

/**
 * Breaks a value into lines that fit the space, at the largest size that looks handwritten rather than shouted.
 * @param {(text: string, size: number) => number} measure @param {string} value @param {number} w @param {number} h @param {number} pageH
 */
export function layoutText(measure, value, w, h, pageH) {
  const largest = Math.min(h * 0.8, pageH * 0.0165);
  const smallest = Math.max(pageH * 0.0075, 5);
  for (let size = Math.max(largest, smallest); ; size *= 0.93) {
    const last = size <= smallest;
    const lines = [''];
    for (const word of value.split(' ')) {
      const longer = lines[lines.length - 1] ? `${lines[lines.length - 1]} ${word}` : word;
      if (measure(longer, size) <= w || !lines[lines.length - 1]) lines[lines.length - 1] = longer;
      else lines.push(word);
    }
    const fits = lines.length * size * 1.4 <= Math.max(h, size * 1.4) && lines.every((line) => measure(line, size) <= w);
    if (fits || last) return { size, lines };
  }
}

/**
 * Moves the bottom of a box up or down onto a ruled line when there is one close by, so that words sit on the line.
 * @param {(x: number, y: number) => number} grey brightness 0-255 @param {Rect} r @param {number} pageH @returns {Rect}
 */
export function snapToLine(grey, r, pageH) {
  const reach = Math.round(pageH * 0.008);
  const bottom = Math.round(r.y + r.h);
  const step = Math.max(1, Math.floor(r.w / 60));
  let best = null, bestShare = 0.7;
  for (let y = Math.max(0, bottom - reach); y <= Math.min(pageH - 1, bottom + reach); y++) {
    let dark = 0, seen = 0;
    for (let x = Math.round(r.x + r.w * 0.05); x < r.x + r.w * 0.95; x += step) {
      seen++;
      const paper = Math.max(grey(x, Math.max(0, y - reach)), grey(x, Math.min(pageH - 1, y + reach)));
      if (grey(x, y) < paper - 35) dark++;
    }
    if (seen && dark / seen > bestShare) { best = y; bestShare = dark / seen; }
  }
  return best === null || best - r.y < 4 ? r : { ...r, h: best - 1 - r.y };
}

/**
 * One letter to a box. Eight boxes hold a date without its slashes, and a letter keeps its vowel signs.
 * @param {{ kind: string, cells: number }} field @param {string} value
 */
export function cellLetters(field, value) {
  const text = field.kind === 'date' && field.cells < 10 ? value.replaceAll('/', '') : value.toUpperCase();
  return [...new Intl.Segmenter().segment(text)].map((s) => s.segment).slice(0, field.cells);
}

/**
 * @typedef {{ x: number, y: number, w: number, h: number, back: boolean }} Stretch one line of writing; back: written right to left
 * @typedef {{ stretches: Stretch[], paint: () => void }} Ink
 */

/**
 * Works out how one answer is written on the page, without writing it yet.
 * @param {CanvasRenderingContext2D} ctx
 * @param {{ kind: string, cells: number, rect: Rect, options: { label: string, rect: Rect }[] }} field
 * @param {string} value @param {number} pageH @returns {Ink}
 */
export function planInk(ctx, field, value, pageH) {
  const { rect } = field;
  const back = /[\u0590-\u08ff]/.test(value);
  const pen = (/** @type {() => void} */ draw) => () => {
    ctx.save();
    ctx.fillStyle = ctx.strokeStyle = INK;
    draw();
    ctx.restore();
  };
  if (field.kind === 'choice') {
    const option = field.options.find((o) => o.label === value);
    if (!option) return { stretches: [], paint() {} };
    const s = Math.max(Math.min(option.rect.w, option.rect.h), pageH * 0.01);
    return {
      stretches: [{ x: option.rect.x - s * 0.3, y: option.rect.y - s, w: s * 1.9, h: s * 3, back: false }],
      paint: pen(() => tick(ctx, option.rect, pageH)),
    };
  }
  if (field.cells) {
    const cell = rect.w / field.cells;
    const size = Math.min(rect.h * 0.85, cell * 1.15);
    const letters = cellLetters(field, value);
    return {
      stretches: [{ x: rect.x, y: rect.y - size * 0.3, w: cell * letters.length, h: rect.h + size * 0.6, back: false }],
      paint: pen(() => {
        ctx.font = `700 ${size}px ${TYPEFACE}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        letters.forEach((c, i) => ctx.fillText(c, rect.x + cell * (i + 0.5), rect.y + rect.h * 0.54));
      }),
    };
  }
  const font = (/** @type {number} */ size) => `700 ${size}px ${TYPEFACE}`;
  const pad = Math.min(rect.w * 0.02, pageH * 0.004);
  const measure = (/** @type {string} */ t, /** @type {number} */ s) => { ctx.font = font(s); return ctx.measureText(t).width; };
  ctx.save();
  const { size, lines } = layoutText(measure, value, rect.w - pad * 2, rect.h, pageH);
  const widths = lines.map((line) => measure(line, size));
  ctx.restore();
  // One line sits on the rule at the bottom; an address starts at the top of its space.
  const first = lines.length === 1 && rect.h < size * 2.6 ? rect.y + rect.h - size * 0.28 : rect.y + size * 1.1;
  const start = (/** @type {number} */ i) => (back ? rect.x + rect.w - pad - widths[i] : rect.x + pad);
  return {
    stretches: lines.map((_, i) => ({ x: start(i) - size * 0.15, y: first + i * size * 1.4 - size * 1.1, w: widths[i] + size * 0.3, h: size * 1.7, back })),
    paint: pen(() => {
      ctx.font = font(size);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      lines.forEach((line, i) => ctx.fillText(line, start(i), first + i * size * 1.4));
    }),
  };
}

/** Writes one answer at once. @param {CanvasRenderingContext2D} ctx @param {any} field @param {string} value @param {number} pageH */
export const write = (ctx, field, value, pageH) => planInk(ctx, field, value, pageH).paint();

/**
 * Shows the ink between two moments of the writing, and says where the pen is. The slices begin and end on whole pixels, so
 * that no seam is left between them.
 * @param {CanvasRenderingContext2D} ctx @param {Ink} ink @param {number} from 0 to 1 @param {number} to 0 to 1
 */
export function writeOn(ctx, { stretches, paint }, from, to) {
  const all = stretches.reduce((sum, s) => sum + s.w, 0);
  let passed = 0, tip = null;
  for (const s of stretches) {
    const a = Math.max(0, from * all - passed), b = Math.min(s.w, to * all - passed);
    passed += s.w;
    if (b <= a) continue;
    const left = Math.round(s.back ? s.x + s.w - b : s.x + a), right = Math.round(s.back ? s.x + s.w - a : s.x + b);
    tip = { x: s.back ? left : right, y: s.y + s.h * 0.72 };
    if (right <= left) continue;
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, Math.floor(s.y), right - left, Math.ceil(s.h) + 1);
    ctx.clip();
    paint();
    ctx.restore();
  }
  return tip;
}

/** @param {CanvasRenderingContext2D} ctx @param {Rect} r @param {number} pageH */
function tick(ctx, r, pageH) {
  const s = Math.max(Math.min(r.w, r.h), pageH * 0.01);
  const x = r.x + Math.min(r.w, s * 1.2) / 2 - s / 2, y = r.y + r.h / 2 - s / 2;
  ctx.lineWidth = s * 0.16;
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(x + s * 0.12, y + s * 0.52);
  ctx.lineTo(x + s * 0.4, y + s * 0.84);
  ctx.lineTo(x + s * 1.05, y - s * 0.08);
  ctx.stroke();
}
