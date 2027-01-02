/** What a person meets when things go wrong on the way: lost answers, no network, no storage, slow reads. */
import {onlineManager} from '@tanstack/react-query';
import {act, fireEvent, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {toast} from 'sonner';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {protocolKeys} from '@/lib/query-keys/protocol';
import {clearAllStartText, keepStartText, startTextOf, useDismissedDrafts} from '@/stores/protocolStartText';
import {aDraft, draftState} from '@/test/helpers/protocolDraft';
import {server} from '@/test/mocks/server';

import {box, draftButton, fillButton, mountDraft, typeIn} from './draftPage';

const TEXT = 'Do statins help?';
const WAIT = /This can take a few minutes, at most about 10./;
const NOT_STARTED = 'Could not start the draft. Your text is kept.';
const TOOK_LONG = 'The AI took too long. Your text is kept. You can start over.';
const SOMEONE = 'Someone started this protocol while you were writing. Your text is kept.';
const RUNNING = 'The AI is drafting the empty fields. What you fill in stays.';
const ALREADY = 'This text was already drafted. See Versions.';
const DONE = /^Drafted with AI: 2 fields/;
const realSetItem = localStorage.setItem;
const storage = (setItem: Storage['setItem']) => Object.defineProperty(localStorage, 'setItem', {value: setItem, configurable: true, writable: true});

beforeEach(() => {
  clearAllStartText();
  useDismissedDrafts.setState({ownerId: null, ids: []});
  vi.mocked(toast.error).mockClear();
});
afterEach(() => {
  storage(realSetItem);
  onlineManager.setOnline(true);
});

type Page = ReturnType<typeof mountDraft>;
/** The draft lands: the server writes a version and answers done. */
function land({page, fake}: Page, over: Parameters<typeof aDraft>[0] = {}) {
  page.externalWrite({review_title: 'AI title', condition_studied: 'AI condition'});
  fake.state = draftState({draft: aDraft({status: 'done', version: page.versions(), filled: ['review_title', 'condition_studied'], ...over})});
}
const failedDraft = (input_text = TEXT, over: Parameters<typeof aDraft>[0] = {}) =>
  aDraft({status: 'failed', error_code: 'TIMEOUT', input_text, ...over});
const ready = () => waitFor(() => expect(draftButton()).toBeEnabled());
async function send(text = TEXT) {
  await typeIn(text);
  await ready();
  await userEvent.click(draftButton());
}
const pause = () => act(() => new Promise((resolve) => setTimeout(resolve, 40)));

describe('a POST whose answer never comes', () => {
  it.each([['offline', 'offline'], ['timeout', {status: 408}], ['500', {status: 500}]] as const)(
    '%s, but the draft runs: the wait, no sentence, the text is the server\'s',
    async (_name, answer) => {
      const view = mountDraft({prepare: (f) => (f.post = answer)});
      view.fake.onPost = ({request_id}) => (view.fake.state = draftState({draft: aDraft({request_id})}));
      await send();
      expect(await screen.findByText(WAIT)).toBeInTheDocument();
      expect(screen.queryByText(NOT_STARTED)).toBeNull();
      expect(startTextOf('p1')).toBe('');
      land(view);
      await act(() => view.reread());
      expect(await screen.findByText(DONE)).toBeInTheDocument();
      expect(screen.queryByText(SOMEONE)).toBeNull();
      expect(screen.queryByRole('button', {name: 'Draft the empty fields'})).toBeNull();
    },
  );

  it('the state still shows nothing, then my draft appears: the sentence goes and the text is released', async () => {
    const view = mountDraft({prepare: (f) => (f.post = 'offline')});
    await send();
    expect(await screen.findByText(NOT_STARTED)).toBeInTheDocument();
    view.fake.state = draftState({draft: aDraft({request_id: view.fake.posts[0].request_id})});
    await act(() => view.reread());
    expect(await screen.findByText(WAIT)).toBeInTheDocument();
    expect(startTextOf('p1')).toBe('');
  });

  it('then the draft fails with my text: one sentence, and clearing it keeps it gone', async () => {
    const view = mountDraft({prepare: (f) => (f.post = 'offline')});
    await send();
    view.fake.state = draftState({draft: failedDraft(TEXT, {request_id: view.fake.posts[0].request_id})});
    await act(() => view.reread());
    expect(await screen.findByText(TOOK_LONG)).toBeInTheDocument();
    expect(screen.queryByText(NOT_STARTED)).toBeNull();
    await typeIn('');
    await act(() => view.reread());
    await pause();
    expect(await box()).toHaveValue('');
  });

  it('an old finished draft of mine is not taken for the one just sent', async () => {
    const old = aDraft({status: 'done', version: 2, filled: ['review_title']});
    mountDraft({empty: false, state: {draft: old}, prepare: (f) => (f.post = 'offline'), values: {review_title: 'Old'}});
    keepStartText('p1', TEXT);
    await userEvent.click(await screen.findByRole('button', {name: 'Draft the empty fields'}));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(NOT_STARTED));
    expect(startTextOf('p1')).toBe(TEXT);
  });

  it('never says Someone about my own draft, also when I typed more meanwhile', async () => {
    let release = () => {};
    const view = mountDraft();
    server.use(
      http.post('*/api/v1/projects/p1/protocol/draft', async ({request}) => {
        const {request_id} = (await request.json()) as {request_id: string};
        await new Promise<void>((resolve) => (release = resolve));
        view.fake.state = draftState({draft: aDraft({request_id})});
        return HttpResponse.json({ok: true, data: view.fake.state}, {status: 202});
      }),
    );
    await send();
    await userEvent.type(await box(), ' More');
    // Still in flight: the button stays off, so nothing is sent twice.
    expect(draftButton()).toBeDisabled();
    release();
    await screen.findByText(WAIT);
    land(view);
    await act(() => view.reread());
    await screen.findByText(DONE);
    expect(screen.queryByText(SOMEONE)).toBeNull();
    expect(screen.getByText('Your text is kept.')).toBeInTheDocument();
    expect(startTextOf('p1')).toBe(`${TEXT} More`);
  });
});

describe('one request id per text', () => {
  const lost = async (view: Page, text = TEXT) => {
    view.fake.post = 'offline';
    view.fake.failReads = true;
    await send(text);
    await screen.findByText(NOT_STARTED);
    view.fake.failReads = false;
    view.fake.post = null;
  };

  it('answer and look both lost, the draft runs, the same text again: the same id, no refusal', async () => {
    const view = mountDraft();
    await lost(view);
    const [{request_id}] = view.fake.posts;
    view.fake.state = draftState({draft: aDraft({request_id})});
    await userEvent.click(draftButton());
    expect(await screen.findByText(WAIT)).toBeInTheDocument();
    expect(view.fake.posts).toEqual([
      {text: TEXT, request_id, kind: 'ask'},
      {text: TEXT, request_id, kind: 'ask'},
    ]);
    expect(startTextOf('p1')).toBe('');
    expect(screen.queryByText('Your text is kept.')).toBeNull();
  });

  it('the same, and the run is already over: the text is not offered again', async () => {
    const view = mountDraft();
    await lost(view);
    const [{request_id}] = view.fake.posts;
    land(view, {request_id});
    await userEvent.click(draftButton());
    expect(await screen.findByText(DONE)).toBeInTheDocument();
    expect(view.fake.posts[1].request_id).toBe(request_id);
    expect(startTextOf('p1')).toBe('');
    expect(screen.queryByRole('button', {name: 'Draft the empty fields'})).toBeNull();
  });

  it('the protocol has moved on since: the answer still names my draft, and the text goes', async () => {
    keepStartText('p1', TEXT);
    const view = mountDraft({empty: false, values: {review_title: 'Old'}, prepare: (f) => (f.post = 'offline')});
    const again = () => screen.findByRole('button', {name: 'Draft the empty fields'});
    await userEvent.click(await again());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(NOT_STARTED));
    view.fake.post = null;
    view.fake.onPost = ({request_id}) =>
      (view.fake.state = draftState({kept: aDraft({request_id, status: 'done', version: 1, filled: ['review_title']})}));
    await userEvent.click(await again());
    await waitFor(() => expect(startTextOf('p1')).toBe(''));
    expect(screen.queryByRole('button', {name: 'Dismiss'})).toBeNull();
    const said = await screen.findByText(ALREADY);
    await waitFor(() => expect(said).toHaveFocus());
    // The click is answered: a colleague's later draft does not take the focus from where I type.
    const question = screen.getByLabelText('Review question');
    act(() => question.focus());
    view.fake.state = draftState({draft: aDraft({mine: false})});
    await act(() => view.reread());
    await screen.findByText(RUNNING);
    expect(question).toHaveFocus();
    expect(screen.queryByText(ALREADY)).toBeNull();
  });

  it('the same from the empty page: says so with the focus, until I type', async () => {
    const view = mountDraft();
    await lost(view);
    const [{request_id}] = view.fake.posts;
    view.fake.state = draftState({kept: aDraft({request_id, status: 'done', version: 2})});
    await userEvent.click(draftButton());
    const said = await screen.findByText(ALREADY);
    await waitFor(() => expect(said).toHaveFocus());
    expect(await box()).toHaveValue('');
    await userEvent.type(await box(), 'N');
    expect(screen.queryByText(ALREADY)).toBeNull();
    expect(await box()).toHaveFocus();
  });

  it('after a 409 the same text keeps its id, a changed one gets its own, and the first is still known', async () => {
    const view = mountDraft({prepare: (f) => (f.post = {status: 409})});
    await send();
    await screen.findByText(NOT_STARTED);
    for (const text of [TEXT, `${TEXT} More`, TEXT]) {
      const {length} = view.fake.posts;
      await send(text);
      await waitFor(() => expect(view.fake.posts).toHaveLength(length + 1));
      await screen.findByText(NOT_STARTED);
    }
    const [first, same, changed, back] = view.fake.posts.map((post) => post.request_id);
    expect([same, back]).toEqual([first, first]);
    expect(changed).not.toBe(first);
  });

  it('another draft of mine proves nothing about the text I sent', async () => {
    const view = mountDraft();
    view.fake.post = {status: 502};
    view.fake.onPost = () => (view.fake.state = draftState({draft: aDraft()}));
    await send();
    expect(await screen.findByText(WAIT)).toBeInTheDocument();
    expect(startTextOf('p1')).toBe(TEXT);
    view.fake.state = draftState({draft: failedDraft('Text of my other device')});
    await act(() => view.reread());
    expect(await box()).toHaveValue(TEXT);
    expect(screen.queryByText(TOOK_LONG)).toBeNull();
    expect(screen.getByText(NOT_STARTED)).toBeInTheDocument();
  });

  it('starting over after a failure is a new request', async () => {
    const view = mountDraft();
    await send();
    await screen.findByText(WAIT);
    const [{request_id}] = view.fake.posts;
    view.fake.state = draftState({draft: failedDraft(TEXT, {request_id})});
    await act(() => view.reread());
    await screen.findByText(TOOK_LONG);
    await userEvent.click(draftButton());
    await screen.findByText(WAIT);
    expect(view.fake.posts[1].text).toBe(TEXT);
    expect(view.fake.posts[1].request_id).not.toBe(request_id);
  });

  it.each([true, false])('another tab started the same returned text over (empty protocol: %s): this one lets go of it', async (empty) => {
    const failed = failedDraft();
    const view = mountDraft({empty, values: empty ? {} : {review_title: 'Old'}, state: {draft: failed}});
    await screen.findByText(TOOK_LONG);
    // Both tabs ask for the start over of a failed draft under that draft's own id.
    view.fake.state = draftState({draft: aDraft({request_id: failed.id})});
    await act(() => view.reread());
    await waitFor(() => expect(startTextOf('p1')).toBe(''));
    land(view, {request_id: failed.id});
    await act(() => view.reread());
    expect(await screen.findByText(DONE)).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Draft the empty fields'})).toBeNull();
  });

  it('another tab started it over twice while I looked away: my click finds the last run, not a third', async () => {
    const failed = failedDraft();
    const view = mountDraft({state: {draft: failed}});
    await screen.findByText(TOOK_LONG);
    const second = failedDraft(TEXT, {request_id: failed.id});
    view.fake.onPost = () => (view.fake.state = draftState({draft: aDraft({request_id: second.id}), kept: second}));
    await userEvent.click(draftButton());
    await screen.findByText(WAIT);
    expect(startTextOf('p1')).toBe('');
    expect(screen.queryByText('Your text is kept.')).toBeNull();
  });

  it('two tabs start the same returned text over: one request', async () => {
    const failed = failedDraft();
    const view = mountDraft({state: {draft: failed}});
    await screen.findByText(TOOK_LONG);
    await userEvent.click(draftButton());
    await screen.findByText(WAIT);
    expect(view.fake.posts).toEqual([{text: TEXT, request_id: failed.id, kind: 'ask'}]);
  });
});

describe('a text that comes back to the box', () => {
  /** My draft failed; the first read is late, so I type and clear before its text arrives. */
  async function returnedAfterTyping() {
    const view = mountDraft({state: {draft: failedDraft('Sent S')}, prepare: (f) => (f.failReads = true)});
    await userEvent.type(await box(), 'Mine');
    view.fake.failReads = false;
    await act(() => view.reread());
    await pause();
    return view;
  }

  it('what is typed after it is kept and sent', async () => {
    const view = await returnedAfterTyping();
    await userEvent.clear(await box());
    await act(() => view.reread());
    await waitFor(async () => expect(await box()).toHaveValue('Sent S'));
    await userEvent.type(await box(), ' and a new idea');
    expect(await box()).toHaveValue('Sent S and a new idea');
    expect(startTextOf('p1')).toBe('Sent S and a new idea');
    await userEvent.click(draftButton());
    await screen.findByText(WAIT);
    expect(view.fake.posts.map((post) => post.text)).toEqual(['Sent S and a new idea']);
  });

  it('its sentence is not said over another text, nor over an edited one', async () => {
    const view = await returnedAfterTyping();
    expect(await box()).toHaveValue('Mine');
    expect(screen.queryByText(TOOK_LONG)).toBeNull();
    await userEvent.clear(await box());
    await act(() => view.reread());
    expect(await screen.findByText(TOOK_LONG)).toBeInTheDocument();
    await userEvent.type(await box(), '!');
    expect(screen.queryByText(TOOK_LONG)).toBeNull();
  });

  it('an edited one that is then cleared does not come back', async () => {
    const view = mountDraft({state: {draft: failedDraft()}});
    await screen.findByText(TOOK_LONG);
    await userEvent.type(await box(), '!');
    await typeIn('');
    await act(() => view.reread());
    await pause();
    expect(await box()).toHaveValue('');
  });
});

describe('the draft is done and the page has not read it yet', () => {
  const DOC = '*/api/v1/projects/p1/protocol';

  it('keeps the wait until the document is in, and never shows the box in between', async () => {
    const view = mountDraft();
    await send();
    await screen.findByText(WAIT);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(http.get(DOC, async () => {
      await held;
      return HttpResponse.json({ok: true, data: view.page.read()});
    }));
    land(view);
    await act(() => view.reread());
    await pause();
    expect(screen.getByText(WAIT)).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Draft my protocol'})).toBeNull();
    release();
    expect(await screen.findByText(DONE)).toBeInTheDocument();
  });

  it('when that read fails, says so and checks again', async () => {
    const view = mountDraft();
    await send();
    await screen.findByText(WAIT);
    let fail = true;
    server.use(http.get(DOC, () =>
      fail
        ? HttpResponse.json({ok: false, error: {code: 'X', message: 'x'}}, {status: 500})
        : HttpResponse.json({ok: true, data: view.page.read()}),
    ));
    land(view);
    await act(() => view.reread());
    expect(await screen.findByText('The draft is in, but the page could not read it.')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Draft my protocol'})).toBeNull();
    fail = false;
    await userEvent.click(screen.getByRole('button', {name: 'Check again'}));
    expect(await screen.findByText(DONE)).toBeInTheDocument();
  });
});

describe('an earlier read of the protocol failed, and the one that brings the draft is on its way', () => {
  const UNREAD = 'The draft is in, but the page could not read it.';
  const DOC = '*/api/v1/projects/p1/protocol';

  it.each([true, false])('says nothing went wrong until that read fails, and checks again (empty protocol: %s)', async (empty) => {
    const view = mountDraft({empty, values: empty ? {} : {review_title: 'Old'}, state: {draft: aDraft()}});
    await screen.findByText(empty ? WAIT : RUNNING);
    let fail = true;
    let release = () => {};
    let held = Promise.resolve();
    server.use(http.get(DOC, async () => {
      await held;
      return fail
        ? HttpResponse.json({ok: false, error: {code: 'X', message: 'x'}}, {status: 500})
        : HttpResponse.json({ok: true, data: view.page.read()});
    }));
    await act(() => view.queryClient.refetchQueries({queryKey: protocolKeys.document('p1')}));
    held = new Promise<void>((resolve) => (release = resolve));
    land(view);
    await act(() => view.reread());
    await pause();
    expect(screen.queryByText(UNREAD)).toBeNull();
    expect(screen.getByText(empty ? WAIT : RUNNING)).toBeInTheDocument();
    release();
    expect(await screen.findByText(UNREAD)).toBeInTheDocument();

    held = new Promise<void>((resolve) => (release = resolve));
    fail = false;
    await userEvent.click(screen.getByRole('button', {name: 'Check again'}));
    await waitFor(() => expect(screen.getByText(empty ? WAIT : RUNNING)).toHaveFocus());
    release();
    const line = await screen.findByText(DONE);
    await waitFor(() => expect(line).toHaveFocus());
  });
});

describe('really offline', () => {
  it('the click fails at once with the sentence, and nothing is sent later', async () => {
    const view = mountDraft({prepare: (f) => (f.post = 'offline')});
    await typeIn(TEXT);
    await ready();
    act(() => onlineManager.setOnline(false));
    view.fake.failReads = true;
    await userEvent.click(draftButton());
    expect(await screen.findByText(NOT_STARTED)).toBeInTheDocument();
    act(() => onlineManager.setOnline(true));
    await pause();
    expect(view.fake.posts).toHaveLength(1);
  });

  it('a running draft says it could not check', async () => {
    const view = mountDraft({state: {draft: aDraft()}});
    await screen.findByText(WAIT);
    act(() => onlineManager.setOnline(false));
    view.fake.failReads = true;
    expect(await screen.findByText('Could not check. Trying again.', {}, {timeout: 4000})).toBeInTheDocument();
  });
});

describe('storage that refuses to write', () => {
  const full = () => storage(() => {
    throw new DOMException('full', 'QuotaExceededError');
  });

  it('typing, its limits and Fill it in myself still work', async () => {
    mountDraft();
    await box();
    full();
    await typeIn('x '.repeat(2001));
    expect(await screen.findByText('The review question holds 4,000 characters. You have 4,002.')).toBeInTheDocument();
    await userEvent.click(fillButton());
    expect(await screen.findByRole('button', {name: 'Copy it'})).toBeInTheDocument();
    expect(startTextOf('p1')).toHaveLength(4002);
  });

  it('Fill it in myself still moves a short text into the review question', async () => {
    mountDraft();
    await box();
    full();
    await typeIn(TEXT);
    await userEvent.click(fillButton());
    expect(await screen.findByLabelText('Review question')).toHaveValue(TEXT);
  });

  it('a dropped text stays dropped for this tab', async () => {
    const view = mountDraft({state: {draft: failedDraft()}});
    await waitFor(async () => expect(await box()).toHaveValue(TEXT));
    full();
    await typeIn('');
    await act(() => view.reread());
    await pause();
    expect(await box()).toHaveValue('');
  });
});

describe('where the focus goes when the wait ends', () => {
  it('to the Drafted with AI line, from the box', async () => {
    const view = mountDraft();
    await send();
    const wait = await screen.findByText(WAIT);
    await waitFor(() => expect(wait).toHaveFocus());
    land(view);
    await act(() => view.reread());
    const line = await screen.findByText(DONE);
    await waitFor(() => expect(line).toHaveFocus());
  });

  it('to the failure sentence, from the box', async () => {
    const view = mountDraft();
    await send();
    const wait = await screen.findByText(WAIT);
    await waitFor(() => expect(wait).toHaveFocus());
    view.fake.state = draftState({draft: failedDraft()});
    await act(() => view.reread());
    const sentence = await screen.findByText(TOOK_LONG);
    await waitFor(() => expect(sentence).toHaveFocus());
  });

  it('to the Drafted with AI line, from the notice', async () => {
    keepStartText('p1', TEXT);
    const view = mountDraft({empty: false, values: {review_title: 'Old'}});
    await userEvent.click(await screen.findByRole('button', {name: 'Draft the empty fields'}));
    const running = await screen.findByText('The AI is drafting the empty fields. What you fill in stays.');
    await waitFor(() => expect(running).toHaveFocus());
    land(view);
    await act(() => view.reread());
    const line = await screen.findByText(DONE);
    await waitFor(() => expect(line).toHaveFocus());
  });

  it('stays where the person put it', async () => {
    const view = mountDraft({empty: false, values: {review_title: 'Old'}, state: {draft: aDraft()}});
    await screen.findByText('The AI is drafting the empty fields. What you fill in stays.');
    const question = await screen.findByLabelText('Review question');
    act(() => question.focus());
    land(view);
    await act(() => view.reread());
    await screen.findByText(DONE);
    await pause();
    expect(question).toHaveFocus();
  });
});

describe('small truths', () => {
  it('a state read cancelled by a start is not followed: the old failed text does not come back', async () => {
    const view = mountDraft({state: {draft: failedDraft('Old text')}, prepare: (f) => (f.failReads = true)});
    await typeIn('Mine');
    view.fake.failReads = false;
    await act(() => view.reread());
    // A read answers with what was true before the start, after the start was answered.
    let release = () => {};
    const before = view.fake.state;
    let asked = false;
    server.use(
      http.get('*/api/v1/projects/p1/protocol/draft', async () => {
        asked = true;
        await new Promise<void>((resolve) => (release = resolve));
        return HttpResponse.json({ok: true, data: before});
      }, {once: true}),
    );
    act(() => void view.reread());
    await waitFor(() => expect(asked).toBe(true));
    await userEvent.click(draftButton());
    expect(await screen.findByText(WAIT)).toBeInTheDocument();
    release();
    await pause();
    expect(startTextOf('p1')).toBe('');
    expect(screen.getByText(WAIT)).toBeInTheDocument();
  });

  it('a 409 the re-read does not explain says the draft did not start', async () => {
    mountDraft({prepare: (f) => (f.post = {status: 409})});
    await send();
    expect(await screen.findByText(NOT_STARTED)).toBeInTheDocument();
  });

  it('a 409 because the engine is gone says so, once', async () => {
    keepStartText('p1', TEXT);
    const view = mountDraft({empty: false, values: {review_title: 'Old'}, prepare: (f) => (f.post = {status: 409})});
    const again = await screen.findByRole('button', {name: 'Draft the empty fields'});
    view.fake.onPost = () => (view.fake.state = draftState({engine_problem: 'MISSING_API_KEY'}));
    await userEvent.click(again);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The AI needs a key from an AI company, such as OpenAI or Anthropic, which charges for use.'));
  });

  it('the failure is said only over the text that failed; another text is not given its sentence', async () => {
    keepStartText('p1', 'My other text');
    const view = mountDraft({empty: false, values: {review_title: 'Old'}, state: {draft: failedDraft('Sent before')}});
    await waitFor(() => expect(view.fake.reads).toBeGreaterThan(0));
    await pause();
    expect(screen.getByText('Your text is kept.')).toBeInTheDocument();
    expect(screen.queryByText(TOOK_LONG)).toBeNull();
    await userEvent.click(screen.getByRole('button', {name: 'Dismiss'}));
    // The text that failed was never shown: it is shown now, with its own sentence.
    await act(() => view.reread());
    expect(await screen.findByText(TOOK_LONG)).toBeInTheDocument();
    expect(startTextOf('p1')).toBe('Sent before');
  });

  it('a text returned to the empty box I am in keeps my focus there', async () => {
    let release = () => {};
    mountDraft({state: {draft: failedDraft()}, prepare: (f) => (f.hold = new Promise<void>((resolve) => (release = resolve)))});
    const before = await box();
    act(() => before.focus());
    release();
    await waitFor(() => expect(before).toHaveValue(TEXT));
    expect(before).toHaveFocus();
  });

  it('says no text is kept when none is', async () => {
    mountDraft({prepare: (f) => (f.failReads = true)});
    expect(await screen.findByText('Could not check for a running draft.')).toBeInTheDocument();
    fireEvent.change(await box(), {target: {value: TEXT}});
    expect(await screen.findByText('Could not check for a running draft. Your text is kept.')).toBeInTheDocument();
  });
});
