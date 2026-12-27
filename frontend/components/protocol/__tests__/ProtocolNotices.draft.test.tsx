/** What the document says about the AI draft, and about a text still waiting. */
import {act, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {toast} from 'sonner';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {fieldId, fieldLabel, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {
  clearAllStartText,
  keepStartText,
  kindFor,
  requestIdOf,
  startTextOf,
  useDismissedDrafts,
  useStartTextStore,
} from '@/stores/protocolStartText';
import {aDraft, anAgain, draftState, previousDraftState} from '@/test/helpers/protocolDraft';
import {server} from '@/test/mocks/server';

import {box, mountDraft} from './draftPage';

beforeEach(() => {
  clearAllStartText();
  useDismissedDrafts.setState({ownerId: null, ids: []});
  vi.mocked(toast.error).mockClear();
});

const RUNNING = 'The AI is drafting the empty fields. What you fill in stays.';
const DONE = 'Drafted with AI: 2 fields. Check each one marked AI draft.';
const PENDING = 'The draft is in. Save or discard your edits to see it.';
const written = {values: {review_title: 'Old'}, empty: false} as const;
const done = (over: Parameters<typeof aDraft>[0] = {}) =>
  aDraft({status: 'done', version: 3, filled: ['review_title', 'condition_studied'], ...over});

describe('the document notices for a draft', () => {
  it('says the AI is drafting, and that a check failed without hiding it', async () => {
    const {fake, reread} = mountDraft({...written, state: {draft: aDraft()}});
    expect(await screen.findByText(RUNNING)).toBeInTheDocument();
    fake.failReads = true;
    await act(() => reread());
    expect(screen.getByText(RUNNING)).toBeInTheDocument();
    expect(await screen.findByText('Could not check. Trying again.')).toBeInTheDocument();
  });

  it('says so when the first check fails, and checks again', async () => {
    const {fake} = mountDraft({...written, prepare: (f) => (f.failReads = true)});
    expect(await screen.findByText('Could not check for a running draft.')).toBeInTheDocument();
    fake.failReads = false;
    await userEvent.click(screen.getByRole('button', {name: 'Check again'}));
    await waitFor(() => expect(screen.queryByText('Could not check for a running draft.')).toBeNull());
  });

  it('says how many fields were drafted, and of those left out, why', async () => {
    const skipped = [
      {key: 'protocol_metadata.funding', reason: 'not_in_text'},
      {key: 'review_rationale', reason: 'too_long'},
      {key: 'protocol_metadata.country', reason: 'not_in_text'},
      {key: 'review_keywords', reason: 'invalid'},
      {key: 'review_type', reason: null},
    ] as const;
    mountDraft({...written, state: {draft: done({skipped: [...skipped]})}});
    const line = await screen.findByText(DONE, {exact: false});
    expect(line).toHaveTextContent(
      `${DONE} Could not fill: Funding, Country. Check your text for them. ` +
        'Too long for the field, so left empty: Rationale. Write a shorter version. ' +
        'Not usable as the AI wrote it, so left empty: Keywords. Fill it in yourself. ' +
        'Could not fill: Review type.',
    );
    expect(screen.queryByText('The review stage is not drafted: set it yourself.', {exact: false})).toBeNull();
  });

  it.each([
    ['too_long', 'Too long for the field, so left empty: Rationale. Write a shorter version.'],
    ['invalid', 'Not usable as the AI wrote it, so left empty: Rationale. Fill it in yourself.'],
  ] as const)('a field left out as %s is not looked for in my text', async (reason, sentence) => {
    mountDraft({...written, state: {draft: done({skipped: [{key: 'review_rationale', reason}]})}});
    const line = await screen.findByText(DONE, {exact: false});
    expect(line).toHaveTextContent(sentence);
    expect(line).not.toHaveTextContent('Check your text');
  });

  it('one field is one field', async () => {
    mountDraft({...written, state: {draft: done({filled: ['review_title']})}});
    expect(await screen.findByText('Drafted with AI: 1 field. Check it: it is marked AI draft.')).toBeInTheDocument();
  });

  it('after a pasted protocol, asks for the review stage', async () => {
    mountDraft({...written, state: {draft: done({source: 'protocol'})}});
    expect(await screen.findByText(DONE, {exact: false})).toHaveTextContent('The review stage is not drafted: set it yourself.');
  });

  it('with unsaved edits, says the draft is in and changes nothing on screen', async () => {
    const {page, fake, reread} = mountDraft({...written, state: {draft: aDraft()}});
    const title = await screen.findByLabelText('Title');
    await userEvent.clear(title);
    await userEvent.type(title, 'Mine');
    page.externalWrite({review_title: 'AI title'});
    fake.state = draftState({draft: done({version: page.versions()})});
    await act(() => reread());
    expect(await screen.findByText(PENDING)).toBeInTheDocument();
    expect(screen.queryByText(DONE, {exact: false})).toBeNull();
    expect(title).toHaveValue('Mine');
  });

  it('shows nothing once a newer version exists', async () => {
    const {fake, reread} = mountDraft({...written, state: {draft: done()}});
    await screen.findByText(DONE, {exact: false});
    fake.state = draftState();
    await act(() => reread());
    await waitFor(() => expect(screen.queryByText(DONE, {exact: false})).toBeNull());
  });

  it('a draft older than the version on screen says nothing', async () => {
    const {reread, fake} = mountDraft({...written, state: {draft: done({version: 2})}});
    await act(() => reread());
    await waitFor(() => expect(fake.reads).toBeGreaterThan(0));
    expect(screen.queryByText(DONE, {exact: false})).toBeNull();
  });
});

describe('the text still waiting', () => {
  const KEPT = 'Someone started this protocol while you were writing. Your text is kept.';
  const AGAIN = 'Draft the empty fields';
  const PUT = 'Put it in the review question';

  it('the kept text can draft the empty fields; it is one notice, not two', async () => {
    keepStartText('p1', 'Do statins help?');
    const {fake} = mountDraft(written);
    await screen.findByText(KEPT);
    await userEvent.click(await screen.findByRole('button', {name: AGAIN}));
    const line = await screen.findByText(RUNNING);
    await waitFor(() => expect(line).toHaveFocus());
    expect(screen.queryByText(KEPT)).toBeNull();
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(fake.posts).toEqual([{text: 'Do statins help?', request_id: expect.any(String), kind: 'draft'}]);
    expect(startTextOf('p1')).toBe('');
  });

  it('two tabs never pay twice for the same own words: a given-back ask draft keeps one id', async () => {
    const failed = aDraft({status: 'failed', error_code: 'TIMEOUT', kind: 'ask', input_text: 'Do statins help?'});
    const sentByATab = async () => {
      // A tab of its own: nothing this browser's other tab held or dismissed since.
      clearAllStartText();
      useDismissedDrafts.setState({ownerId: null, ids: []});
      localStorage.clear();
      const {fake, unmount} = mountDraft({...written, state: {draft: failed}});
      await userEvent.click(await screen.findByRole('button', {name: AGAIN}));
      await screen.findByText(RUNNING);
      unmount();
      return fake.posts;
    };
    const first = await sentByATab();
    const second = await sentByATab();
    const body = {text: 'Do statins help?', request_id: failed.id, kind: 'draft'};
    expect(first).toEqual([body]);
    expect(second).toEqual([body]);
  });

  it('Dismiss lets go of the id a given-back draft left: the same text later is a new request', async () => {
    const failed = aDraft({status: 'failed', error_code: 'TIMEOUT', kind: 'ask', input_text: 'Do statins help?'});
    const {fake} = mountDraft({...written, state: {draft: failed}});
    await userEvent.click(await screen.findByRole('button', {name: 'Dismiss'}));
    act(() => keepStartText('p1', 'Do statins help?'));
    await userEvent.click(await screen.findByRole('button', {name: AGAIN}));
    await screen.findByText(RUNNING);
    expect(fake.posts).toHaveLength(1);
    expect(fake.posts[0].request_id).not.toBe(failed.id);
  });

  it('Draft the empty fields over a protocol with text sends kind draft', async () => {
    keepStartText('p1', 'Do statins help?');
    const {fake} = mountDraft(written);
    await userEvent.click(await screen.findByRole('button', {name: AGAIN}));
    await screen.findByText(RUNNING);
    expect(fake.posts).toEqual([{text: 'Do statins help?', request_id: expect.any(String), kind: 'draft'}]);
  });

  it('and to the previous API, text and request_id only', async () => {
    keepStartText('p1', 'Do statins help?');
    const {fake} = mountDraft({...written, prepare: (f) => (f.state = previousDraftState())});
    await userEvent.click(await screen.findByRole('button', {name: AGAIN}));
    await screen.findByText(RUNNING);
    expect(fake.posts).toEqual([{text: 'Do statins help?', request_id: expect.any(String)}]);
  });

  it('over a protocol still empty, filled by hand, it may ask', async () => {
    // Too long for the review question, so filling by hand leaves it waiting.
    const text = 'x'.repeat(4001);
    keepStartText('p1', text);
    const {fake} = mountDraft();
    await userEvent.click(await screen.findByRole('button', {name: 'Fill it in myself'}));
    await userEvent.click(await screen.findByRole('button', {name: AGAIN}));
    await waitFor(() => expect(fake.posts).toEqual([{text, request_id: expect.any(String), kind: 'ask'}]));
  });

  it('a first draft over a protocol that holds only a search is not the person\'s own question', async () => {
    const text = 'x'.repeat(4001);
    keepStartText('p1', text);
    const {fake, page, queryClient} = mountDraft({values: {search_strategy: 'statins[tiab]'}});
    await userEvent.click(await screen.findByRole('button', {name: 'Fill it in myself'}));
    server.use(
      http.get('*/api/v1/projects/p1/protocol', () =>
        HttpResponse.json({ok: true, data: {...page.read(), is_empty: false, is_unstarted: true}}),
      ),
    );
    await act(() => queryClient.refetchQueries({queryKey: protocolKeys.document('p1')}));
    await userEvent.click(await screen.findByRole('button', {name: AGAIN}));
    await waitFor(() => expect(fake.posts).toEqual([{text, request_id: expect.any(String), kind: 'ask'}]));
  });

  it('with an unsaved databases edit the questions still offer to change the idea', async () => {
    const draft = aDraft({status: 'asked', input_text: 'exercise and back pain'});
    const candidate = {question: 'Does exercise help?', review_type: 'interventional' as const, condition: '', keywords: [], choose_if: 'a', assumes: 'b'};
    mountDraft({state: {draft: {...draft, ask: {draft_id: draft.id, version: 0, candidates: [candidate]}}}});
    await screen.findByRole('heading', {name: 'Which of these do you mean?'});
    await userEvent.click(screen.getByRole('button', {name: 'Fill it in myself'}));
    await userEvent.type(await screen.findByLabelText('Databases'), 'PubMed{Enter}');
    await userEvent.click(await screen.findByRole('button', {name: 'See the questions'}));
    await userEvent.click(screen.getByRole('button', {name: 'Change my idea'}));
    expect(await box()).toHaveValue('exercise and back pain');
  });

  it.each([true, false])('refused because a draft runs (mine: %s): the running line takes the focus', async (mine) => {
    keepStartText('p1', 'Do statins help?');
    const {fake} = mountDraft({...written, prepare: (f) => (f.post = {status: 409, code: 'PROTOCOL_DRAFT_ACTIVE'})});
    const again = await screen.findByRole('button', {name: AGAIN});
    fake.onPost = () => (fake.state = draftState({draft: aDraft({mine})}));
    await userEvent.click(again);
    const line = await screen.findByText(RUNNING);
    await waitFor(() => expect(line).toHaveFocus());
    expect(toast.error).not.toHaveBeenCalled();
    expect(startTextOf('p1')).toBe('Do statins help?');
  });

  it('a text the review question cannot hold is copied, and kept', async () => {
    const user = userEvent.setup();
    const text = 'x'.repeat(4001);
    keepStartText('p1', text);
    mountDraft(written);
    const copy = await screen.findByRole('button', {name: 'Copy it'});
    expect(screen.queryByRole('button', {name: PUT})).toBeNull();
    await user.click(copy);
    expect(await navigator.clipboard.readText()).toBe(text);
    expect(startTextOf('p1')).toBe(text);
    expect(await screen.findByRole('button', {name: AGAIN})).toBeInTheDocument();
  });

  it('a text of 4,000 characters can still go into the review question', async () => {
    keepStartText('p1', 'x'.repeat(4000));
    mountDraft(written);
    expect(await screen.findByRole('button', {name: PUT})).toBeInTheDocument();
  });

  it('a refused start is said in a toast and keeps the text', async () => {
    keepStartText('p1', 'Do statins help?');
    mountDraft({...written, prepare: (f) => (f.post = {status: 429})});
    await userEvent.click(await screen.findByRole('button', {name: AGAIN}));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Too many requests. Wait a minute and try again.'));
    expect(startTextOf('p1')).toBe('Do statins help?');
  });

  const LIMITED = {engine_problem: 'PROTOCOL_DRAFT_LIMIT', limit_until: new Date(2026, 11, 23, 14, 5).toISOString()} as const;
  const SENTENCE =
    "You have used today's AI drafts. You can start another one after Dec 23, 2:05 PM. A key of your own for your project's AI engine, or for Claude, has no limit.";

  it('a start past the limit says so once, where the button was, and keeps the text', async () => {
    keepStartText('p1', 'Do statins help?');
    const {fake} = mountDraft({...written, prepare: (f) => (f.post = {status: 429, code: 'PROTOCOL_DRAFT_LIMIT'})});
    const again = await screen.findByRole('button', {name: AGAIN});
    fake.onPost = () => (fake.state = draftState(LIMITED));
    await userEvent.click(again);
    const line = await screen.findByText(SENTENCE);
    await waitFor(() => expect(line).toHaveFocus());
    expect(line.closest('[role="status"]')).not.toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', {name: AGAIN})).toBeNull();
    expect(startTextOf('p1')).toBe('Do statins help?');
  });

  it('with the limit reached, one line says until when there is no draft', async () => {
    keepStartText('p1', 'Do statins help?');
    const {fake, reread} = mountDraft({...written, state: LIMITED});
    expect(await screen.findAllByText(SENTENCE)).toHaveLength(1);
    expect(document.body).toHaveFocus();
    fake.state = draftState();
    await act(() => reread());
    expect(await screen.findByRole('button', {name: AGAIN})).toBeInTheDocument();
    expect(screen.queryByText(SENTENCE)).toBeNull();
  });

  it.each([
    ['a draft runs', {...LIMITED, draft: aDraft({mine: false})}, 'Do statins help?'],
    ['the engine is the problem', {engine_problem: 'MISSING_API_KEY' as const}, 'Do statins help?'],
    ['the text is over 60,000', LIMITED, 'x'.repeat(60_001)],
    ['no text waits', LIMITED, ''],
  ])('says nothing of a limit while %s', async (_name, state, text) => {
    if (text) keepStartText('p1', text);
    const {fake} = mountDraft({...written, state});
    await waitFor(() => expect(fake.reads).toBeGreaterThan(0));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByText(/^You have used today's AI drafts/)).toBeNull();
  });

  it.each([
    ['a draft runs', {draft: aDraft({mine: false})}, 'Do statins help?'],
    ['the engine cannot be used', {engine_problem: 'MISSING_API_KEY' as const}, 'Do statins help?'],
    ['the text is over 60,000', {}, 'x'.repeat(60_001)],
  ])('offers no draft while %s', async (_name, state, text) => {
    keepStartText('p1', text);
    const {fake} = mountDraft({...written, state});
    await screen.findByRole('button', {name: 'Dismiss'});
    await waitFor(() => expect(fake.reads).toBeGreaterThan(0));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByRole('button', {name: AGAIN})).toBeNull();
  });

  it('after a failure the kept text says why, and can be drafted again', async () => {
    const {fake} = mountDraft({...written, state: {draft: aDraft({status: 'failed', error_code: 'TIMEOUT', input_text: 'Do statins help?'})}});
    expect(await screen.findByText('The AI took too long. Your text is kept. You can start over.')).toBeInTheDocument();
    expect(screen.queryByText(KEPT)).toBeNull();
    await userEvent.click(screen.getByRole('button', {name: AGAIN}));
    await screen.findByText(RUNNING);
    expect(fake.posts).toEqual([{text: 'Do statins help?', request_id: expect.any(String), kind: 'draft'}]);
  });

  it('offers my kept text beside a colleague\'s running draft', async () => {
    mountDraft({
      ...written,
      state: {draft: aDraft({mine: false}), kept: aDraft({status: 'nothing', input_text: 'Hm'})},
    });
    expect(await screen.findByText(RUNNING)).toBeInTheDocument();
    expect(await screen.findByText('The AI found nothing it could fill. Add some detail, or fill it in yourself.')).toBeInTheDocument();
    expect(screen.getAllByRole('button', {name: 'Dismiss'})).toHaveLength(1);
  });

  it('does not say I can start over while a colleague\'s draft runs', async () => {
    mountDraft({...written, state: {draft: aDraft({mine: false}), kept: aDraft({status: 'failed', error_code: 'TIMEOUT', input_text: 'Hm'})}});
    expect(await screen.findByText('The AI took too long. Your text is kept.')).toBeInTheDocument();
  });

  it('Dismiss drops a returned text and the next poll does not bring it back', async () => {
    const {reread} = mountDraft({...written, state: {draft: aDraft({status: 'failed', error_code: 'STOPPED', input_text: 'Do statins help?'})}});
    await userEvent.click(await screen.findByRole('button', {name: 'Dismiss'}));
    await act(() => reread());
    expect(screen.queryByRole('button', {name: 'Dismiss'})).toBeNull();
    expect(startTextOf('p1')).toBe('');
    expect(localStorage.getItem('prumo:protocol-draft-dismissed')).not.toBeNull();
  });
});

describe('another question', () => {
  const IDEA = 'Do statins help?';
  const NOTHING = 'The AI gave back nothing it could use, so nothing was changed.';
  const SUGGESTING = 'The AI is looking for other questions. Nothing in the protocol changes.';
  const REDRAWING = 'The AI is drafting again. It replaces only text that an earlier draft from an idea wrote.';
  const KEPT_ONE = 'Kept because you or a colleague changed it. Check it against the new question.';
  const KEPT_MANY = 'Kept because you or a colleague changed them. Check them against the new question.';
  /** Whatever the state read brought is on screen. */
  const settled = async (queryClient: ReturnType<typeof mountDraft>['queryClient']) => {
    await waitFor(() => expect(queryClient.getQueryData(protocolKeys.draft('p1'))).toBeDefined());
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  };

  it.each([
    ['DRAFTED_AGAIN', 'The protocol was drafted again meanwhile, so nothing was replaced.'],
    ['QUESTION_CHANGED', 'The review question was changed meanwhile, so nothing was replaced.'],
    ['SCREENING_BEGUN', 'Screening has begun, so nothing was replaced.'],
    ['PROTOCOL_FINAL', 'The protocol was marked as final, so nothing was replaced.'],
  ] as const)('a redraw that ended %s does not offer to start over', async (error_code, sentence) => {
    mountDraft({...written, state: {draft: aDraft({status: 'failed', error_code, replaces: true, kind: 'draft', input_text: IDEA})}});
    expect(await screen.findByText(`${sentence} Your text is kept.`)).toBeInTheDocument();
    // A draft can start: only the sentence leaves it out.
    expect(screen.getByRole('button', {name: 'Draft the empty fields'})).toBeInTheDocument();
    expect(screen.queryByText(/start over/)).toBeNull();
  });

  it('a code this page does not know still says that the draft failed', async () => {
    mountDraft({...written, state: {draft: aDraft({status: 'failed', error_code: 'A_LATER_CODE' as never, replaces: true, kind: 'draft', input_text: IDEA})}});
    expect(await screen.findByText('The AI could not draft this text. Your text is kept. You can start over.')).toBeInTheDocument();
  });

  it('a redraw that failed otherwise says why, and that I can start over', async () => {
    mountDraft({...written, state: {draft: aDraft({status: 'failed', error_code: 'TIMEOUT', replaces: true, kind: 'draft', input_text: IDEA})}});
    expect(await screen.findByText('The AI took too long. Your text is kept. You can start over.')).toBeInTheDocument();
  });

  it('a redraw that gave nothing says that nothing was changed', async () => {
    mountDraft({...written, state: {draft: aDraft({status: 'nothing', replaces: true, kind: 'draft', input_text: IDEA})}});
    expect(await screen.findByText(NOTHING)).toBeInTheDocument();
    expect(screen.queryByText(/The AI found nothing it could fill/)).toBeNull();
  });

  it('suggestions that can no longer be used say so, and blame no save', async () => {
    mountDraft({...written, state: {draft: aDraft({status: 'asked', kind: 'suggest', input_text: IDEA})}});
    expect(await screen.findByText('Another question can no longer be tried, so the suggestions are gone. Your text is kept.')).toBeInTheDocument();
    expect(screen.queryByText(/The protocol was saved/)).toBeNull();
  });

  it.each([
    ['a suggestion', {kind: 'suggest'}, false, SUGGESTING],
    ['a redraw', {kind: 'draft', replaces: true}, false, REDRAWING],
    ['my redraw', {kind: 'draft', replaces: true}, true, REDRAWING],
  ] as const)('says %s runs', async (_name, over, mine, sentence) => {
    mountDraft({...written, state: {draft: aDraft({...over, mine})}});
    expect(await screen.findByText(sentence)).toBeInTheDocument();
    expect(screen.queryByText(RUNNING)).toBeNull();
  });

  const offeredAndRunning = () =>
    mountDraft({...written, options: {aiFields: ['protocol_metadata.review_question']}, state: {draft: aDraft({kind: 'suggest'}), again: anAgain({draft_id: crypto.randomUUID()})}});

  it('draws no running line for my own suggestion while the panel says it', async () => {
    const {queryClient} = offeredAndRunning();
    await screen.findByText(/Looking for other questions/);
    await settled(queryClient);
    expect(screen.queryByText(SUGGESTING)).toBeNull();
    expect(screen.queryByText(RUNNING)).toBeNull();
  });

  it('draws the running line while that panel is closed, or its question is being edited', async () => {
    offeredAndRunning();
    await screen.findByText(/Looking for other questions/);
    await userEvent.click(screen.getByRole('button', {name: 'Try another question'}));
    expect(await screen.findByText(SUGGESTING)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: 'Try another question'}));
    await waitFor(() => expect(screen.queryByText(SUGGESTING)).toBeNull());
    await userEvent.type(screen.getByLabelText('Review question'), 'x');
    expect(await screen.findByText(SUGGESTING)).toBeInTheDocument();
  });

  it('says my suggestion runs once nothing is offered, since no panel does', async () => {
    mountDraft({...written, state: {draft: aDraft({kind: 'suggest'})}});
    expect(await screen.findByText(SUGGESTING)).toBeInTheDocument();
  });

  const GONE = 'Another question can no longer be tried, so the suggestions are gone. Your text is kept.';
  /** A suggestion or a redraw of mine, whose request this browser still holds. */
  const sentHere = (over: Parameters<typeof aDraft>[0]) => {
    const kind = over?.kind === 'suggest' ? 'suggest' : 'draft';
    const request_id = requestIdOf('p1', {text: IDEA, kind, choice: null, again: 'basis'});
    return aDraft({...over, request_id});
  };

  it('a suggestion given back may be asked a question again, over a protocol still empty', async () => {
    mountDraft({state: {draft: aDraft({kind: 'suggest', status: 'failed', error_code: 'TIMEOUT', input_text: IDEA})}});
    await waitFor(() => expect(startTextOf('p1')).toBe(IDEA));
    expect(kindFor('p1', IDEA)).toBe('ask');
  });

  it.each([
    ['a suggestion', {kind: 'suggest', status: 'asked'}, GONE],
    ['a redraw', {kind: 'draft', replaces: true, status: 'nothing'}, NOTHING],
  ] as const)('%s whose idea the box holds says what happened once its text comes', async (_name, over, sentence) => {
    keepStartText('p1', IDEA);
    const draft = sentHere(over);
    const {fake, reread, queryClient} = mountDraft({...written, state: {draft, again: anAgain()}});
    await settled(queryClient);
    fake.state = draftState({draft: {...draft, input_text: IDEA}});
    await act(() => reread());
    expect(await screen.findByText(sentence, {exact: false})).toBeInTheDocument();
    // Read again, it is noted once.
    const held = useStartTextStore.getState().sent.p1;
    await act(() => reread());
    expect(useStartTextStore.getState().sent.p1).toEqual(held);
  });

  it.each(['STOPPED', 'INVALID_OUTPUT', 'DRAFT_FAILED', 'A_LATER_CODE'])('a suggestion that ended %s speaks of no draft', async (error_code) => {
    mountDraft({...written, state: {draft: aDraft({kind: 'suggest', status: 'failed', error_code: error_code as never, input_text: IDEA})}});
    expect(await screen.findByText('The AI could not suggest other questions. Your text is kept. You can start over.')).toBeInTheDocument();
  });

  it.each([
    ['untouched', IDEA, ''],
    ['edited', `${IDEA} And dementia?`, `${IDEA} And dementia?`],
  ])('the offer comes back: a returned text, %s', async (_name, typed, left) => {
    const draft = aDraft({kind: 'suggest', status: 'asked', input_text: IDEA});
    const {fake, reread} = mountDraft({...written, state: {draft}});
    expect(await screen.findByText(GONE)).toBeInTheDocument();
    act(() => keepStartText('p1', typed));
    fake.state = draftState({draft: {...draft, input_text: null}, again: anAgain()});
    await act(() => reread());
    await waitFor(() => expect(screen.queryByText(GONE)).toBeNull());
    expect(startTextOf('p1')).toBe(left);
    // And once it ends again, the untouched text is back.
    fake.state = draftState({draft});
    await act(() => reread());
    await waitFor(() => expect(startTextOf('p1')).toBe(typed));
  });

  const redrawn = (kept_fields: string[], over: Parameters<typeof aDraft>[0] = {}) =>
    done({kind: 'draft', replaces: true, kept_fields, ...over});
  const keptList = (sentence = KEPT_ONE) => screen.findByRole('list', {name: sentence});

  it('says it once for several kept fields, then names each with a link that goes to it', async () => {
    const {page} = mountDraft({...written, state: {draft: redrawn(['condition_studied', 'review_type'])}});
    const list = await keptList(KEPT_MANY);
    expect(screen.getAllByText(KEPT_MANY)).toHaveLength(1);
    expect(screen.queryByText(KEPT_ONE)).toBeNull();
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    for (const key of ['condition_studied', 'review_type'] as ProtocolFieldKey[]) {
      const item = within(list).getByRole('button', {name: fieldLabel(key, page.read().labels)});
      expect(item.closest('li')).toHaveTextContent(new RegExp(`^${fieldLabel(key, page.read().labels)}$`));
      // Seen as a link without hovering it.
      expect(item).toHaveClass('underline');
      await userEvent.click(item);
      await waitFor(() => expect(document.activeElement?.id).toBe(fieldId(key)));
    }
  });

  it('the kept fields come with every load of the page, and go after a save', async () => {
    const state = {draft: redrawn(['condition_studied'])};
    const first = mountDraft({...written, state});
    await keptList();
    first.unmount();
    // A reload: nothing is held but what the server says.
    const {page, queryClient} = mountDraft({...written, state});
    await keptList();
    page.externalWrite({review_title: 'Saved'});
    await act(() => queryClient.refetchQueries({queryKey: protocolKeys.document('p1')}));
    await waitFor(() => expect(screen.queryByText(KEPT_ONE)).toBeNull());
  });

  it('a redraw over an unsaved edit of the same field asks which to keep', async () => {
    const {page, fake, reread} = mountDraft({...written, state: {draft: aDraft({kind: 'draft', replaces: true})}});
    const title = await screen.findByLabelText('Title');
    await userEvent.clear(title);
    await userEvent.type(title, 'Mine');
    page.externalWrite({review_title: 'AI title'});
    fake.state = draftState({draft: redrawn(['condition_studied'], {version: page.versions(), filled: ['review_title']})});
    await act(() => reread());
    // Waiting, as the done line does.
    expect(await screen.findByText(PENDING)).toBeInTheDocument();
    expect(screen.queryByText(KEPT_ONE)).toBeNull();
    await userEvent.click(screen.getByRole('button', {name: 'save page'}));
    const clashes = await screen.findByRole('list', {name: 'Fields that changed under you'});
    expect(clashes).toHaveTextContent('AI title');
    expect(clashes).toHaveTextContent('Mine');
  });

  it('the previous API: the notices of today', async () => {
    const markup = async (state: Parameters<typeof mountDraft>[0]) => {
      const {queryClient, container, unmount} = mountDraft(state);
      await settled(queryClient);
      const html = [...container.querySelectorAll('[role="status"]')].map((node) => node.outerHTML).join('');
      unmount();
      return html;
    };
    for (const draft of [aDraft({mine: false, kind: 'draft'}), done({kind: 'draft'})]) {
      const today = await markup({...written, state: {draft}});
      const before = await markup({...written, prepare: (f) => (f.state = previousDraftState({draft}))});
      expect(today).toContain(draft.status === 'done' ? DONE : RUNNING);
      expect(before).toBe(today);
    }
  });
});
