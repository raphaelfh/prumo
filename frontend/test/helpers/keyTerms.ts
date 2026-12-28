/** Key terms for the screens of one record: a server that holds the person's own, and what the page drew. */
import {act, fireEvent} from '@testing-library/react';
import {http} from 'msw';

import {fail, ok} from '@/components/screening/__tests__/screening.fixtures';
import type {KeyTermAdd, KeyTermRead, KeyTermsRead} from '@/services/keyTermsService';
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

/** A server that keeps the person's own terms. A refusal answers the next write; `hold` keeps a write waiting. */
export function keepTerms(start: KeyTermsRead = PROTOCOL) {
  let read = start;
  const {asked} = serveTerms(() => read);
  const state = {
    asked,
    words: () => read.terms.map(({text}) => text),
    /** Every write that arrived, also one that was refused. */
    added: [] as {assignmentId: string; body: unknown}[],
    changes: [] as {assignmentId: string; body: unknown}[],
    refusals: [] as (() => ReturnType<typeof fail>)[],
    hold: null as Promise<void> | null,
  };
  server.use(
    http.post(TERMS_URL, async ({params, request}) => {
      const body = (await request.json()) as KeyTermAdd;
      state.added.push({assignmentId: params.assignmentId as string, body});
      if (state.hold) await state.hold;
      const refused = state.refusals.shift()?.();
      if (refused) return refused;
      const criterion = read.criteria.find(({id}) => id === body.criterion_id);
      const element = read.elements.find(({key}) => key === body.element);
      const stored = term(body.text, {
        id: `t${state.added.length}`,
        origin: 'person',
        criterion_id: criterion?.id ?? null,
        criterion_text: criterion?.text ?? element?.label ?? null,
        element: element?.key ?? null,
        mine: true,
      });
      read = {...read, terms: [...read.terms, stored]};
      return ok(stored);
    }),
    http.post(`${TERMS_URL}/changes`, async ({params, request}) => {
      const body = (await request.json()) as {term_id: string};
      state.changes.push({assignmentId: params.assignmentId as string, body});
      const refused = state.refusals.shift()?.();
      if (refused) return refused;
      read = {...read, terms: read.terms.filter(({id}) => id !== body.term_id)};
      return ok(read);
    }),
  );
  return state;
}

/** jsdom draws nothing: every range is at the place this says. */
export const selectionAt = {top: 100, bottom: 120};
Range.prototype.getBoundingClientRect = () => {
  const {top, bottom} = selectionAt;
  return {top, bottom, left: 50, right: 90, width: 40, height: bottom - top, x: 50, y: top, toJSON: () => ({})};
};

/** From the first letter of `from` to the last of `to`, as they stand on the page. */
export function rangeOf(from: string, to = from, root: Node = document.querySelector('main')!): Range {
  const letters: [Node, number][] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let text = '';
  while (walker.nextNode()) {
    const node = walker.currentNode;
    for (let at = 0; at < node.textContent!.length; at += 1) letters.push([node, at]);
    text += node.textContent;
  }
  const start = text.indexOf(from);
  const end = text.indexOf(to, start) + to.length - 1;
  if (start < 0 || end < start) throw new Error(`not on the page: ${from} … ${to}`);
  const range = document.createRange();
  range.setStart(...letters[start]);
  range.setEnd(letters[end][0], letters[end][1] + 1);
  return range;
}

export function setSelection(range: Range): void {
  const selection = getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

/** As with a mouse: press on the first word, drag, release. The click comes where both are in one element. */
export async function dragOver(from: string, to = from, root?: Node): Promise<void> {
  const range = rangeOf(from, to, root);
  const target = range.startContainer.parentElement!;
  fireEvent.pointerDown(target, {button: 0});
  setSelection(range);
  fireEvent.pointerUp(target, {button: 0});
  fireEvent.click(range.commonAncestorContainer instanceof Element ? range.commonAncestorContainer : target);
  await settle();
}

/** The browser tells of a selection, and of the end of a press, after it. */
export const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 5)));
