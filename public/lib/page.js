// Turns a phone photo of a page into a flat, evenly lit page. It runs on the phone, before anything is sent.

/**
 * @typedef {{ data: Uint8ClampedArray, width: number, height: number }} Picture RGBA
 * @typedef {[number, number]} Point
 * @typedef {[Point, Point, Point, Point]} Corners top left, top right, bottom right, bottom left
 */

const SMALL = 360;

/**
 * Brightness of the darkest colour channel, in a small copy. Paper is bright in all three; a wooden table or a hand is not.
 * @param {Picture} picture
 */
function paperness({ data, width, height }) {
  const scale = Math.min(1, SMALL / Math.max(width, height));
  const w = Math.max(8, Math.round(width * scale)), h = Math.max(8, Math.round(height * scale));
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y * height) / h), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * width) / w), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / w));
      let r = 0, g = 0, b = 0, n = 0;
      for (let v = y0; v < y1; v++) {
        for (let u = x0; u < x1; u++) {
          const i = (v * width + u) * 4;
          r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
        }
      }
      out[y * w + x] = Math.min(r, g, b) / n;
    }
  }
  return { grey: out, w, h };
}

/** The largest patch brighter than `level`, as the outermost points of its rows. @param {Float32Array} grey @param {number} w @param {number} h @param {number} level */
function brightPatch(grey, w, h, level) {
  const mark = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  let best = 0, bestSize = 0, id = 0;
  for (let start = 0; start < grey.length; start++) {
    if (mark[start] || grey[start] < level) continue;
    id++;
    let top = 0, size = 0;
    stack[top++] = start;
    mark[start] = id;
    while (top) {
      const i = stack[--top];
      size++;
      const x = i % w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j >= 0 && j < grey.length && !mark[j] && grey[j] >= level) { mark[j] = id; stack[top++] = j; }
      }
    }
    if (size > bestSize) { best = id; bestSize = size; }
  }
  /** @type {Point[]} */
  const edge = [];
  for (let y = 0; y < h; y++) {
    let first = -1, last = -1;
    for (let x = 0; x < w; x++) if (mark[y * w + x] === best) { if (first < 0) first = x; last = x; }
    if (first >= 0) edge.push([first, y], [last, y]);
  }
  return { size: bestSize, edge };
}

/** @param {Point} o @param {Point} a @param {Point} b */
const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** @param {Point[]} points @returns {Point[]} */
function hull(points) {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (/** @type {Point[]} */ some) => {
    /** @type {Point[]} */
    const out = [];
    for (const p of some) {
      while (out.length > 1 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

/** @param {Point[]} p */
const areaOf = (p) => Math.abs(p.reduce((sum, [x, y], i) => { const [u, v] = p[(i + 1) % p.length]; return sum + x * v - u * y; }, 0)) / 2;

/** The four points of a hull that hold the most area. @param {Point[]} points */
function largestFour(points) {
  // Thin the hull out first: trying every four of them is then cheap.
  const step = Math.max(1, points.length / 28);
  const p = [];
  for (let i = 0; i < points.length; i += step) p.push(points[Math.floor(i)]);
  /** @type {Point[]} */
  let best = [];
  let most = 0;
  for (let a = 0; a < p.length; a++) for (let b = a + 1; b < p.length; b++) for (let c = b + 1; c < p.length; c++) for (let d = c + 1; d < p.length; d++) {
    const size = areaOf([p[a], p[b], p[c], p[d]]);
    if (size > most) { most = size; best = [p[a], p[b], p[c], p[d]]; }
  }
  return best;
}

/** Top left first, then clockwise. @param {Point[]} p @returns {Corners} */
export function inOrder(p) {
  const cx = p.reduce((s, q) => s + q[0], 0) / 4, cy = p.reduce((s, q) => s + q[1], 0) / 4;
  const round = [...p].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  // The top is the side that runs most nearly from left to right, also on a page lying at an angle.
  const level = (/** @type {number} */ i) => { const [x, y] = round[i], [u, v] = round[(i + 1) % 4]; return (u - x) / (Math.hypot(u - x, v - y) || 1); };
  const first = [0, 1, 2, 3].reduce((best, i) => (level(i) > level(best) ? i : best), 0);
  return /** @type {Corners} */ ([...round.slice(first), ...round.slice(0, first)]);
}

/** @param {Float32Array} grey @param {number} w @param {number} h */
const reader = (grey, w, h) => (/** @type {number} */ x, /** @type {number} */ y) =>
  grey[Math.min(h - 1, Math.max(0, Math.round(y))) * w + Math.min(w - 1, Math.max(0, Math.round(x)))];

/**
 * Moves each side of the outline to where the paper really ends, and says how clear that edge is from 0 to 1.
 * @param {Corners} corners @param {Float32Array} grey @param {number} w @param {number} h
 */
function tighten(corners, grey, w, h) {
  const at = reader(grey, w, h);
  const cx = corners.reduce((s, q) => s + q[0], 0) / 4, cy = corners.reduce((s, q) => s + q[1], 0) / 4;
  const reach = Math.max(4, Math.round(Math.max(w, h) * 0.03));
  let weakest = 1;
  const sides = corners.map((a, i) => {
    const b = corners[(i + 1) % 4];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    let nx = -(b[1] - a[1]) / length, ny = (b[0] - a[0]) / length; // pointing inwards
    if (nx * (cx - a[0]) + ny * (cy - a[1]) < 0) { nx = -nx; ny = -ny; }
    /** @type {{ t: number, d: number }[]} */
    const hits = [];
    const count = 48;
    for (let k = 2; k < count - 1; k++) {
      const t = k / count, x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
      let step = 0, where = 0;
      for (let d = -reach; d <= reach; d += 0.5) {
        const inside = at(x + nx * (d + 1.5), y + ny * (d + 1.5)) + at(x + nx * (d + 3), y + ny * (d + 3));
        const outside = at(x + nx * (d - 1.5), y + ny * (d - 1.5)) + at(x + nx * (d - 3), y + ny * (d - 3));
        if (inside - outside > step) { step = inside - outside; where = d; }
      }
      // Paper ends at once. The rim of a shadow is soft, so most of its step lies further apart.
      const wide = at(x + nx * (where + 9), y + ny * (where + 9)) - at(x + nx * (where - 9), y + ny * (where - 9));
      if (step > 24 && step > wide * 1.1) hits.push({ t, d: where });
    }
    weakest = Math.min(weakest, hits.length / (count - 3));
    // Fit d = m + n t, twice: the second time without the points that lie far from the first line.
    let m = 0, n = 0, use = hits;
    for (let round = 0; round < 3 && use.length > 5; round++) {
      const k = use.length, st = use.reduce((s, q) => s + q.t, 0), sd = use.reduce((s, q) => s + q.d, 0);
      const stt = use.reduce((s, q) => s + q.t * q.t, 0), std = use.reduce((s, q) => s + q.t * q.d, 0);
      n = (k * std - st * sd) / (k * stt - st * st || 1);
      m = (sd - n * st) / k;
      const off = use.map((q) => Math.abs(q.d - m - n * q.t)).sort((u, v) => u - v)[Math.floor(k * 0.7)] + 0.5;
      use = use.filter((q) => Math.abs(q.d - m - n * q.t) <= off);
    }
    return { p: [a[0] + nx * m, a[1] + ny * m], q: [b[0] + nx * (m + n), b[1] + ny * (m + n)] };
  });
  const moved = sides.map(({ p, q }, i) => {
    const { p: r, q: s } = sides[(i + 3) % 4];
    const bottom = (p[0] - q[0]) * (r[1] - s[1]) - (p[1] - q[1]) * (r[0] - s[0]);
    if (Math.abs(bottom) < 1e-6) return corners[i];
    const u = p[0] * q[1] - p[1] * q[0], v = r[0] * s[1] - r[1] * s[0];
    return /** @type {Point} */ ([(u * (r[0] - s[0]) - (p[0] - q[0]) * v) / bottom, (u * (r[1] - s[1]) - (p[1] - q[1]) * v) / bottom]);
  });
  const jumped = moved.some((q, i) => Math.hypot(q[0] - corners[i][0], q[1] - corners[i][1]) > reach * 3);
  return { corners: /** @type {Corners} */ (jumped ? corners : moved), clear: weakest };
}

/** Could a rectangle look like this to a phone held over it? @param {Corners} c */
function looksLikeAPage(c) {
  const side = c.map((p, i) => [c[(i + 1) % 4][0] - p[0], c[(i + 1) % 4][1] - p[1]]);
  const length = side.map(([x, y]) => Math.hypot(x, y));
  const even = (/** @type {number} */ u, /** @type {number} */ v) => Math.min(u, v) / Math.max(u, v, 1) > 0.62;
  return even(length[0], length[2]) && even(length[1], length[3])
    && side.every(([x, y], i) => { const [u, v] = side[(i + 1) % 4]; return Math.abs(x * u + y * v) / (length[i] * length[(i + 1) % 4] || 1) < 0.45; });
}

/**
 * A fold with a shadow below it can look like the end of the page. But there the two sides of the paper run on, so this follows
 * them outwards and moves the end to where they really stop.
 * @param {Corners} corners @param {Float32Array} grey @param {number} w @param {number} h @returns {Corners}
 */
function pastFolds(corners, grey, w, h) {
  const at = reader(grey, w, h);
  const now = /** @type {Corners} */ (corners.map((p) => [...p]));
  for (let side = 0; side < 4; side++) {
    const i = side, j = (side + 1) % 4, before = (side + 3) % 4, after = (side + 2) % 4;
    const mid = [(now[before][0] + now[after][0] + now[i][0] + now[j][0]) / 4, (now[before][1] + now[after][1] + now[i][1] + now[j][1]) / 4];
    const arms = [[now[before], now[i]], [now[after], now[j]]].map(([from, to]) => {
      const dx = to[0] - from[0], dy = to[1] - from[1], length = Math.hypot(dx, dy) || 1;
      let nx = -dy / length, ny = dx / length;
      if (nx * (mid[0] - from[0]) + ny * (mid[1] - from[1]) < 0) { nx = -nx; ny = -ny; }
      return { from, dx, dy, nx, ny };
    });
    let end = 1, missed = 0;
    for (let t = 1.03; t < 3 && missed < 4; t += 0.025) {
      const runs = arms.every(({ from, dx, dy, nx, ny }) => {
        const x = from[0] + dx * t, y = from[1] + dy * t;
        if (x < 1 || y < 1 || x > w - 2 || y > h - 2) return false;
        let step = 0;
        for (let d = -5; d <= 5; d++) step = Math.max(step, at(x + nx * (d + 2), y + ny * (d + 2)) - at(x + nx * (d - 2), y + ny * (d - 2)));
        return step > 14;
      });
      if (runs) { end = t; missed = 0; } else missed++;
    }
    if (end > 1.12) arms.forEach(({ from, dx, dy }, k) => { now[k ? j : i] = [from[0] + dx * end, from[1] + dy * end]; });
  }
  return now;
}

/**
 * Finds the sheet of paper in a photo. Null when the page fills the picture, or when its edges are not clear enough to trust.
 * @param {Picture} picture @returns {Corners | null} in pixels of the picture
 */
export function findPage(picture) {
  const { grey, w, h } = paperness(picture);
  const levels = Float32Array.from(grey).sort();
  let best = null, bestScore = 0;
  for (const share of [0.2, 0.3, 0.4, 0.5, 0.6, 0.7]) {
    const patch = brightPatch(grey, w, h, levels[Math.floor(levels.length * share)] + 1);
    if (patch.size < w * h * 0.12 || patch.edge.length < 20) continue;
    const outline = hull(patch.edge);
    const four = largestFour(outline);
    if (four.length < 4) continue;
    const size = areaOf(four);
    if (size < w * h * 0.2 || size / areaOf(outline) < 0.86) continue;
    const first = tighten(inOrder(four), grey, w, h);
    const further = tighten(pastFolds(first.corners, grey, w, h), grey, w, h);
    const { corners, clear } = further.clear >= Math.min(0.6, first.clear) ? further : first;
    // A deep fold is a clear edge too, so of several clear outlines the larger one is the page.
    const score = clear * areaOf(corners);
    if (clear >= 0.6 && score > bestScore && looksLikeAPage(corners)) { bestScore = score; best = corners; }
  }
  if (!best) return null;
  const margin = Math.max(w, h) * 0.012;
  const atEdge = best.every(([x, y]) => (x < margin || x > w - 1 - margin) && (y < margin || y > h - 1 - margin));
  if (atEdge) return null;
  const sx = picture.width / w, sy = picture.height / h;
  return /** @type {Corners} */ (best.map(([x, y]) => [
    Math.min(picture.width - 1, Math.max(0, (x + 0.5) * sx)), Math.min(picture.height - 1, Math.max(0, (y + 0.5) * sy)),
  ]));
}

/** The size of the flat page. A shape close to A4 or Letter is taken to be one. @param {Corners} c @param {number} longest */
export function flatSize([a, b, c, d], longest) {
  const far = (/** @type {Point} */ p, /** @type {Point} */ q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  const across = (far(a, b) + far(d, c)) / 2, down = (far(a, d) + far(b, c)) / 2;
  const tall = down >= across;
  let ratio = Math.max(across, down) / Math.max(1, Math.min(across, down));
  if (ratio > 1.17 && ratio < 1.65) ratio = Math.abs(ratio - 11 / 8.5) < Math.abs(ratio - Math.SQRT2) - 0.04 ? 11 / 8.5 : Math.SQRT2;
  const long = Math.round(Math.min(longest, Math.max(across, down) * 1.1)), short = Math.round(long / ratio);
  return tall ? { width: short, height: long } : { width: long, height: short };
}

/** The eight numbers that carry a flat page onto four corners of a photo. @param {Corners} corners @param {number} w @param {number} h */
export function perspective([a, b, c, d], w, h) {
  const dx1 = b[0] - c[0], dx2 = d[0] - c[0], dx3 = a[0] - b[0] + c[0] - d[0];
  const dy1 = b[1] - c[1], dy2 = d[1] - c[1], dy3 = a[1] - b[1] + c[1] - d[1];
  const under = dx1 * dy2 - dx2 * dy1 || 1e-9;
  const g = (dx3 * dy2 - dx2 * dy3) / under, k = (dx1 * dy3 - dx3 * dy1) / under;
  const m = [b[0] - a[0] + g * b[0], d[0] - a[0] + k * d[0], a[0], b[1] - a[1] + g * b[1], d[1] - a[1] + k * d[1], a[1], g, k];
  return (/** @type {number} */ x, /** @type {number} */ y) => {
    const u = x / w, v = y / h, z = m[6] * u + m[7] * v + 1;
    return /** @type {Point} */ ([(m[0] * u + m[1] * v + m[2]) / z, (m[3] * u + m[4] * v + m[5]) / z]);
  };
}

/** @param {Picture} from @param {Corners} corners @param {Picture} to filled in */
export function straighten(from, corners, to) {
  const place = perspective(corners, to.width, to.height);
  const { data: src, width: W, height: H } = from;
  const { data: out, width, height } = to;
  for (let y = 0, o = 0; y < height; y++) {
    for (let x = 0; x < width; x++, o += 4) {
      const [fx, fy] = place(x + 0.5, y + 0.5);
      const px = Math.min(W - 1.001, Math.max(0, fx - 0.5)), py = Math.min(H - 1.001, Math.max(0, fy - 0.5));
      const ix = px | 0, iy = py | 0, u = px - ix, v = py - iy;
      const i = (iy * W + ix) * 4, j = i + W * 4;
      const p = (1 - u) * (1 - v), q = u * (1 - v), r = (1 - u) * v, s = u * v;
      out[o] = src[i] * p + src[i + 4] * q + src[j] * r + src[j + 4] * s;
      out[o + 1] = src[i + 1] * p + src[i + 5] * q + src[j + 1] * r + src[j + 5] * s;
      out[o + 2] = src[i + 2] * p + src[i + 6] * q + src[j + 2] * r + src[j + 6] * s;
      out[o + 3] = 255;
    }
  }
}

/** Takes out shadows and yellow light: every part of the page is measured against the paper around it. @param {Picture} picture changed in place */
export function evenLight({ data, width, height }) {
  const tile = Math.max(8, Math.round(Math.max(width, height) / 48));
  const cols = Math.ceil(width / tile), rows = Math.ceil(height / tile);
  const planes = [0, 1, 2].map((channel) => {
    const light = new Float32Array(cols * rows);
    const seen = new Uint32Array(256);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        seen.fill(0);
        let n = 0;
        for (let y = r * tile; y < Math.min(height, (r + 1) * tile); y += 2) for (let x = c * tile; x < Math.min(width, (c + 1) * tile); x += 2, n++) seen[data[(y * width + x) * 4 + channel]]++;
        let left = n * 0.15, value = 255;
        while (value > 0 && (left -= seen[value]) > 0) value--;
        light[r * cols + c] = value;
      }
    }
    // A printed bar or a photo is darker than paper, so each tile takes the brightest of its neighbours before smoothing.
    return blur(blur(spread(light, cols, rows), cols, rows), cols, rows);
  });
  for (let y = 0, i = 0; y < height; y++) {
    const gy = Math.min(rows - 1, Math.max(0, (y + 0.5) / tile - 0.5)), r0 = gy | 0, r1 = Math.min(rows - 1, r0 + 1), v = gy - r0;
    for (let x = 0; x < width; x++, i += 4) {
      const gx = Math.min(cols - 1, Math.max(0, (x + 0.5) / tile - 0.5)), c0 = gx | 0, c1 = Math.min(cols - 1, c0 + 1), u = gx - c0;
      for (let channel = 0; channel < 3; channel++) {
        const p = planes[channel];
        const light = (p[r0 * cols + c0] * (1 - u) + p[r0 * cols + c1] * u) * (1 - v) + (p[r1 * cols + c0] * (1 - u) + p[r1 * cols + c1] * u) * v;
        data[i + channel] *= Math.min(3.2, Math.max(1, 246 / Math.max(light, 1)));
      }
    }
  }
}

/** @param {Float32Array} a @param {number} w @param {number} h @param {(near: number[]) => number} pick */
function around(a, w, h, pick) {
  const out = new Float32Array(a.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const near = [];
    for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v++) for (let u = Math.max(0, x - 1); u <= Math.min(w - 1, x + 1); u++) near.push(a[v * w + u]);
    out[y * w + x] = pick(near);
  }
  return out;
}
/** @param {Float32Array} a @param {number} w @param {number} h */
const spread = (a, w, h) => around(a, w, h, (near) => Math.max(...near));
/** @param {Float32Array} a @param {number} w @param {number} h */
const blur = (a, w, h) => around(a, w, h, (near) => near.reduce((s, v) => s + v, 0) / near.length);
