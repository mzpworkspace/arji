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
  const largest = Math.min(h * 0.8, pageH * 0.0205);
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

/** @typedef {(x: number, y: number) => number} Grey brightness 0-255 */

/**
 * Moves the bottom of a box up or down onto a ruled line when there is one close by, so that words sit on the line.
 * `sure` says whether a line was found.
 * A line is darker than the paper just above and just below it, along most of its length.
 * @param {Grey} grey @param {Rect} r @param {number} pageH @returns {Rect & { sure: boolean }}
 */
export function snapToLine(grey, r, pageH) {
  const reach = Math.round(pageH * 0.013), apart = Math.max(3, Math.round(pageH * 0.0025));
  const bottom = Math.round(r.y + r.h);
  const step = Math.max(1, Math.floor(r.w / 80));
  let best = null, bestScore = 0;
  for (let y = Math.max(apart, bottom - reach); y <= Math.min(pageH - 1 - apart, bottom + reach); y++) {
    let dark = 0, seen = 0, depth = 0;
    for (let x = Math.round(r.x + r.w * 0.05); x < r.x + r.w * 0.95; x += step) {
      seen++;
      // Paper photographed at a slight angle: the line may be a pixel or two higher at one end.
      const here = Math.min(grey(x, y - 1), grey(x, y), grey(x, y + 1));
      const drop = Math.min(grey(x, y - apart), grey(x, y + apart)) - here;
      if (drop > 14) { dark++; depth += Math.min(drop, 90) + (here === grey(x, y) ? 1 : 0); }
    }
    const score = seen && dark / seen > 0.6 ? depth / seen : 0;
    if (score > bestScore) { best = y; bestScore = score; }
  }
  const line = best ?? bottom;
  // The place to write is often marked as thin as the line itself. Words need room above it.
  const top = Math.max(0, Math.min(r.y, line - 1 - pageH * 0.0215));
  return { ...r, y: top, h: line - 1 - top, sure: best !== null };
}

/**
 * Finds the upright lines of a row of letter boxes, and with them how many boxes there are and where the row begins and ends.
 * Gives back what it was given when the lines are not clear.
 * @param {Grey} grey @param {Rect} r @param {number} cells @param {number} pageW @param {number} pageH @returns {{ rect: Rect, cells: number, sure: boolean }}
 */
export function snapCells(grey, r, cells, pageW, pageH) {
  const pitch = r.w / cells;
  const from = Math.max(2, Math.round(r.x - pitch * 0.8)), to = Math.min(pageW - 3, Math.round(r.x + r.w + pitch * 0.8));
  /** How dark a column is against the paper beside it. */
  const dark = new Float32Array(to - from + 1);
  const rows = [0.25, 0.35, 0.45, 0.55, 0.65, 0.75].map((share) => Math.min(pageH - 1, Math.round(r.y + r.h * share)));
  for (let x = from; x <= to; x++) {
    const drops = rows.map((y) => Math.min(grey(Math.max(0, x - 3), y), grey(Math.min(pageW - 1, x + 3), y)) - grey(x, y)).sort((p, q) => p - q);
    dark[x - from] = Math.max(0, drops[2]);
  }
  /** The darkest column within two pixels. @param {number} x */
  const near = (x) => { let most = 0; for (let d = -2; d <= 2; d++) most = Math.max(most, dark[Math.round(x) - from + d] ?? 0); return most; };
  let best = null, bestScore = 0;
  for (let n = Math.max(2, cells - 3); n <= cells + 3; n++) {
    for (let x0 = from + 2; x0 <= Math.min(to, r.x + pitch * 0.8); x0++) {
      if (near(x0) < 10) continue;
      for (let p = pitch * 0.78; p <= pitch * 1.28; p += 0.12) {
        const end = x0 + n * p;
        if (end > to || Math.abs(end - r.x - r.w) > pitch * 0.8) continue;
        let found = 0, sum = 0;
        for (let i = 0; i <= n; i++) { const d = near(x0 + i * p); if (d >= 10) found++; sum += Math.min(d, 60) - (dark[Math.round(x0 + i * p) - from] ?? 0) * -0.3; }
        if (found < (n + 1) * 0.9) continue;
        // A line just outside means that a box was left out.
        const more = (near(x0 - p) >= 10 ? 1 : 0) + (near(end + p) >= 10 ? 1 : 0);
        const score = (sum / (n + 1)) * (found / (n + 1)) - more * 12;
        if (score > bestScore) { bestScore = score; best = { x: x0, w: n * p, n }; }
      }
    }
  }
  return best ? { rect: { ...r, x: best.x, w: best.w }, cells: best.n, sure: true } : { rect: r, cells, sure: false };
}

/** The options ticked in a value such as "Passbook; ATM card". @param {string} value */
export const chosenOf = (value) => value.split('; ');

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
    const chosen = field.options.filter((o) => chosenOf(value).includes(o.label) || o.label === value).map((o) => o.rect);
    return {
      stretches: chosen.map((r) => { const s = Math.max(Math.min(r.w, r.h), pageH * 0.01); return { x: r.x - s * 0.3, y: r.y - s, w: s * 1.9, h: s * 3, back: false }; }),
      paint: pen(() => { for (const r of chosen) tick(ctx, r, pageH); }),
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
  const first = lines.length === 1 && rect.h < size * 2.6 ? rect.y + rect.h - size * 0.2 : rect.y + size * 1.1;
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
