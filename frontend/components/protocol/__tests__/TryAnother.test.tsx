/** "Try another question", under the review question: the link, its panel and every way it comes back. */
import {act, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http} from 'msw';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));
import {toast} from 'sonner';

import {fieldId} from '@/lib/protocol/fields';
import {protocolKeys} from '@/lib/query-keys/protocol';
import type {ProtocolDraft, ProtocolDraftState} from '@/services/protocolDraftService';
import {anyStartText, clearAllStartText, keepStartText, startTextOf, useDismissedDrafts} from '@/stores/protocolStartText';
import {aDraft, anAgain, draftState, previousDraftState} from '@/test/helpers/protocolDraft';
import {server} from '@/test/mocks/server';

import {HOUR, mountDraft, onAMovableClock} from './draftPage';

beforeEach(() => {
  clearAllStartText();
  useDismissedDrafts.setState({ownerId: null, ids: []});
});

const QUESTION = 'protocol_metadata.review_question';
const LINK = 'Try another question';
const LEAD = 'The AI can suggest other questions from your idea. Nothing in the protocol changes until you draft from one.';
const SUGGEST = 'Suggest questions';
const AGAIN = 'Suggest again';
const WAITING = 'Looking for other questions. You can leave this page; it goes on.';
const TITLE = 'Other questions your idea could be';
const TITLE_LEAD = 'Drafting from one replaces the text an earlier draft from an idea wrote. What you or a colleague changed stays.';
const OWN = 'Draft from my own words';
const OWN_NOTE = 'This also replaces that text.';
const FAILED = 'The AI could not suggest other questions.';
const NOTHING = 'The AI gave back nothing it could use, so nothing was changed.';
const REDRAWING = 'The AI is drafting again. It replaces only text that an earlier draft from an idea wrote.';
const SCREENING = 'Screening has begun, so nothing was replaced.';
const IDEA = 'Do statins help?';
const FREE = new Date(2026, 11, 27, 14, 5).toISOString();
const NO_QUESTIONS = "You have used today's question suggestions. The next is free Dec 27, 2:05 PM.";

const CANDIDATES = [
  {
    question: 'Do statins prevent a first stroke in adults?',
    review_type: 'interventional',
    condition: 'stroke',
    keywords: ['statins'],
    choose_if: 'whether they work',
    assumes: 'adults without a past stroke',
  },
  {
    question: 'How have statins and stroke been studied?',
    review_type: 'scoping',
    condition: '',
    keywords: [],
    choose_if: 'what there is',
    assumes: 'the field is broad',
  },
] as const;

const askOf = (draftId = crypto.randomUUID()) => ({
  draft_id: draftId,
  version: 3,
  candidates: CANDIDATES as unknown as NonNullable<ProtocolDraft['ask']>['candidates'],
});

/** The offer, under an id no other test reads past. */
const offer = (over: Parameters<typeof anAgain>[0] = {}) => anAgain({draft_id: crypto.randomUUID(), ...over});
const offered = (over: Parameters<typeof anAgain>[0] = {}, state: Partial<ProtocolDraftState> = {}) => ({
  again: offer(over),
  ...state,
});

function mount(args: Parameters<typeof mountDraft>[0] = {}) {
  return mountDraft({
    values: {review_title: 'Old', [QUESTION]: 'Do statins prevent stroke?'},
    empty: false,
    options: {aiFields: [QUESTION]},
    ...args,
    state: args.state ?? offered(),
  });
}

const link = () => screen.findByRole('button', {name: LINK});
const noLink = () => expect(screen.queryByRole('button', {name: LINK})).toBeNull();
const idea = () => screen.getByRole('textbox', {name: 'Your idea'});
const question = () => document.getElementById(fieldId(QUESTION)) as HTMLTextAreaElement;
const open = async () => userEvent.click(await link());
const press = (name: string) => userEvent.click(screen.getByRole('button', {name}));
const settled = async (queryClient: ReturnType<typeof mountDraft>['queryClient']) => {
  await waitFor(() => expect(queryClient.getQueryData(protocolKeys.draft('p1'))).toBeDefined());
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
};
const suggestion = (over: Parameters<typeof aDraft>[0] = {}) => aDraft({kind: 'suggest', ...over});
const redraw = (over: Parameters<typeof aDraft>[0] = {}) => aDraft({kind: 'draft', replaces: true, ...over});

describe('try another question', () => {
  it('is under the review question, for its author only', async () => {
    const view = mount();
    const button = await link();
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(question().compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(LEAD)).toBeNull();
    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(LEAD)).toBeInTheDocument();
    expect(idea()).toHaveValue(IDEA);
    await press('Close');
    expect(screen.queryByText(LEAD)).toBeNull();
    expect(button).toHaveFocus();
    view.unmount();

    for (const args of [{state: {}}, {options: {aiFields: []}}]) {
      const {queryClient, unmount} = mount(args);
      await screen.findByDisplayValue('Old');
      await settled(queryClient);
      noLink();
      unmount();
    }
  });

  it('a reader has no link', async () => {
    const {page, queryClient} = mount();
    await link();
    const read = {...page.read(), can_edit: false};
    act(() => void queryClient.setQueryData(protocolKeys.document('p1'), read));
    await waitFor(noLink);
  });

  it('goes while the question is being edited, and comes back; another unsaved edit does not hide it', async () => {
    mount();
    await link();
    await userEvent.type(screen.getByLabelText('Title'), ' and more');
    expect(screen.getByRole('button', {name: LINK})).toBeInTheDocument();
    await userEvent.type(question(), 'x');
    noLink();
    await userEvent.type(question(), '{Backspace}');
    expect(await link()).toBeInTheDocument();
  });

  it('suggest sends the idea as typed, and drafts nothing', async () => {
    const again = offer();
    const {fake} = mount({state: {again}});
    await open();
    await userEvent.clear(idea());
    expect(screen.getByRole('button', {name: SUGGEST})).toBeDisabled();
    await userEvent.type(idea(), 'Statins and dementia');
    expect(anyStartText()).toBe(true);
    await press(SUGGEST);
    await screen.findByText(WAITING);
    expect(fake.posts).toEqual([
      {text: 'Statins and dementia', request_id: expect.any(String), kind: 'suggest', again: again.draft_id},
    ]);
    // The server has it: nothing is left to warn about.
    expect(anyStartText()).toBe(false);
  });

  it('999 characters at most', async () => {
    mount();
    await open();
    expect(idea()).toHaveAttribute('maxLength', '999');
    expect(screen.getByText(`${IDEA.length} / 999`)).toBeInTheDocument();
    await userEvent.type(idea(), '!');
    expect(screen.getByText(`${IDEA.length + 1} / 999`)).toBeInTheDocument();
  });

  it('waits, then shows two or three questions, and the title has the focus', async () => {
    const again = offer();
    const {fake, reread} = mount({state: {again}});
    await open();
    await press(SUGGEST);
    const line = await screen.findByText(WAITING);
    await waitFor(() => expect(line).toHaveFocus());
    expect(screen.queryByRole('textbox', {name: 'Your idea'})).toBeNull();
    const done = suggestion({status: 'asked', request_id: fake.posts[0].request_id});
    fake.state = draftState({draft: done, again: {...again, ask: askOf()}});
    await act(() => reread());
    const title = await screen.findByRole('heading', {name: TITLE});
    await waitFor(() => expect(title).toHaveFocus());
    expect(screen.getByText(TITLE_LEAD)).toBeInTheDocument();
    expect(screen.getAllByRole('button', {name: 'Draft from this question'})).toHaveLength(2);
    expect(screen.queryByText(WAITING)).toBeNull();
  });

  it('my running suggestion opens the panel by itself', async () => {
    mount({state: offered({}, {draft: suggestion()})});
    expect(await screen.findByText(WAITING)).toBeInTheDocument();
    expect(screen.getByRole('button', {name: LINK})).toHaveAttribute('aria-expanded', 'true');
  });

  it('closing holds until there is another draft to reconsider', async () => {
    const again = offer({ask: askOf()});
    const {fake, reread} = mount({state: {again}});
    await screen.findByRole('heading', {name: TITLE});
    await press(LINK);
    expect(screen.queryByRole('heading', {name: TITLE})).toBeNull();
    fake.state = draftState({again: {...again, ask: askOf()}});
    await act(() => reread());
    expect(screen.queryByRole('heading', {name: TITLE})).toBeNull();
    fake.state = draftState({again: offer({ask: askOf()})});
    await act(() => reread());
    expect(await screen.findByRole('heading', {name: TITLE})).toBeInTheDocument();
  });

  it('Change my idea shows the form with the idea, and sends nothing', async () => {
    const {fake, unmount} = mount({state: offered({ask: askOf()})});
    await screen.findByRole('heading', {name: TITLE});
    await press('Change my idea');
    expect(idea()).toHaveValue(IDEA);
    expect(idea()).toHaveFocus();
    expect(screen.getByRole('button', {name: SUGGEST})).toBeInTheDocument();
    expect(fake.posts).toEqual([]);
    unmount();
  });

  it('draft from a question sends the choice and what it reconsiders, and the running line takes the focus', async () => {
    const ask = askOf();
    const again = offer({ask});
    const {fake} = mount({state: {again}});
    await screen.findByRole('heading', {name: TITLE});
    fake.onPost = (body) =>
      (fake.state = draftState({draft: redraw({request_id: body.request_id})}));
    await userEvent.click(screen.getAllByRole('button', {name: 'Draft from this question'})[1]);
    const line = await screen.findByText(REDRAWING);
    await waitFor(() => expect(line).toHaveFocus());
    noLink();
    expect(screen.queryByRole('heading', {name: TITLE})).toBeNull();
    expect(fake.posts).toEqual([
      {request_id: expect.any(String), choice: {draft_id: ask.draft_id, index: 1}, again: again.draft_id},
    ]);
  });

  it('every control is off while a start is on its way', async () => {
    const {fake} = mount({state: offered({ask: askOf()})});
    await screen.findByRole('heading', {name: TITLE});
    fake.post = {status: 429};
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    // Answers only once released, then as the fake does.
    server.use(http.post('*/api/v1/projects/p1/protocol/draft', async () => void (await held)));
    await press(OWN);
    for (const name of [LINK, OWN, 'Change my idea', 'Close']) {
      expect(screen.getByRole('button', {name})).toBeDisabled();
    }
    for (const button of screen.getAllByRole('button', {name: 'Draft from this question'})) expect(button).toBeDisabled();
    release();
  });

  it('the idea and Suggest are off while the suggestion is on its way', async () => {
    mount();
    await open();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(http.post('*/api/v1/projects/p1/protocol/draft', async () => void (await held)));
    await press(SUGGEST);
    expect(idea()).toBeDisabled();
    expect(screen.getByRole('button', {name: SUGGEST})).toBeDisabled();
    release();
  });

  it('a failed suggestion says why, and own words are not asked again', async () => {
    const again = offer();
    const {fake} = mount({state: {again, draft: suggestion({status: 'failed', error_code: 'DRAFT_FAILED'})}});
    expect(await screen.findByText(FAILED)).toBeInTheDocument();
    expect(screen.getByText(OWN_NOTE)).toBeInTheDocument();
    expect(screen.getByRole('button', {name: AGAIN})).toBeInTheDocument();
    await press(OWN);
    await waitFor(() => expect(fake.posts).toHaveLength(1));
    expect(fake.posts).toEqual([{text: IDEA, request_id: expect.any(String), kind: 'draft', again: again.draft_id}]);
  });

  it('a suggestion that took too long says that', async () => {
    mount({state: offered({}, {draft: suggestion({status: 'failed', error_code: 'TIMEOUT'})})});
    expect(await screen.findByText('The AI took too long.')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: AGAIN})).toBeInTheDocument();
  });

  it('a refused suggestion says why, and can be asked again', async () => {
    const {fake} = mount();
    await open();
    fake.post = {status: 429};
    await press(SUGGEST);
    const reason = await screen.findByText('Too many requests. Wait a minute and try again.');
    expect(reason).toHaveAttribute('role', 'status');
    // The same button, under its new name: the focus stays on it.
    expect(screen.getByRole('button', {name: AGAIN})).toHaveFocus();
    expect(screen.getByRole('button', {name: OWN})).toBeInTheDocument();
  });

  it('no question left: the time, own words, no suggest button', async () => {
    mount({state: offered({questions_until: FREE}, {draft: suggestion({status: 'failed', error_code: 'PROTOCOL_QUESTION_LIMIT'})})});
    expect(await screen.findByText(NO_QUESTIONS)).toBeInTheDocument();
    expect(screen.queryByText(FAILED)).toBeNull();
    expect(screen.getByRole('button', {name: OWN})).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: SUGGEST})).toBeNull();
    expect(screen.queryByRole('button', {name: AGAIN})).toBeNull();
  });

  it('no question left: asks again once the time has come, without a reload', async () => {
    const again = offer();
    const inAnHour = new Date(Date.now() + HOUR).toISOString();
    await onAMovableClock(async (pass) => {
      const {fake} = mount({state: {again: {...again, questions_until: inAnHour}}});
      await open();
      expect(screen.queryByRole('button', {name: SUGGEST})).toBeNull();
      fake.state = draftState({again});
      await pass(HOUR + 1000);
      expect(await screen.findByRole('button', {name: SUGGEST})).toBeInTheDocument();
    });
  });

  it('a suggestion refused for the question limit says the time once', async () => {
    const again = offer();
    const {fake} = mount({state: {again}});
    await open();
    fake.post = {status: 429, code: 'PROTOCOL_QUESTION_LIMIT', details: {limit_until: FREE}};
    fake.onPost = () => (fake.state = draftState({again: {...again, questions_until: FREE}}));
    await press(SUGGEST);
    expect(await screen.findAllByText(NO_QUESTIONS)).toHaveLength(1);
    expect(screen.queryByRole('button', {name: AGAIN})).toBeNull();
    expect(screen.getByRole('button', {name: OWN})).toBeInTheDocument();
  });

  it('drafts used up: suggesting works, drafting says until when', async () => {
    const limited = {engine_problem: 'PROTOCOL_DRAFT_LIMIT', limit_until: FREE} as const;
    const again = offer();
    const {fake, reread} = mount({state: {...limited, again}});
    await open();
    expect(screen.getByRole('button', {name: SUGGEST})).toBeEnabled();
    fake.state = draftState({...limited, again: {...again, ask: askOf()}});
    await act(() => reread());
    expect(await screen.findByText(/^You have used today's AI drafts\. You can start another one after Dec 27, 2:05 PM/)).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: OWN})).toBeNull();
    expect(screen.queryByRole('button', {name: 'Draft from this question'})).toBeNull();
  });

  it('with no engine: why and the way on, and no button that would be refused', async () => {
    mount({state: offered({}, {engine_problem: 'MISSING_API_KEY', draft: suggestion({status: 'failed', error_code: 'MISSING_API_KEY'})})});
    expect(await screen.findByRole('button', {name: 'Connect AI agent'})).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: OWN})).toBeNull();
    expect(screen.queryByRole('button', {name: SUGGEST})).toBeNull();
    expect(screen.queryByRole('button', {name: AGAIN})).toBeNull();
  });

  it('a failed redraw opens it again with the same questions and why', async () => {
    const ask = askOf();
    const again = offer({ask});
    const {fake, reread} = mount({state: {again}});
    await screen.findByRole('heading', {name: TITLE});
    fake.onPost = (body) => (fake.state = draftState({draft: redraw({request_id: body.request_id})}));
    await userEvent.click(screen.getAllByRole('button', {name: 'Draft from this question'})[0]);
    await screen.findByText(REDRAWING);
    fake.state = draftState({draft: redraw({status: 'failed', error_code: 'TIMEOUT', request_id: fake.posts[0].request_id}), again});
    await act(() => reread());
    // Said over the questions, which are what there is to do next.
    const why = await screen.findByText('The AI took too long. Nothing in the protocol changed. You can draft from a question again.');
    await waitFor(() => expect(why).toHaveFocus());
    expect(screen.getByRole('heading', {name: TITLE})).toBeInTheDocument();
  });

  it.each([
    ['with questions', true],
    ['with own words', false],
  ])('a redraw that gave nothing says so there, also after a remount (%s)', async (_name, asked) => {
    const state = offered(asked ? {ask: askOf()} : {}, {draft: redraw({status: 'nothing'})});
    for (const _ of [1, 2]) {
      const {unmount} = mount({state});
      expect(await screen.findAllByText(NOTHING)).toHaveLength(1);
      expect(screen.getByRole('button', {name: LINK})).toHaveAttribute('aria-expanded', 'true');
      expect(screen.queryByRole('heading', {name: TITLE}) !== null).toBe(asked);
      expect(screen.getByRole('button', {name: OWN})).toBeInTheDocument();
      unmount();
    }
  });

  it('my failed redraw kept beside a colleague\'s later draft is still said', async () => {
    mount({state: offered({}, {draft: aDraft({mine: false, status: 'failed', error_code: 'TIMEOUT'}), kept: redraw({status: 'nothing'})})});
    expect(await screen.findByText(NOTHING)).toBeInTheDocument();
  });

  it('refused because screening began: the link goes and the reason is said', async () => {
    const {fake} = mount({state: offered({ask: askOf()})});
    await screen.findByRole('heading', {name: TITLE});
    fake.post = {status: 409, code: 'SCREENING_BEGUN'};
    fake.onPost = () => (fake.state = draftState());
    await userEvent.click(screen.getAllByRole('button', {name: 'Draft from this question'})[0]);
    const reason = await screen.findByText(SCREENING);
    await waitFor(() => expect(reason).toHaveFocus());
    noLink();
    expect(screen.queryByRole('heading', {name: TITLE})).toBeNull();
  });

  it('marked final: the link and an open panel go; withdrawn: the link comes back', async () => {
    const state = offered();
    const {page, fake} = mount({state});
    await open();
    expect(screen.getByText(LEAD)).toBeInTheDocument();
    // The server's own rule: nothing is offered on a final protocol.
    page.duringSave(() => (fake.state = draftState({})));
    await press('mark final');
    await waitFor(noLink);
    expect(screen.queryByText(LEAD)).toBeNull();
    page.duringSave(() => (fake.state = draftState(state)));
    await press('mark withdrawn');
    expect(await link()).toBeInTheDocument();
  });

  it('refused because a colleague marked it: the link goes', async () => {
    const {page, fake} = mount();
    await link();
    page.externalMark('final');
    page.duringSave(() => (fake.state = draftState({})));
    await press('mark final');
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Someone changed the protocol or its mark meanwhile, so nothing was recorded. The page now shows the latest.',
      ),
    );
    await waitFor(noLink);
    expect(page.marks()).toEqual(['final']);
  });

  it.each(['form', 'waiting', 'questions', 'failed'] as const)('a remount draws the same: %s', async (name) => {
    const state = {
      form: offered(),
      waiting: offered({}, {draft: suggestion()}),
      questions: offered({ask: askOf()}),
      failed: offered({}, {draft: suggestion({status: 'failed', error_code: 'TIMEOUT'})}),
    }[name];
    const first = mount({state});
    await link();
    if (name === 'form') {
      await open();
      await userEvent.type(idea(), ' and dementia');
    }
    await settled(first.queryClient);
    const markup = () => screen.getByTestId('try-another').textContent;
    const value = () => screen.queryByRole<HTMLTextAreaElement>('textbox', {name: 'Your idea'})?.value;
    const before = [markup(), value()];
    first.unmount();
    const second = mount({state});
    await link();
    await settled(second.queryClient);
    expect([markup(), value()]).toEqual(before);
    if (name === 'form') expect(value()).toBe(`${IDEA} and dementia`);
  });

  it('typed text survives a colleague\'s draft', async () => {
    const again = offer();
    const {fake, reread} = mount({state: {again}});
    await open();
    await userEvent.type(idea(), ' and dementia');
    fake.state = draftState({draft: aDraft({mine: false})});
    await act(() => reread());
    await waitFor(noLink);
    fake.state = draftState({again});
    await act(() => reread());
    expect(await screen.findByRole('textbox', {name: 'Your idea'})).toHaveValue(`${IDEA} and dementia`);
    expect(startTextOf('p1')).toBe('');
  });

  it.each([false, true])('when the offer ends for good, what was typed waits as any unsent text (suggestion before: %s)', async (before) => {
    const again = offer();
    const {fake, reread} = mount({state: {again}});
    await open();
    let done: ProtocolDraft | null = null;
    if (before) {
      await press(SUGGEST);
      await screen.findByText(WAITING);
      done = suggestion({status: 'asked', request_id: fake.posts[0].request_id});
      fake.state = draftState({draft: done, again: {...again, ask: askOf()}});
      await act(() => reread());
      await screen.findByRole('heading', {name: TITLE});
      await press('Change my idea');
    }
    await userEvent.type(idea(), ' and dementia');
    fake.state = draftState(done ? {draft: {...done, input_text: IDEA}} : {});
    await act(() => reread());
    await waitFor(noLink);
    await waitFor(() => expect(startTextOf('p1')).toBe(`${IDEA} and dementia`));
    expect(screen.getByRole('button', {name: 'Dismiss'})).toBeInTheDocument();
  });

  const RUNNING_DRAFT = 'The AI is drafting the empty fields. What you fill in stays.';
  const BACK = 'Back to the questions';
  const MINE = `${IDEA} and dementia`;

  /** Suggest, have it answered, and type into the idea behind "Change my idea". */
  async function changedAfterSuggestion() {
    const again = offer();
    const view = mount({state: {again}});
    await open();
    await press(SUGGEST);
    await screen.findByText(WAITING);
    const request_id = view.fake.posts[0].request_id;
    const done = suggestion({status: 'asked', request_id});
    view.fake.state = draftState({draft: done, again: {...again, ask: askOf()}});
    await act(() => view.reread());
    await screen.findByRole('heading', {name: TITLE});
    await press('Change my idea');
    await userEvent.type(idea(), ' and dementia');
    /** The offer ends, and the same read gives the suggestion's old idea back. */
    const end = async () => {
      view.fake.state = draftState({draft: {...done, input_text: IDEA}});
      await act(() => view.reread());
      await waitFor(noLink);
    };
    return {...view, again, done, end};
  }

  it('what was typed last wins over the idea the ended suggestion gives back', async () => {
    const {end, done, reread} = await changedAfterSuggestion();
    await end();
    await waitFor(() => expect(startTextOf('p1')).toBe(MINE));
    expect(startTextOf('p1:again')).toBe('');
    expect(screen.getByRole('button', {name: 'Dismiss'})).toBeInTheDocument();
    expect(useDismissedDrafts.getState().ids.includes(done.id) || localStorage.getItem('prumo:protocol-draft-dismissed')?.includes(done.id)).toBe(true);
    await press('Dismiss');
    await act(() => reread());
    expect(startTextOf('p1')).toBe('');
  });

  it('typed and undone: a dismissed idea stays away, after a new read and after a remount', async () => {
    const {end, reread, fake, unmount} = await changedAfterSuggestion();
    await userEvent.type(idea(), '{Backspace>13}');
    expect(startTextOf('p1:again')).toBe(IDEA);
    await end();
    await waitFor(() => expect(startTextOf('p1:again')).toBe(''));
    await press('Dismiss');
    await act(() => reread());
    expect(startTextOf('p1')).toBe('');
    const state = fake.state;
    unmount();
    const again = mount({state});
    await settled(again.queryClient);
    expect(startTextOf('p1')).toBe('');
    expect(screen.queryByRole('button', {name: 'Dismiss'})).toBeNull();
  });

  it('other text of mine in the box stays, and what was typed for another question waits for it to empty', async () => {
    const {end} = await changedAfterSuggestion();
    act(() => keepStartText('p1', 'My other text'));
    await end();
    expect(startTextOf('p1')).toBe('My other text');
    expect(startTextOf('p1:again')).toBe(MINE);
    await press('Dismiss');
    await waitFor(() => expect(startTextOf('p1')).toBe(MINE));
    expect(startTextOf('p1:again')).toBe('');
  });

  it('Back shows the questions again and keeps what was typed', async () => {
    mount({state: offered({ask: askOf()})});
    await screen.findByRole('heading', {name: TITLE});
    expect(screen.queryByRole('button', {name: BACK})).toBeNull();
    await press('Change my idea');
    await userEvent.type(idea(), ' and dementia');
    await press(BACK);
    const title = screen.getByRole('heading', {name: TITLE});
    expect(title).toHaveFocus();
    await press('Change my idea');
    expect(idea()).toHaveValue(MINE);
  });

  it('Back leads out of a failed suggestion to the questions already paid for', async () => {
    mount({state: offered({ask: askOf()}, {draft: suggestion({status: 'failed', error_code: 'TIMEOUT'})})});
    await screen.findByRole('textbox', {name: 'Your idea'});
    await press(BACK);
    expect(screen.getByRole('heading', {name: TITLE})).toHaveFocus();
  });

  it('the link is seen as one without hovering it', async () => {
    mount();
    expect(await link()).toHaveClass('underline');
  });

  it('the note about own words comes right after its button, before Back', async () => {
    mount({state: offered({ask: askOf()}, {draft: suggestion({status: 'failed', error_code: 'TIMEOUT'})})});
    await screen.findByRole('textbox', {name: 'Your idea'});
    const follows = (first: Element, second: Element) => first.compareDocumentPosition(second) === Node.DOCUMENT_POSITION_FOLLOWING;
    const note = screen.getByText(OWN_NOTE);
    expect(follows(screen.getByRole('button', {name: OWN}), note)).toBe(true);
    expect(follows(note, screen.getByRole('button', {name: BACK}))).toBe(true);
  });

  it.each([
    ["a colleague's draft starts", () => draftState({draft: aDraft({mine: false})}), 'line'],
    ['screening begins', () => draftState(), 'field'],
  ] as const)('the panel goes from under the focus when %s', async (_name, state, where) => {
    const {fake, reread} = mount();
    await open();
    idea().focus();
    fake.state = state();
    await act(() => reread());
    await waitFor(noLink);
    await waitFor(() => expect(where === 'line' ? screen.getByText(RUNNING_DRAFT) : question()).toHaveFocus());
  });

  it('the focus is not moved when it was elsewhere as the panel went', async () => {
    const {fake, reread, queryClient} = mount();
    await open();
    screen.getByLabelText('Title').focus();
    fake.state = draftState();
    await act(() => reread());
    await waitFor(noLink);
    await settled(queryClient);
    expect(screen.getByLabelText('Title')).toHaveFocus();
  });

  it('a redraw answered already finished leaves the focus on the review question', async () => {
    const ask = askOf();
    const {fake} = mount({state: offered({ask})});
    await screen.findByRole('heading', {name: TITLE});
    fake.onPost = (body) =>
      (fake.state = draftState({draft: redraw({status: 'done', request_id: body.request_id, version: 3}), again: offer()}));
    await userEvent.click(screen.getAllByRole('button', {name: 'Draft from this question'})[0]);
    await waitFor(() => expect(screen.queryByRole('heading', {name: TITLE})).toBeNull());
    await waitFor(() => expect(question()).toHaveFocus());
  });

  it.each(['failed', 'nothing'] as const)('after a redraw answered %s with the offer still there, a later end takes no focus', async (status) => {
    const again = offer({ask: askOf()});
    const {fake, reread, queryClient} = mount({state: {again}});
    await screen.findByRole('heading', {name: TITLE});
    fake.onPost = (body) =>
      (fake.state = draftState({draft: redraw({status, error_code: status === 'failed' ? 'TIMEOUT' : null, request_id: body.request_id}), again}));
    await userEvent.click(screen.getAllByRole('button', {name: 'Draft from this question'})[0]);
    await settled(queryClient);
    // Long after: the person is nowhere in particular when the offer goes.
    act(() => (document.activeElement as HTMLElement).blur());
    fake.state = draftState();
    await act(() => reread());
    await waitFor(noLink);
    await settled(queryClient);
    expect(document.body).toHaveFocus();
  });

  it('Back leaves a refused start behind', async () => {
    const {fake} = mount({state: offered({ask: askOf()})});
    await screen.findByRole('heading', {name: TITLE});
    await press('Change my idea');
    fake.post = {status: 429};
    await press(SUGGEST);
    await screen.findByText('Too many requests. Wait a minute and try again.');
    await press(BACK);
    screen.getByRole('heading', {name: TITLE});
    expect(screen.queryByText('Too many requests. Wait a minute and try again.')).toBeNull();
  });

  it('a failed suggestion over the questions does not offer to start over', async () => {
    mount({state: offered({ask: askOf()}, {draft: suggestion({status: 'failed', error_code: 'TIMEOUT'})})});
    await screen.findByRole('textbox', {name: 'Your idea'});
    await press(BACK);
    expect(screen.getByText('The AI took too long. Nothing in the protocol changed. You can draft from a question again.')).toBeInTheDocument();
    expect(screen.queryByText(/start over/)).toBeNull();
  });

  it('a failure that arrives while the panel is closed opens it', async () => {
    const again = offer();
    const {fake, reread} = mount({state: {again}});
    await open();
    await press(SUGGEST);
    await screen.findByText(WAITING);
    await press(LINK);
    expect(screen.queryByText(WAITING)).toBeNull();
    const failed = suggestion({status: 'failed', error_code: 'TIMEOUT', request_id: fake.posts[0].request_id});
    fake.state = draftState({draft: failed, again});
    await act(() => reread());
    expect(await screen.findByText('The AI took too long.')).toBeInTheDocument();
    // Closed with the failure read, it stays closed.
    await press(LINK);
    await act(() => reread());
    expect(screen.queryByText('The AI took too long.')).toBeNull();
  });

  it('a refused start is not said under the question while the question is being edited', async () => {
    const {fake} = mount();
    await open();
    fake.post = {status: 429};
    await press(SUGGEST);
    await screen.findByText('Too many requests. Wait a minute and try again.');
    await userEvent.type(question(), 'x');
    noLink();
    expect(screen.queryByText('Too many requests. Wait a minute and try again.')).toBeNull();
  });

  it('an idea the person emptied stays empty after a remount', async () => {
    const state = offered();
    const first = mount({state});
    await open();
    await userEvent.clear(idea());
    first.unmount();
    mount({state});
    // The panel was open and stays so.
    expect(await screen.findByRole('textbox', {name: 'Your idea'})).toHaveValue('');
  });

  it('a save elsewhere keeps the questions and the open panel', async () => {
    const again = offer({ask: askOf()});
    const {page, fake, queryClient} = mount({state: {again}});
    await screen.findByRole('heading', {name: TITLE});
    page.externalWrite({review_title: 'Saved elsewhere'});
    fake.state = draftState({again: {...again, version: page.versions()}});
    await act(() => queryClient.refetchQueries({queryKey: protocolKeys.document('p1')}));
    await screen.findByDisplayValue('Saved elsewhere');
    await settled(queryClient);
    expect(screen.getByRole('heading', {name: TITLE})).toBeInTheDocument();
  });

  it('a newer version reads the state once, and the link goes when it is no longer offered', async () => {
    const again = offer();
    const {page, fake, queryClient} = mount({state: {again}});
    await link();
    await settled(queryClient);
    const save = async (title: string) => {
      page.externalWrite({review_title: title});
      await act(() => queryClient.refetchQueries({queryKey: protocolKeys.document('p1')}));
      await screen.findByDisplayValue(title);
      await settled(queryClient);
    };
    // The server still answers with the version it was read at: once is enough for that one.
    let reads = fake.reads;
    await save('One');
    await save('Two');
    expect(fake.reads - reads).toBe(1);
    // It catches up, so a later save is news again, and this time nothing is offered.
    fake.state = draftState({again: {...again, version: page.versions()}});
    await act(() => queryClient.refetchQueries({queryKey: protocolKeys.draft('p1')}));
    await settled(queryClient);
    reads = fake.reads;
    fake.state = draftState();
    await save('Three');
    expect(fake.reads - reads).toBe(1);
    await waitFor(noLink);
  });

  it('a second tab that redrew: the old question is refused and the panel follows', async () => {
    const {fake} = mount({state: offered({ask: askOf()})});
    await screen.findByRole('heading', {name: TITLE});
    fake.post = {status: 409, code: 'DRAFTED_AGAIN'};
    fake.onPost = () => (fake.state = draftState(offered({idea: 'Statins and dementia'})));
    await userEvent.click(screen.getAllByRole('button', {name: 'Draft from this question'})[0]);
    expect(await screen.findByText('The protocol was drafted again meanwhile, so nothing was replaced.')).toBeInTheDocument();
    expect(idea()).toHaveValue('Statins and dementia');
    expect(screen.queryByRole('heading', {name: TITLE})).toBeNull();
  });

  it('shows no score, rank or recommendation', async () => {
    mount({state: offered({ask: askOf()})});
    await screen.findByRole('heading', {name: TITLE});
    const panel = screen.getByTestId('try-another');
    expect(within(panel).getByText(CANDIDATES[0].question)).toBeInTheDocument();
    expect(panel.textContent).not.toMatch(/score|rank|recommend|best|%/i);
  });

  it('the previous API: no link, no panel, and the field holds what it did', async () => {
    const {queryClient} = mount({prepare: (fake) => (fake.state = previousDraftState())});
    await settled(queryClient);
    noLink();
    expect(screen.queryByTestId('try-another')).toBeNull();
    // Label row, the text area: nothing under them.
    expect([...question().parentElement!.children].map((child) => child.tagName)).toEqual(['DIV', 'TEXTAREA']);
  });
});
