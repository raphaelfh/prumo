/** The words of title or abstract that a person selected, as the server would keep them. */
import {fitsLimits} from './termMatch';

export interface SelectedWords {
  text: string;
  /** Over two paragraphs, or longer than a key term may be. */
  isTooMuch: boolean;
}

/** Where `MarkedText` draws a text of the record. */
const TEXTS = '[data-key-term-text]';

/** Single spaces, without the spaces and punctuation at the ends. */
export const bareWords = (text: string) =>
  text.replace(/\s+/g, ' ').replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '');

/** The part of the range inside one text, as bare words. */
function wordsIn(range: Range, element: Element): string {
  const part = document.createRange();
  part.selectNodeContents(element);
  if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(range.startContainer, range.startOffset);
  if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset);
  return bareWords(part.toString());
}

/** The text the range starts to have words in; null when it has none of the record. */
export function firstText(range: Range): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>(TEXTS)].find((text) => range.intersectsNode(text)) ?? null;
}

export function selectedWords(range: Range): SelectedWords | null {
  const parts = [...document.querySelectorAll(TEXTS)]
    .filter((text) => range.intersectsNode(text))
    .map((text) => wordsIn(range, text))
    .filter(Boolean);
  if (parts.length === 0) return null;
  const text = parts.join(' ');
  // One letter is a slip, not a word to say something about.
  if ([...text].length < 2) return null;
  return {text, isTooMuch: parts.length > 1 || !fitsLimits(text)};
}
