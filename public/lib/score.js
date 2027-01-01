// How the bench page measures Arji against the truth.

/** @typedef {{ label: string, kind: string, box: number[], private: boolean }} Place */

/** @param {number[]} a @param {number[]} b */
const overlap = (a, b) => {
  const h = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), w = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  return h > 0 && w > 0 ? h * w : 0;
};
/** @param {number[]} b */
const area = (b) => (b[2] - b[0]) * (b[3] - b[1]);

/**
 * Pairs each true blank with the found field that overlaps it most, one to one, and counts.
 * A blank counts as found when the field covers a fifth of their joint area, and as written in the right place when the
 * middle of the found box lies inside the true one.
 * @param {Place[]} truth @param {Place[]} found
 */
export function scoreForm(truth, found) {
  const pairs = truth.flatMap((t, i) => found.map((f, j) => {
    const shared = overlap(t.box, f.box);
    return { i, j, iou: shared / (area(t.box) + area(f.box) - shared) };
  })).filter((p) => p.iou >= 0.2).sort((a, b) => b.iou - a.iou);
  const byTruth = new Map(), used = new Set();
  for (const { i, j } of pairs) if (!byTruth.has(i) && !used.has(j)) { byTruth.set(i, found[j]); used.add(j); }
  let kind = 0, place = 0, locked = 0;
  for (const [i, f] of byTruth) {
    const t = truth[i];
    const y = (f.box[0] + f.box[2]) / 2, x = (f.box[1] + f.box[3]) / 2;
    if (f.kind === t.kind) kind++;
    if (y >= t.box[0] && y <= t.box[2] && x >= t.box[1] && x <= t.box[3]) place++;
    if (t.private && f.private) locked++;
  }
  return { blanks: truth.length, found: byTruth.size, kind, place, secrets: truth.filter((t) => t.private).length, locked, extra: found.length - used.size };
}

/**
 * @param {{ writes: Record<string, string[]>, may?: string[], intent?: string }} expected
 * @param {{ intent: string, writes: { id: string, value: string }[] }} result
 */
export function scoreAnswer(expected, result) {
  const plain = (/** @type {string} */ s) => s.toUpperCase().trim();
  const written = new Map(result.writes.map((w) => [w.id, w.value]));
  const right = Object.entries(expected.writes).every(([id, values]) => values.some((v) => plain(v) === plain(written.get(id) ?? '')));
  const invented = [...written.keys()].some((id) => !(id in expected.writes) && !expected.may?.includes(id));
  return right && !invented && (!expected.intent || expected.intent === result.intent);
}
