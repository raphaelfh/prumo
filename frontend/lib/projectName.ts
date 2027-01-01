/** A new project's name and initial. Counted in visible characters: the text is free, and may hold emoji. */
import {t} from '@/lib/copy';

/** In UTF-16 units: the longest name the create dialog takes. */
const NAME_LIMIT = 100;
/** Ends a name that was cut, so that it does not read as the whole question. */
const CUT = '…';
const SHORTEST_NAME = 3;

/** Format characters that paint nothing. The joiners (U+200C, U+200D) stay: emoji and some scripts need them. */
const INVISIBLE = /[\u00AD\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g;

export const withoutInvisible = (text: string): string => text.replace(INVISIBLE, '');

const characters = new Intl.Segmenter(undefined, {granularity: 'grapheme'});

/** A project's name from the text it starts with. */
export function projectNameOf(text: string): string {
  const name = shortened(firstLine(text));
  return isLongEnough(name) ? name : t('newProject', 'untitled');
}

/** The first visible character, for the small square beside a name. 'P' without one. */
export function projectInitial(name: string | undefined): string {
  for (const {segment} of characters.segment(name?.trim() ?? '')) return segment.toUpperCase();
  return 'P';
}

/** The first line with something in it, as one clean line. Control characters include NUL, which the database refuses. */
function firstLine(text: string): string {
  for (const raw of text.split(/\r\n|[\n\r\u2028\u2029]/)) {
    const line = withoutInvisible(raw).replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim();
    if (line) return line;
  }
  return '';
}

/** The whole line, or its whole characters within the limit and the mark of a cut, ending between words where that leaves a name. */
function shortened(line: string): string {
  if (line.length <= NAME_LIMIT) return line;
  let end = 0;
  for (const {index, segment} of characters.segment(line)) {
    if (index + segment.length + CUT.length > NAME_LIMIT) break;
    end = index + segment.length;
  }
  const piece = line.slice(0, end);
  if (line[end] !== ' ') {
    const words = piece.slice(0, Math.max(piece.lastIndexOf(' '), 0)).trim();
    if (isLongEnough(words)) return words + CUT;
  }
  return piece.trim() + CUT;
}

/** Stops counting as soon as it knows: the text can be very long. */
function isLongEnough(name: string): boolean {
  let count = 0;
  for (const _character of characters.segment(name)) {
    count += 1;
    if (count === SHORTEST_NAME) return true;
  }
  return false;
}
