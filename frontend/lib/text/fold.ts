/** Folding of single characters, shared by the PDF search and the key terms. */

/** Ligatures pdf.js folds too, so a plain "final" matches a typeset "ﬁnal". */
const LIGATURES: Record<string, string> = {
  'ﬀ': 'ff',
  'ﬁ': 'fi',
  'ﬂ': 'fl',
  'ﬃ': 'ffi',
  'ﬄ': 'ffl',
  'ﬅ': 'st',
  'ﬆ': 'st',
};

/** A soft hyphen is a typesetting hint, never part of the word. */
const SOFT_HYPHEN = '\u00ad';

const COMBINING_MARKS = /[\u0300-\u036f]/g;

/**
 * The searchable form of one source character: '' when it is dropped, and
 * occasionally more than one character (a ligature expands). Whitespace is
 * returned as a single space; collapsing runs is the caller's job.
 */
export function foldChar(ch: string): string {
  if (ch === SOFT_HYPHEN) return '';
  if (/\s/.test(ch)) return ' ';
  const ligature = LIGATURES[ch];
  if (ligature) return ligature;
  // Decompose, then drop the combining marks: "café" → "cafe".
  const folded = ch.normalize('NFD').replace(COMBINING_MARKS, '');
  return folded || ch;
}
