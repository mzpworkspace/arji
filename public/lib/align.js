// A quick model names the blanks within a second or two, and a careful one finds out exactly where they are. This joins the two.

/** @typedef {{ label: string, kind: string }} Blank */

/** @param {string} s */
const pairsOf = (s) => {
  const plain = s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
  const out = new Map();
  for (let i = 0; i < Math.max(1, plain.length - 1); i++) { const p = plain.slice(i, i + 2); out.set(p, (out.get(p) ?? 0) + 1); }
  return out;
};

/** How alike two labels are, 0 to 1, by the pairs of letters that they share. @param {string} a @param {string} b */
export function alike(a, b) {
  const p = pairsOf(a), q = pairsOf(b);
  let shared = 0, all = 0;
  for (const [pair, n] of p) { shared += Math.min(n, q.get(pair) ?? 0); all += n; }
  for (const n of q.values()) all += n;
  return all ? (2 * shared) / all : 0;
}

/**
 * Pairs two lists of the same page's blanks. Both run from top to bottom, and a form can have two blanks called "Phone", so the
 * order counts as well as the words.
 * @template {Blank} A @template {Blank} B
 * @param {A[]} first @param {B[]} second @returns {Map<B, A>} for each blank of the second list, its partner in the first
 */
export function align(first, second) {
  const score = first.map((a) => second.map((b) => {
    const same = alike(a.label, b.label);
    return same < 0.45 ? -1 : same + (a.kind === b.kind ? 0.2 : 0);
  }));
  const best = Array.from({ length: first.length + 1 }, () => new Float64Array(second.length + 1));
  for (let i = 1; i <= first.length; i++) for (let j = 1; j <= second.length; j++) {
    best[i][j] = Math.max(best[i - 1][j], best[i][j - 1], best[i - 1][j - 1] + score[i - 1][j - 1]);
  }
  /** @type {Map<B, A>} */
  const pairs = new Map();
  const used = new Set();
  for (let i = first.length, j = second.length; i > 0 && j > 0;) {
    if (score[i - 1][j - 1] > 0 && best[i][j] === best[i - 1][j - 1] + score[i - 1][j - 1]) {
      pairs.set(second[j - 1], first[i - 1]);
      used.add(first[i - 1]);
      i--; j--;
    } else if (best[i][j] === best[i - 1][j]) i--;
    else j--;
  }
  // The two may list a photo or a side column at different points. What is left is paired by its words alone.
  for (const b of second) {
    if (pairs.has(b)) continue;
    const match = first.filter((a) => !used.has(a) && alike(a.label, b.label) > 0.7).sort((x, y) => alike(y.label, b.label) - alike(x.label, b.label))[0];
    if (match) { pairs.set(b, match); used.add(match); }
  }
  return pairs;
}
