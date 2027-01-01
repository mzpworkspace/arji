// Where ink goes on the page. Everything here works in pixels of the page picture.

/** @typedef {{ x: number, y: number, w: number, h: number }} Rect */

const INK = '#1b3a9c';
const TYPEFACE = '"Courier Prime", "Anek Devanagari", "Anek Gujarati", "Noto Sans", monospace';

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
 * Writes one answer on the page.
 * @param {CanvasRenderingContext2D} ctx
 * @param {{ kind: string, cells: number, rect: Rect, options: { label: string, rect: Rect }[] }} field
 * @param {string} value @param {number} pageH
 */
export function write(ctx, field, value, pageH) {
  ctx.save();
  ctx.fillStyle = ctx.strokeStyle = INK;
  const { rect } = field;
  if (field.kind === 'choice') {
    const option = field.options.find((o) => o.label === value);
    if (option) tick(ctx, option.rect, pageH);
  } else if (field.cells) {
    const cell = rect.w / field.cells;
    const size = Math.min(rect.h * 0.85, cell * 1.15);
    ctx.font = `700 ${size}px ${TYPEFACE}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    cellLetters(field, value).forEach((c, i) => ctx.fillText(c, rect.x + cell * (i + 0.5), rect.y + rect.h * 0.54));
  } else {
    const font = (/** @type {number} */ size) => `700 ${size}px ${TYPEFACE}`;
    const pad = Math.min(rect.w * 0.02, pageH * 0.004);
    const { size, lines } = layoutText((t, s) => { ctx.font = font(s); return ctx.measureText(t).width; }, value, rect.w - pad * 2, rect.h, pageH);
    ctx.font = font(size);
    ctx.textBaseline = 'alphabetic';
    // One line sits on the rule at the bottom; an address starts at the top of its space.
    const first = lines.length === 1 && rect.h < size * 2.6 ? rect.y + rect.h - size * 0.28 : rect.y + size * 1.1;
    lines.forEach((line, i) => ctx.fillText(line, rect.x + pad, first + i * size * 1.4));
  }
  ctx.restore();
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
