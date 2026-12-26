/** The questions an idea could mean: in the start box, above the document, and every way they come back. */
import {act, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http} from 'msw';
import {toast} from 'sonner';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {VERSIONS_BUTTON_ID} from '@/hooks/protocol/headerFocus';
import {protocolKeys} from '@/lib/query-keys/protocol';
import type {ProtocolDraft} from '@/services/protocolDraftService';
import {adoptDraftOwner, clearAllStartText, keepStartText, startTextOf, useDismissedDrafts, useStartTextStore} from '@/stores/protocolStartText';
import {aDraft, draftState, previousDraftState, type PostAnswer} from '@/test/helpers/protocolDraft';
import {server} from '@/test/mocks/server';

import {box, fillButton, mountDraft, typeIn} from './draftPage';

const IDEA = 'exercise and back pain';
const TITLE = 'Which of these do you mean?';
const READING = 'Reading your idea. You can leave this page; it goes on.';
const LEAD = 'Your idea could be more than one review. Choose a question and the AI drafts from it. You can change everything afterwards.';
const WAITING = 'Questions about your idea are waiting.';
const ENDED = 'The protocol was saved, so the questions about your idea are gone. Your text is kept.';
const RUNNING = 'The AI is drafting the empty fields. What you fill in stays.';
const DRAFTING = /^Drafting your protocol\./;

const CANDIDATES = [
  {
    question: 'Does supervised exercise reduce pain in adults with chronic low back pain?',
    review_type: 'interventional',
    condition: 'chronic low back pain',
    keywords: ['exercise'],
    choose_if: 'whether exercise works',
    assumes: 'adults with pain for over 12 weeks',
  },
  {
    question: 'What do people with low back pain say about exercising?',
    review_type: 'qualitative',
    condition: 'low back pain',
    keywords: [],
    choose_if: 'what people experience',
    assumes: 'interviews exist',
  },
  {
    question: 'How has exercise for back pain been studied?',
    review_type: 'scoping',
    condition: '',
    keywords: [],
    choose_if: 'what there is',
    assumes: 'the field is broad',
  },
] as const;

const askOf = (draftId: string, candidates: readonly unknown[] = CANDIDATES, version = 0) => ({
  draft_id: draftId,
  version,
  candidates: candidates as NonNullable<ProtocolDraft['ask']>['candidates'],
});

/** My draft that ended with questions. */
function asked(over: Partial<ProtocolDraft> = {}): ProtocolDraft {
  const draft = aDraft({status: 'asked', input_text: IDEA, ...over});
  return {...draft, ask: over.ask === undefined ? askOf(draft.id) : over.ask};
}

/** My draft from one of those questions, which gave nothing back. */
const failedChoice = (over: Partial<ProtocolDraft> = {}) =>
  aDraft({status: 'failed', error_code: 'TIMEOUT', kind: 'draft', input_text: IDEA, ask: askOf('asked-1'), ...over});

beforeEach(() => {
  clearAllStartText();
  useDismissedDrafts.setState({ownerId: null, ids: []});
  localStorage.clear();
  adoptDraftOwner('u1');
  vi.mocked(toast.error).mockClear();
});

const title = () => screen.findByRole('heading', {name: TITLE});
const draftFrom = () => screen.getAllByRole('button', {name: 'Draft from this question'});
const ownWords = () => screen.getByRole('button', {name: 'Draft from my own words'});
const change = () => screen.getByRole('button', {name: 'Change my idea'});
const reviews = (card: HTMLElement) => within(card).getByRole('button', {name: 'Look for existing reviews'});
const see = () => screen.findByRole('button', {name: 'See the questions'});
const items = () => within(screen.getByRole('list', {name: TITLE})).getAllByRole('listitem').filter((li) => li.querySelector('h3, h4'));
const openDocument = async () => {
  await title();
  await userEvent.click(fillButton());
  await screen.findByText(WAITING);
};

describe('the questions in the start box', () => {
  it('says it reads, then shows the questions, and the title has the focus', async () => {
    const {fake, reread} = mountDraft();
    await typeIn(IDEA);
    fake.onPost = (body) => {
      fake.state = draftState({draft: aDraft({request_id: body.request_id, reading: true})});
    };
    await waitFor(() => expect(screen.getByRole('button', {name: 'Draft my protocol'})).toBeEnabled());
    await userEvent.click(screen.getByRole('button', {name: 'Draft my protocol'}));
    const wait = await screen.findByText(READING);
    await waitFor(() => expect(wait).toHaveFocus());
    expect(screen.queryByText(DRAFTING)).toBeNull();
    fake.state = draftState({draft: asked({request_id: fake.posts[0].request_id as string})});
    await act(() => reread());
    const heading = await title();
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByText(LEAD)).toBeInTheDocument();
    expect(screen.getByText(IDEA)).toBeInTheDocument();
    expect(screen.queryByLabelText('Your question or idea')).toBeNull();
    expect(screen.queryByText(/^Write a question or an idea/)).toBeNull();
    expect(startTextOf('p1')).toBe('');
  });

  it('each question says its type in plain words, when to choose it, what it assumes, and carries its own terms', async () => {
    mountDraft({state: {draft: asked()}});
    await title();
    const [first, second, third] = items();
    expect(items()).toHaveLength(3);
    expect(within(first).getByRole('heading', {level: 4, name: CANDIDATES[0].question})).toBeInTheDocument();
    expect(first).toHaveTextContent('Interventions');
    expect(first).toHaveTextContent('Whether a treatment or another action works, and how safe it is.');
    for (const [label, value] of [
      ['Choose this if you want to know:', CANDIDATES[0].choose_if],
      ['It assumes:', CANDIDATES[0].assumes],
    ]) {
      expect(within(first).getByText(label).tagName).toBe('DT');
      expect(within(first).getByText(value).tagName).toBe('DD');
    }
    const terms = '"chronic low back pain" AND "exercise"';
    await userEvent.click(reviews(first));
    await userEvent.click(reviews(second));
    expect(within(first).getByText(terms)).toBeInTheDocument();
    expect(within(first).getByRole('group', {name: 'Look for existing reviews'})).toBeInTheDocument();
    expect(within(first).getByRole('link', {name: /PubMed/})).toHaveAttribute('href', expect.stringContaining(encodeURIComponent(terms)));
    expect(within(second).getByRole('link', {name: /PubMed/})).toHaveAttribute(
      'href',
      expect.stringContaining(encodeURIComponent('"low back pain"')),
    );
    expect(within(second).queryByRole('link', {name: /OSF/})).toBeNull();
    // No terms, no links.
    expect(within(third).queryByRole('link')).toBeNull();
    expect(within(third).queryByText('Look for existing reviews')).toBeNull();
    expect(draftFrom()).toHaveLength(3);
    expect(draftFrom()[1]).toHaveAccessibleDescription(CANDIDATES[1].question);
    expect(document.querySelector('[lang]')).toBeNull();
  });

  it('a question and its button stand together, and the reviews come after, closed', async () => {
    mountDraft({state: {draft: asked()}});
    await title();
    const [first] = items();
    const inOrder = [
      within(first).getByRole('heading', {name: CANDIDATES[0].question}),
      within(first).getByText('Interventions'),
      within(first).getByText('Choose this if you want to know:'),
      within(first).getByText('It assumes:'),
      within(first).getByRole('button', {name: 'Draft from this question'}),
      reviews(first),
    ];
    for (let i = 1; i < inOrder.length; i++) {
      expect(inOrder[i - 1].compareDocumentPosition(inOrder[i]) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    }
    // Each label close to its own text, the two groups apart.
    const [chooseIf, assumes] = [inOrder[2], inOrder[3]].map((label) => label.parentElement!);
    expect(chooseIf).not.toBe(assumes);
    expect(chooseIf).toContainElement(within(first).getByText(CANDIDATES[0].choose_if));
    expect(chooseIf).toHaveClass('space-y-0.5');
    expect(chooseIf.parentElement).toHaveClass('space-y-2');

    expect(reviews(first)).toHaveAttribute('aria-expanded', 'false');
    expect(reviews(first)).toHaveAccessibleDescription(CANDIDATES[0].question);
    expect(within(first).queryByRole('link')).toBeNull();
    reviews(first).focus();
    await userEvent.keyboard('{Enter}');
    expect(reviews(first)).toHaveAttribute('aria-expanded', 'true');
    const opened = document.getElementById(reviews(first).getAttribute('aria-controls')!)!;
    expect(within(opened).getAllByRole('link').length).toBeGreaterThan(0);
    await userEvent.keyboard('{Enter}');
    expect(within(first).queryByRole('link')).toBeNull();
  });

  it.each([
    ['no draft can start', {engine_problem: 'PROTOCOL_DRAFT_LIMIT' as const}, false],
    ['a start is on its way', {}, true],
  ])('the reviews can still be opened when %s', async (_name, state, press) => {
    mountDraft({state: {draft: asked(), ...state}});
    await title();
    let release = () => {};
    if (press) {
      const held = new Promise<void>((resolve) => (release = resolve));
      server.use(http.post('*/api/v1/projects/p1/protocol/draft', async () => void (await held)));
      await userEvent.click(draftFrom()[0]);
      await waitFor(() => expect(ownWords()).toBeDisabled());
    } else {
      expect(screen.queryByRole('button', {name: 'Draft from this question'})).toBeNull();
    }
    const [first] = items();
    await userEvent.click(reviews(first));
    expect(within(first).getAllByRole('link').length).toBeGreaterThan(0);
    release();
  });

  it('shows no score, rank or count', async () => {
    mountDraft({state: {draft: asked()}});
    await title();
    const page = document.body.cloneNode(true) as HTMLElement;
    expect(page).toHaveTextContent(CANDIDATES[0].question);
    let text = page.textContent ?? '';
    for (const candidate of CANDIDATES) for (const own of [candidate.question, candidate.choose_if, candidate.assumes]) text = text.replaceAll(own, '');
    // A review type's own name is not a count of studies.
    text = text.replaceAll('Qualitative studies', '');
    expect(text).not.toMatch(/score|rank|best|recommended|studies|%/i);
    expect(screen.getByRole('list', {name: TITLE}).tagName).toBe('UL');
  });

  it('draft from a question sends its choice, and waits', async () => {
    const draft = asked();
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const {fake} = mountDraft({state: {draft}});
    await title();
    // The POST is held, then falls through to the fake.
    server.use(http.post('*/api/v1/projects/p1/protocol/draft', async () => void (await held)));
    await userEvent.click(draftFrom()[1]);
    // On its way: every button here is off.
    await waitFor(() => expect(ownWords()).toBeDisabled());
    for (const button of [...draftFrom(), change(), fillButton()]) expect(button).toBeDisabled();
    release();
    const wait = await screen.findByText(DRAFTING);
    await waitFor(() => expect(wait).toHaveFocus());
    expect(fake.posts).toEqual([{request_id: expect.any(String), choice: {draft_id: draft.id, index: 1}}]);
    expect(startTextOf('p1')).toBe('');
  });

  it('own words sends the idea as a draft that does not ask', async () => {
    const {fake} = mountDraft({state: {draft: asked()}});
    await title();
    await userEvent.click(ownWords());
    await screen.findByText(DRAFTING);
    expect(fake.posts).toEqual([{text: IDEA, request_id: expect.any(String), kind: 'draft'}]);
  });

  it('change my idea puts the text back, and back shows the questions again', async () => {
    const {fake} = mountDraft({state: {draft: asked()}});
    await title();
    await userEvent.click(change());
    expect(await box()).toHaveValue(IDEA);
    await waitFor(async () => expect(await box()).toHaveFocus());
    expect(screen.queryByRole('heading', {name: TITLE})).toBeNull();
    await typeIn('another idea');
    await userEvent.click(screen.getByRole('button', {name: 'Back to the questions'}));
    await waitFor(async () => expect(await title()).toHaveFocus());
    await userEvent.click(change());
    // Another text is held: it stays.
    expect(await box()).toHaveValue('another idea');
    expect(fake.posts).toHaveLength(0);
  });

  it.each([
    ['untouched', IDEA, ''],
    ['edited', 'another idea', 'another idea'],
  ])('back to the questions with the idea %s: only an edit is still held', async (_name, typed, held) => {
    mountDraft({state: {draft: asked()}});
    await title();
    await userEvent.click(change());
    await typeIn(typed);
    await userEvent.click(screen.getByRole('button', {name: 'Back to the questions'}));
    await title();
    expect(startTextOf('p1')).toBe(held);
  });

  it('back to the questions, then by hand: the review question is left empty', async () => {
    mountDraft({state: {draft: asked()}});
    await title();
    await userEvent.click(change());
    await userEvent.click(screen.getByRole('button', {name: 'Back to the questions'}));
    await title();
    await userEvent.click(fillButton());
    expect(await screen.findByLabelText('Review question')).toHaveValue('');
  });

  it('a new start ends the change: the box waits, with no way back', async () => {
    const {fake} = mountDraft({state: {draft: asked()}});
    await title();
    await userEvent.click(change());
    await waitFor(() => expect(screen.getByRole('button', {name: 'Draft my protocol'})).toBeEnabled());
    await userEvent.click(screen.getByRole('button', {name: 'Draft my protocol'}));
    await screen.findByText(DRAFTING);
    expect(fake.posts).toEqual([{text: IDEA, request_id: expect.any(String), kind: 'ask'}]);
    expect(useStartTextStore.getState().changing).toEqual({});
    expect(screen.queryByRole('button', {name: 'Back to the questions'})).toBeNull();
  });

  it.each([
    ['fails', () => failedChoice(), 'The AI took too long. Your text is kept. You can start over.'],
    ['gives nothing', () => failedChoice({status: 'nothing', error_code: null}), 'The AI found nothing it could fill. Add some detail, or fill it in yourself.'],
  ])('a choice that %s shows the same questions and why, with the focus there', async (_name, after, sentence) => {
    const {fake, reread} = mountDraft({state: {draft: asked({ask: askOf('asked-1')})}});
    await title();
    await userEvent.click(draftFrom()[0]);
    await screen.findByText(DRAFTING);
    fake.state = draftState({draft: {...after(), request_id: fake.posts[0].request_id as string}});
    await act(() => reread());
    const why = await screen.findByText(sentence);
    await waitFor(() => expect(why).toHaveFocus());
    expect(items()).toHaveLength(3);
    expect(fake.posts).toHaveLength(1);
  });

  it('a choice that is refused shows the same questions and why', async () => {
    const {fake} = mountDraft({state: {draft: asked()}});
    await title();
    fake.post = {status: 429, code: 'RATE_LIMITED'};
    await userEvent.click(draftFrom()[0]);
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many requests. Wait a minute and try again.');
    expect(items()).toHaveLength(3);
    await waitFor(() => expect(ownWords()).toBeEnabled());
    expect(fake.posts).toHaveLength(1);
  });

  it("today's drafts used: the questions stay, the ways on take the buttons' place", async () => {
    mountDraft({state: {draft: asked(), engine_problem: 'PROTOCOL_DRAFT_LIMIT', limit_until: '2099-01-01T00:00:00Z'}});
    await title();
    expect(screen.getByText(/You have used today's AI drafts/)).toBeInTheDocument();
    expect(screen.getByRole('link', {name: 'Add your AI key'})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Connect AI agent'})).toBeInTheDocument();
    expect(items()).toHaveLength(3);
    expect(screen.queryByRole('button', {name: 'Draft from this question'})).toBeNull();
    expect(screen.queryByRole('button', {name: 'Draft from my own words'})).toBeNull();
    expect(change()).toBeEnabled();
    expect(fillButton()).toBeEnabled();
  });

  it.each([
    ['reading', () => aDraft({reading: true}), READING],
    ['asked', () => asked(), TITLE],
    ['a failed choice', () => failedChoice(), 'The AI took too long. Your text is kept. You can start over.'],
    ['ended', () => aDraft({status: 'asked', ask: null, input_text: IDEA}), ENDED],
  ])('a remount in %s draws the same', async (_name, make, seen) => {
    mountDraft({state: {draft: make()}});
    await screen.findByText(seen);
    const toggle = screen.getByRole('button', {name: 'toggle body'});
    const shown = () => document.body.textContent;
    const before = shown();
    await userEvent.click(toggle);
    expect(shown()).not.toContain(seen);
    await userEvent.click(toggle);
    await waitFor(() => expect(shown()).toBe(before));
  });

  it('ended: the sentence is the outcome, and the idea is back in the box', async () => {
    mountDraft({state: {draft: aDraft({status: 'asked', ask: null, input_text: IDEA})}});
    expect(await screen.findByText(ENDED)).toHaveAttribute('data-draft-outcome');
    expect(await box()).toHaveValue(IDEA);
  });

  it('markup in a candidate is shown as text', async () => {
    const marked = {...CANDIDATES[0], question: '<img src=x onerror=alert(1)> **bold**?', choose_if: '[a](http://x.example)', assumes: '<b>b</b>'};
    mountDraft({state: {draft: asked({ask: askOf('asked-1', [marked, CANDIDATES[2]])})}});
    await title();
    const [first] = items();
    for (const text of [marked.question, marked.choose_if, marked.assumes]) expect(within(first).getByText(text)).toBeInTheDocument();
    expect(document.querySelector('img, b, strong')).toBeNull();
    await userEvent.click(reviews(first));
    expect(within(first).getAllByRole('link').length).toBeGreaterThan(0);
    for (const link of within(first).getAllByRole('link')) expect(link.getAttribute('href')).not.toContain('x.example');
  });

  it('an account switch keeps nothing of the change', async () => {
    mountDraft({state: {draft: asked()}});
    await title();
    await userEvent.click(change());
    expect(Object.keys(useStartTextStore.getState().changing)).toEqual(['p1']);
    act(() => clearAllStartText());
    expect(useStartTextStore.getState().changing).toEqual({});
    await title();
  });
});

describe('the questions above the document', () => {
  const more = async () => userEvent.click(await see());

  it('the document opened meanwhile: the line opens them, also with unsaved edits, and change is missing', async () => {
    mountDraft({state: {draft: asked()}});
    await openDocument();
    expect(screen.queryByRole('heading', {name: TITLE})).toBeNull();
    const button = await see();
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(button);
    expect(await screen.findByRole('heading', {level: 2, name: TITLE})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Hide the questions'})).toHaveAttribute('aria-expanded', 'true');
    expect(change()).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Fill it in myself'})).toBeNull();
    await userEvent.type(screen.getByLabelText('Title'), 'Mine');
    await waitFor(() => expect(screen.queryByRole('button', {name: 'Change my idea'})).toBeNull());
    expect(ownWords()).toBeEnabled();
    await userEvent.click(screen.getByRole('button', {name: 'Hide the questions'}));
    expect(screen.queryByRole('heading', {name: TITLE})).toBeNull();
    expect(screen.getByText(WAITING)).toBeInTheDocument();
  });

  // jsdom lays nothing out: the measured proof is in e2e/flows/protocol-ask.ui.e2e.ts.
  it('the opened panel is capped at 60% of the window, and lower in a short one', async () => {
    mountDraft({state: {draft: asked()}});
    await openDocument();
    await more();
    const id = screen.getByRole('button', {name: 'Hide the questions'}).getAttribute('aria-controls');
    expect(document.getElementById(id!)).toHaveClass('max-h-[60vh]', '[@media(max-height:500px)]:max-h-[35vh]', 'overflow-y-auto');
  });

  it('change my idea from there goes back to the start box with the idea', async () => {
    mountDraft({state: {draft: asked()}});
    await openDocument();
    await more();
    await userEvent.click(change());
    expect(await box()).toHaveValue(IDEA);
    expect(screen.getByRole('button', {name: 'Back to the questions'})).toBeInTheDocument();
  });

  it('a choice from there hands the focus to the running line, and its failure to why', async () => {
    const draft = asked({ask: askOf('asked-1')});
    const {fake, reread} = mountDraft({state: {draft}});
    await openDocument();
    await more();
    await userEvent.click(draftFrom()[2]);
    const running = await screen.findByText(RUNNING);
    await waitFor(() => expect(running).toHaveFocus());
    expect(fake.posts).toEqual([{request_id: expect.any(String), choice: {draft_id: 'asked-1', index: 2}}]);
    fake.state = draftState({draft: failedChoice({request_id: fake.posts[0].request_id as string})});
    await act(() => reread());
    const why = await screen.findByText('The AI took too long. Your text is kept. You can start over.');
    await waitFor(() => expect(why).toHaveFocus());
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each([
    ['failed', () => failedChoice()],
    ['gave nothing', () => failedChoice({status: 'nothing', error_code: null})],
  ])('one place for one idea: a choice that %s leaves the questions line, and no kept-text line', async (_name, make) => {
    mountDraft({state: {draft: make()}});
    await openDocument();
    expect(screen.queryByRole('button', {name: 'Dismiss'})).toBeNull();
    // Also with the idea still held.
    act(() => keepStartText('p1', IDEA));
    expect(screen.queryByRole('button', {name: 'Dismiss'})).toBeNull();
  });

  it('one place for one idea: refused, with the idea still held', async () => {
    const {fake} = mountDraft({state: {draft: asked()}});
    await openDocument();
    act(() => keepStartText('p1', IDEA));
    fake.post = {status: 429, code: 'RATE_LIMITED'};
    await more();
    await userEvent.click(draftFrom()[0]);
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many requests.');
    expect(screen.getByText(WAITING)).toBeInTheDocument();
    expect(startTextOf('p1')).toBe(IDEA);
    expect(screen.queryByRole('button', {name: 'Dismiss'})).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('another held text keeps its line beside the questions', async () => {
    mountDraft({state: {draft: asked()}});
    await openDocument();
    act(() => keepStartText('p1', 'another idea'));
    expect(screen.getByRole('button', {name: 'Dismiss'})).toBeInTheDocument();
    expect(screen.getByText(WAITING)).toBeInTheDocument();
  });

  it('a save ends them and the idea is in the kept-text line', async () => {
    const draft = asked();
    const {fake, page, queryClient} = mountDraft({state: {draft}});
    await openDocument();
    fake.state = draftState({draft: {...draft, ask: null}});
    page.externalWrite({review_title: 'Theirs'});
    await act(() => queryClient.refetchQueries({queryKey: protocolKeys.document('p1')}));
    await waitFor(() => expect(screen.queryByText(WAITING)).toBeNull());
    expect(await screen.findByText(ENDED)).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Put it in the review question'})).toBeInTheDocument();
    expect(startTextOf('p1')).toBe(IDEA);
  });
});

describe('the idea, cut to three lines', () => {
  const LONG = 'a long idea '.repeat(40).trim();
  /** jsdom lays nothing out: the paragraph is as tall as `lines` says, and three lines fit. */
  let lines = 3;
  let resized: (() => void)[] = [];
  const Real = globalThis.ResizeObserver;
  beforeEach(() => {
    lines = 3;
    resized = [];
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => lines * 20);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => 60);
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) {
        resized.push(() => callback([], this as unknown as ResizeObserver));
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });
  afterEach(() => {
    globalThis.ResizeObserver = Real;
    vi.restoreAllMocks();
  });
  const more = () => screen.queryByRole('button', {name: 'Show more'});

  it('a text that is cut opens and closes with a button that names it', async () => {
    lines = 6;
    mountDraft({state: {draft: asked({input_text: LONG})}});
    await title();
    const text = screen.getByText(LONG);
    const button = await screen.findByRole('button', {name: 'Show more'});
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveAttribute('aria-controls', text.id);
    expect(text.id).not.toBe('');
    expect(text).toHaveClass('line-clamp-3');
    await userEvent.click(button);
    expect(screen.getByRole('button', {name: 'Show less'})).toHaveAttribute('aria-expanded', 'true');
    expect(text).not.toHaveClass('line-clamp-3');
  });

  it('a text that fits has no button, until a narrower page cuts it', async () => {
    mountDraft({state: {draft: asked({input_text: LONG})}});
    await title();
    expect(screen.getByText(LONG)).toHaveClass('line-clamp-3');
    expect(more()).toBeNull();
    lines = 5;
    act(() => resized.forEach((fire) => fire()));
    expect(more()).toBeInTheDocument();
    lines = 2;
    act(() => resized.forEach((fire) => fire()));
    expect(more()).toBeNull();
  });
});

describe('one start at a time, said where it was pressed', () => {
  const EMPTY_FIELDS = 'Draft the empty fields';
  const TOO_MANY = 'Too many requests. Wait a minute and try again.';
  const toggle = () => screen.getByRole('button', {name: /(See|Hide) the questions/});

  /** The next POSTs wait until released, and are then answered by the fake. */
  function holdPosts() {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(http.post('*/api/v1/projects/p1/protocol/draft', async () => void (await held)));
    return () => act(async () => release());
  }

  /** The document by hand, another text held beside the questions, the panel open. */
  async function both(post: PostAnswer | null = null) {
    // The bar's Versions button, where a finished start would send the focus.
    const view = mountDraft({state: {draft: asked()}, beside: <button id={VERSIONS_BUTTON_ID}>Versions</button>});
    await openDocument();
    act(() => keepStartText('p1', 'another idea'));
    await userEvent.click(await see());
    view.fake.post = post;
    return view;
  }

  it('a question on its way: the kept text cannot be drafted too', async () => {
    const {fake} = await both();
    const release = holdPosts();
    await userEvent.click(draftFrom()[0]);
    expect(screen.getByRole('button', {name: EMPTY_FIELDS})).toBeDisabled();
    await release();
    await screen.findByText(RUNNING);
    expect(fake.posts).toHaveLength(1);
  });

  it('the kept text on its way: every start of the questions is off', async () => {
    const {fake} = await both();
    const release = holdPosts();
    await userEvent.click(screen.getByRole('button', {name: EMPTY_FIELDS}));
    await waitFor(() => expect(ownWords()).toBeDisabled());
    for (const button of draftFrom()) expect(button).toBeDisabled();
    await release();
    await screen.findByText(RUNNING);
    expect(fake.posts).toHaveLength(1);
  });

  it('a refused kept text is said by its toast, not over the questions', async () => {
    await both({status: 429, code: 'RATE_LIMITED'});
    await userEvent.click(screen.getByRole('button', {name: EMPTY_FIELDS}));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(TOO_MANY));
    await waitFor(() => expect(screen.getByRole('button', {name: EMPTY_FIELDS})).toBeEnabled());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('drafting the kept text takes back what the questions were refused', async () => {
    const {fake} = await both({status: 429, code: 'RATE_LIMITED'});
    await userEvent.click(draftFrom()[0]);
    expect(await screen.findByRole('alert')).toHaveTextContent(TOO_MANY);
    fake.post = null;
    // As the server keeps them: the questions stay beside the draft that runs.
    fake.onPost = (body) => {
      fake.state = draftState({draft: aDraft({request_id: body.request_id}), kept: asked()});
    };
    await userEvent.click(screen.getByRole('button', {name: EMPTY_FIELDS}));
    await screen.findByText(RUNNING);
    await title();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it("a colleague's draft runs: the author's questions can be read, and start nothing", async () => {
    const theirs = aDraft({mine: false, author_name: 'Ana', request_id: null});
    // Written by hand since the questions were asked, and not saved: they still stand.
    const kept = asked({ask: askOf('asked-1', CANDIDATES, 99)});
    const {fake} = mountDraft({values: {review_title: 'Mine'}, empty: false, state: {draft: theirs, kept}});
    await userEvent.click(await see());
    await title();
    for (const button of [...draftFrom(), ownWords(), change()]) expect(button).toBeDisabled();
    await userEvent.click(draftFrom()[0]);
    await userEvent.click(ownWords());
    expect(fake.posts).toHaveLength(0);
  });

  it.each([
    ['question', () => draftFrom()[0]],
    ['own words', ownWords],
  ])('a refused %s is said over the questions, with no toast', async (_name, button) => {
    await both({status: 429, code: 'RATE_LIMITED'});
    await userEvent.click(button());
    expect(await screen.findByRole('alert')).toHaveTextContent(TOO_MANY);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('a refusal that arrives with the panel hidden opens it', async () => {
    await both({status: 429, code: 'RATE_LIMITED'});
    const release = holdPosts();
    await userEvent.click(draftFrom()[0]);
    await userEvent.click(toggle());
    expect(screen.queryByRole('heading', {name: TITLE})).toBeNull();
    await release();
    expect(await screen.findByRole('alert')).toHaveTextContent(TOO_MANY);
    expect(toggle()).toHaveAttribute('aria-expanded', 'true');
  });

  it.each([
    ['a chosen question', () => draftFrom()[0]],
    ['the kept text', () => screen.getByRole('button', {name: EMPTY_FIELDS})],
  ])('typing while %s is on its way keeps the focus in the field', async (_name, button) => {
    await both();
    const release = holdPosts();
    await userEvent.click(button());
    const field = screen.getByLabelText('Title');
    await userEvent.type(field, 'Mine');
    await release();
    await screen.findByText(RUNNING);
    expect(field).toHaveFocus();
  });

  it('typing while the kept text is answered at once keeps the focus too', async () => {
    const {fake} = await both();
    fake.onPost = (body) => {
      fake.state = draftState({draft: aDraft({request_id: body.request_id, status: 'failed', error_code: 'TIMEOUT'})});
    };
    const release = holdPosts();
    await userEvent.click(screen.getByRole('button', {name: EMPTY_FIELDS}));
    const field = screen.getByLabelText('Title');
    await userEvent.type(field, 'Mine');
    await release();
    await waitFor(() => expect(screen.getByRole('button', {name: EMPTY_FIELDS})).toBeEnabled());
    expect(field).toHaveFocus();
  });

  it('in the box, there is no way back while the text is on its way', async () => {
    mountDraft({state: {draft: asked()}});
    await title();
    await userEvent.click(change());
    await waitFor(() => expect(screen.getByRole('button', {name: 'Draft my protocol'})).toBeEnabled());
    const release = holdPosts();
    await userEvent.click(screen.getByRole('button', {name: 'Draft my protocol'}));
    expect(screen.getByRole('button', {name: 'Back to the questions'})).toBeDisabled();
    await release();
    await screen.findByText(DRAFTING);
  });

  it("in the box, the form's refusal is not said again over the questions", async () => {
    const {fake} = mountDraft({state: {draft: asked()}});
    await title();
    await userEvent.click(change());
    await waitFor(() => expect(screen.getByRole('button', {name: 'Draft my protocol'})).toBeEnabled());
    fake.post = {status: 429, code: 'RATE_LIMITED'};
    await userEvent.click(screen.getByRole('button', {name: 'Draft my protocol'}));
    expect(await screen.findByRole('alert')).toHaveTextContent(TOO_MANY);
    await userEvent.click(screen.getByRole('button', {name: 'Back to the questions'}));
    await title();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('the previous API', () => {
  it.each([
    ['the box', {}, () => previousDraftState(), /^Drafts run on Claude Sonnet 5\.6/],
    ['the wait', {}, () => previousDraftState({draft: aDraft()}), DRAFTING],
    ['done', {values: {review_title: 'Old'}, empty: false}, () => previousDraftState({draft: aDraft({status: 'done', version: 3, filled: ['review_title']})}), /^Drafted with AI/],
  ] as const)('the page of today: %s', async (_name, options, state, seen) => {
    mountDraft({...options, prepare: (f) => (f.state = state())});
    await screen.findByText(seen);
    expect(screen.queryByText(READING)).toBeNull();
    expect(screen.queryByText(WAITING)).toBeNull();
    expect(screen.queryByRole('heading', {name: TITLE})).toBeNull();
    expect(screen.queryByRole('button', {name: 'See the questions'})).toBeNull();
    expect(screen.queryByRole('button', {name: 'Back to the questions'})).toBeNull();
  });
});
