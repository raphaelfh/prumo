/**
 * A PubMed query for another database. Pure: the same text in gives the same text out.
 * The rules are section 5 of docs/superpowers/specs/2027-01-02-search-per-database-design.md.
 */
import type {SearchSource} from '@/lib/search/sources';

import {parse, Unreadable} from './parse';
import {render, type Target} from './render';

export type {Target};

export type Conversion =
  | {ok: true; query: string; notesLeft: boolean}
  /** `near`: the start of the part that could not be read, one line of at most 40 characters. */
  | {ok: false; near: string};

/** A part of the original that the site has no words for. The site refuses it, so it never runs unseen. */
export const MARK = /⟦not converted: [^⟧]*⟧/g;

const TARGETS: readonly SearchSource[] = ['embase', 'central', 'scopus', 'wos', 'lilacs'] satisfies Target[];

export function isTarget(source: SearchSource): source is Target {
  return TARGETS.includes(source);
}

function tryParse(text: string): ReturnType<typeof parse> | Unreadable {
  try {
    return parse(text);
  } catch (error) {
    if (error instanceof Unreadable) return error;
    throw error;
  }
}

export function convertFromPubmed(text: string, target: Target): Conversion {
  const read = tryParse(text);
  if (read instanceof Unreadable) return {ok: false, near: read.near};
  return {ok: true, query: render(read.node, target), notesLeft: read.found.notesLeft};
}

/** Of the query found in the text, spaces collapsed; null when none can be read. */
export function fingerprint(text: string): string | null {
  const read = tryParse(text);
  if (read instanceof Unreadable) return null;
  return hash(read.found.lines.join(' ').replace(/\s+/g, ' '));
}

/** cyrb53's two halves in full, 16 hexadecimal digits: it tells two texts apart, and keeps no secret. */
function hash(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let n = 0; n < text.length; n += 1) {
    const code = text.charCodeAt(n);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return [a, b].map((half) => (half >>> 0).toString(16).padStart(8, '0')).join('');
}
