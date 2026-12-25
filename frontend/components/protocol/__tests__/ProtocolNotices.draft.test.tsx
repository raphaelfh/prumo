/** What the document says about the AI draft, and about a text still waiting. */
import {act, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {toast} from 'sonner';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {clearAllStartText, keepStartText, startTextOf, useDismissedDrafts} from '@/stores/protocolStartText';
import {aDraft, draftState, previousDraftState} from '@/test/helpers/protocolDraft';

import {mountDraft} from './draftPage';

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
