// What a form field is, and the rules that code enforces whatever the model says.

export const KINDS = ['text', 'number', 'date', 'choice', 'signature', 'photo', 'declaration', 'office'];

/** Kinds a person completes by hand, on paper. The app never fills these. */
export const BY_HAND = new Set(['signature', 'photo', 'declaration', 'office']);

/**
 * @typedef {[number, number, number, number]} Box ymin, xmin, ymax, xmax on a 0-1000 scale
 * @typedef {{ label: string, box: Box }} Option
 * @typedef {{ id: string, label: string, kind: string, box: Box, private: boolean, cells: number,
 *   format: string, question: string, help: string, options: Option[] }} Field
 */

// Labels of numbers that can be used to steal an identity or money. A match locks the field: it is typed on the
// device and never sent, even when the model did not mark it.
const PRIVATE_LABEL = new RegExp(
  [
    'aadhaa?r', '\\buid(ai)?\\b', '\\bpan\\b', 'permanent account', 'account\\s*(no|num|#)', 'a\\/c\\s*(no|num)', '\\biban\\b',
    'passport\\s*(no|num)', 'voter\\s*id', '\\bepic\\b', 'driving\\s*licen[cs]e\\s*(no|num)', 'social security', '\\bssn\\b',
    'national\\s*(id|insurance)', 'tax(payer)?\\s*(id|no|num)', '(credit|debit|atm)\\s*card', '\\bcvv\\b', '\\botp\\b', 'password',
    'आधार', 'पैन', 'खाता\\s*(सं|नं|क्र)', 'पासपोर्ट', 'આધાર', 'પાન\\s*(નં|કાર્ડ)', 'ખાતા\\s*(નં|ક્ર)', 'પાસપોર્ટ',
  ].join('|'),
  'iu',
);

/** @param {string} label */
export const isPrivateLabel = (label) => PRIVATE_LABEL.test(label);

/** @param {unknown} value @returns {Box | null} */
export function cleanBox(value) {
  if (!Array.isArray(value) || value.length !== 4) return null;
  const [y0, x0, y1, x1] = value.map((n) => Math.min(1000, Math.max(0, Math.round(Number(n)))));
  if (![y0, x0, y1, x1].every(Number.isFinite)) return null;
  return y1 - y0 >= 3 && x1 - x0 >= 3 ? [y0, x0, y1, x1] : null;
}

/** @param {unknown} v @param {number} max */
export const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/**
 * Turns one raw field from the model into a Field, or null when there is no usable place to write.
 * @param {any} raw @param {number} index @returns {Field | null}
 */
export function cleanField(raw, index) {
  const label = str(raw?.label, 200);
  const box = cleanBox(raw?.box_2d);
  if (!label || !box) return null;
  const options = [];
  for (const option of Array.isArray(raw.options) ? raw.options.slice(0, 24) : []) {
    const name = str(option?.label, 80);
    const place = cleanBox(option?.box_2d);
    if (name && place) options.push({ label: name, box: place });
  }
  let kind = KINDS.includes(raw.kind) ? raw.kind : 'text';
  if (kind === 'choice' && options.length === 0) kind = 'text';
  return {
    id: `f${index}`, label, kind, box, options,
    cells: Number.isInteger(raw.cells) && raw.cells > 1 && raw.cells <= 60 ? raw.cells : 0,
    private: !BY_HAND.has(kind) && kind !== 'choice' && (raw.private === true || isPrivateLabel(label)),
    format: str(raw.format, 120), question: str(raw.question, 400), help: str(raw.help, 600),
  };
}

/** @param {number} day @param {number} month @param {number} year */
const realDate = (day, month, year) => {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
};

/**
 * Checks a value against its field. Returns the value to write, or null when it does not fit.
 * @param {{ kind: string, cells: number, options: string[] }} field @param {unknown} raw
 * @returns {string | null}
 */
export function fitValue(field, raw) {
  let value = str(raw, 300).replace(/\s+/g, ' ');
  if (!value || BY_HAND.has(field.kind)) return null;
  if (field.kind === 'choice') return field.options.find((o) => o.toLowerCase() === value.toLowerCase()) ?? null;
  if (field.kind === 'date') {
    const m = /^(\d{1,2})[/. -](\d{1,2})[/. -](\d{4})$/.exec(value) ?? /^(\d\d)(\d\d)(\d{4})$/.exec(value);
    if (!m || !realDate(Number(m[1]), Number(m[2]), Number(m[3]))) return null;
    return `${m[1].padStart(2, '0')}/${m[2].padStart(2, '0')}/${m[3]}`;
  }
  if (field.kind === 'number') {
    if (!/\d/.test(value)) return null;
    if (field.cells) value = value.replace(/[\s-]/g, '');
  }
  return field.cells && [...value].length > field.cells ? null : value;
}
