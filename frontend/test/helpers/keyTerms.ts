/** Key terms for the screens of one record: a server that holds the person's own, and what the page drew. */
import {act, fireEvent} from '@testing-library/react';
import {http} from 'msw';

import {fail, ok} from '@/components/screening/__tests__/screening.fixtures';
import {sameTerm} from '@/lib/screening/termGroups';
import type {KeyTermAdd, KeyTermChange, KeyTermRead, KeyTermsRead} from '@/services/keyTermsService';
import {server} from '@/test/mocks/server';

const TERMS_URL = '*/api/v1/screening/assignments/:assignmentId/terms';
const HOME_TERMS_URL = '*/api/v1/projects/:projectId/screening/terms';
/** How the helpers name the project's address, among the ids of records. */
export const HOME = 'home';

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
    ...[TERMS_URL, HOME_TERMS_URL].map((url) =>
      http.get(url, ({params}) => {
        const id = (params.assignmentId as string | undefined) ?? HOME;
        asked.push(id);
        const read = typeof of === 'function' ? of(id) : of;
        return read ? ok(read) : fail(500, 'NO');
      }),
    ),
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
  const removed = new Map<string, KeyTermRead>();
  const hidden: KeyTermRead[] = [];
  const asked = serveTerms((): KeyTermsRead | null => (state.isDown ? null : read)).asked;
  const state = {
    asked,
    isDown: false,
    words: () => read.terms.map(({text}) => text),
    /** Every write that arrived, also one that was refused. */
    added: [] as {assignmentId: string; body: unknown}[],
    changes: [] as {assignmentId: string; body: unknown}[],
    refusals: [] as (() => ReturnType<typeof fail>)[],
    hold: null as Promise<void> | null,
  };
  const change = (body: KeyTermChange) => {
    if ('text' in body) {
      const same = sameTerm({text: body.text, criterion_id: body.criterion_id ?? null, element: body.element ?? null});
      if (body.kind === 'hidden') {
        const gone = read.terms.find((one) => !one.mine && sameTerm(one) === same)!;
        hidden.push(gone);
        const {text, criterion_id, criterion_text, element} = gone;
        read = {
          ...read,
          terms: read.terms.filter((one) => one !== gone),
          hidden: [...read.hidden, {text, criterion_id, criterion_text, element}],
        };
      } else {
        const back = hidden.find((one) => sameTerm(one) === same)!;
        read = {
          ...read,
          terms: [...read.terms, back],
          hidden: read.hidden.filter((one) => sameTerm(one) !== same),
        };
      }
    } else if (body.kind === 'removed') {
      const gone = read.terms.find(({id}) => id === body.term_id)!;
      removed.set(body.term_id, gone);
      read = {...read, terms: read.terms.filter((one) => one !== gone)};
    } else {
      read = {...read, terms: [...read.terms, removed.get(body.term_id)!]};
    }
  };
  server.use(
    ...[TERMS_URL, HOME_TERMS_URL].flatMap((url) => [
      http.post(url, async ({params, request}) => {
        const body = (await request.json()) as KeyTermAdd;
        state.added.push({assignmentId: (params.assignmentId as string | undefined) ?? HOME, body});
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
      http.post(`${url}/changes`, async ({params, request}) => {
        const body = (await request.json()) as KeyTermChange;
        state.changes.push({assignmentId: (params.assignmentId as string | undefined) ?? HOME, body});
        if (state.hold) await state.hold;
        const refused = state.refusals.shift()?.();
        if (refused) return refused;
        change(body);
        return ok(read);
      }),
    ]),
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
