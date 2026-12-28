/** Key terms for the screens of one record: a server that holds the person's own, and what the page drew. */
import {http} from 'msw';

import {fail, ok} from '@/components/screening/__tests__/screening.fixtures';
import type {KeyTermRead, KeyTermsRead} from '@/services/keyTermsService';
import {server} from '@/test/mocks/server';

export const TERMS_URL = '*/api/v1/screening/assignments/:assignmentId/terms';

export const term = (text: string, overrides: Partial<KeyTermRead> = {}): KeyTermRead => ({
  id: null,
  text,
  origin: 'protocol',
  criterion_id: null,
  criterion_text: null,
  element: null,
  mine: false,
  added_by: null,
  ...overrides,
});

/** `c1` Adults and `c2` Home care to include, `c3` Animal study to exclude. */
export const PROTOCOL: KeyTermsRead = {
  criteria: [
    {id: 'c1', side: 'include', text: 'Adults', element: 'population'},
    {id: 'c2', side: 'include', text: 'Home care', element: 'index_models'},
    {id: 'c3', side: 'exclude', text: 'Animal study', element: null},
  ],
  elements: [{key: 'outcomes', label: 'Outcome(s)'}],
  terms: [
    term('Adults', {criterion_id: 'c1', criterion_text: 'Adults'}),
    term('Home care', {criterion_id: 'c2', criterion_text: 'Home care'}),
    term('rats', {criterion_id: 'c3', criterion_text: 'Animal study'}),
    term('usual care', {element: 'comparator_models', criterion_text: 'Comparator'}),
    term('MRI'),
  ],
  hidden: [],
  can_add: true,
  own_until_answered: false,
};

/** What each record's address answers; `asked` holds the records in the order they were asked for. */
export function serveTerms(of: KeyTermsRead | ((assignmentId: string) => KeyTermsRead | null) = PROTOCOL) {
  const asked: string[] = [];
  server.use(
    http.get(TERMS_URL, ({params}) => {
      const id = params.assignmentId as string;
      asked.push(id);
      const read = typeof of === 'function' ? of(id) : of;
      return read ? ok(read) : fail(500, 'NO');
    }),
  );
  return {asked};
}

/** The marked words in the text, in order, with the colour and style of their line. */
export const marked = (within: ParentNode = document) => lines(within, '[data-key-term-text] [data-key-term]');
/** The same of the words listed beside the text. */
export const listed = () => lines(document, 'p > [data-key-term]:not([data-key-term-text] *)');

const lines = (within: ParentNode, words: string) =>
  [...within.querySelectorAll<HTMLElement>(words)].map((mark) => {
    const colour = /(?:^|\s)decoration-(?!2|dashed)([a-z-]+)/.exec(mark.className)?.[1];
    return `${mark.textContent}: ${colour}${mark.className.includes('decoration-dashed') ? ' dashed' : ''}`;
  });

/** The words of the lit criterion, in order. */
export const lit = () => [...document.querySelectorAll('[data-key-term="lit"]')].map((mark) => mark.textContent);
