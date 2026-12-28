/** The words of title or abstract that a person selected, as the server would keep them. */
import {fitsLimits, hasNewParagraph, wholeWords} from './termMatch';

export interface SelectedWords {
  text: string;
  /** Over two paragraphs, or longer than a key term may be. */
  isTooMuch: boolean;
}

/** Where `MarkedText` draws a text of the record. */
const TEXTS = '[data-key-term-text]';

/** Single spaces, without the spaces and punctuation at the ends, nor a mark that lost its letter.
 * A byte-order mark is a space for `\s`, but unseen in the text. */
export const bareWords = (text: string) =>
  /[\p{L}\p{N}](?:.*[\p{L}\p{M}\p{N}])?/u.exec(text.replaceAll('\ufeff', '').replace(/\s+/g, ' '))?.[0] ?? '';

/** The words of the range inside one text, whole; null when it has none there. */
function wordsIn(range: Range, element: Element): SelectedWords | null {
  const before = document.createRange();
  before.selectNodeContents(element);
  const part = before.cloneRange();
  if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(range.startContainer, range.startOffset);
  if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset);
  const selected = part.toString();
  const bare = bareWords(selected);
  if (!bare) return null;
  // One letter is a slip, not a word to say something about.
  if ([...bare].length < 2) return {text: bare, isTooMuch: false};
  before.setEnd(part.startContainer, part.startOffset);
  const start = before.toString().length;
  const text = bareWords(wholeWords(element.textContent ?? '', start, start + selected.length));
  return {text, isTooMuch: hasNewParagraph(selected.trim()) || !fitsLimits(text)};
}

/** The text the range starts to have words in; null when it has none of the record. */
export function firstText(range: Range): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>(TEXTS)].find((text) => range.intersectsNode(text)) ?? null;
}

export function selectedWords(range: Range): SelectedWords | null {
  const parts = [...document.querySelectorAll(TEXTS)]
    .filter((text) => range.intersectsNode(text))
    .map((text) => wordsIn(range, text))
    .filter((part) => part !== null);
  if (parts.length > 1) return {text: parts.map(({text}) => text).join(' '), isTooMuch: true};
  return parts.length === 1 && [...parts[0].text].length > 1 ? parts[0] : null;
}
