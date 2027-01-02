/** The blanks of the starting texts, in [brackets]: what the person still replaces with their own words. */
import {protocolTexts} from '@/lib/copy/protocolTexts';
import type {FieldValue} from '@/lib/protocol/fields';

/** A blank holds no bracket of its own. */
const BRACKETS = /\[[^[\]]+\]/g;

/** The server holds the same ones (`protocol_blanks.py`). Any other bracket is the person's own text. */
const BLANKS = new Set(
  Object.entries(protocolTexts)
    .filter(([key]) => key.endsWith('Text'))
    .flatMap(([, text]) => text.match(BRACKETS) ?? []),
);

/** Where the first blank still to fill stands, counted as a textarea counts; undefined without one. */
export function firstBlank(value: FieldValue): [start: number, end: number] | undefined {
  if (typeof value !== 'string') return undefined;
  for (const match of value.replace(/\r\n?/g, '\n').matchAll(BRACKETS)) {
    if (BLANKS.has(match[0])) return [match.index, match.index + match[0].length];
  }
  return undefined;
}
