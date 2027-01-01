// What leaves the phone. Every request about answers is built here, so that there is one place to read and to test.

/**
 * @typedef {{ id: string, label: string, section?: string, kind: string, format: string, help: string, cells: number, private: boolean,
 *   options: { label: string }[] }} FormField
 */

const BY_HAND = ['signature', 'photo', 'declaration', 'office'];

/** @param {FormField} field */
export const canBeSpoken = (field) => !field.private && !BY_HAND.includes(field.kind);

/**
 * The body of a request to /api/answer. Locked fields are left out altogether: not their value, not even their label.
 * @param {FormField[]} fields @param {Map<string, string>} values @param {string} current @param {string} lang
 * @param {{ text: string } | { audio: { type: string, data: string } }} said
 */
export function answerRequest(fields, values, current, lang, said) {
  return {
    lang, current, ...said,
    fields: fields.filter(canBeSpoken).map((f) => ({
      id: f.id, label: f.label, section: f.section, kind: f.kind, format: f.format, help: f.help, cells: f.cells,
      options: f.options.map((o) => o.label), value: values.get(f.id) ?? '',
    })),
  };
}

/**
 * True when typed words hold a number as long as an identity or account number. Phone numbers (10 digits, or 12 with
 * the country code +91 in front) and dates are shorter or marked, and pass.
 * @param {string} text
 */
export function hasLongNumber(text) {
  const digits = text.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966)).replace(/[૦-૯]/g, (d) => String(d.charCodeAt(0) - 0xae6));
  return (digits.match(/\+?\d[\d\s-]{9,}\d/g) ?? []).some((run) => {
    const length = run.replace(/\D/g, '').length;
    return length >= 11 && !(run.startsWith('+') && length <= 13);
  });
}
