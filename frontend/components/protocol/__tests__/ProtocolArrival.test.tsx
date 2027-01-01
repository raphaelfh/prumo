/** Opening the page with something noted: draft the held text by itself, or open it to be filled in by hand. */
import {act, fireEvent, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {toast} from 'sonner';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));
vi.mock('@/hooks/useProjectsList', () => ({
  useProjectsList: () => ({projects: [], loading: false, isError: false, retry: vi.fn(), switchProject: vi.fn()}),
}));
vi.mock('@/services/projectsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/projectsService')>()),
  createProject: vi.fn(),
}));

import {SidebarHeader} from '@/components/layout/SidebarHeader';
import {layout} from '@/lib/copy/layout';
import {createProject} from '@/services/projectsService';

import {clearAllStartText, keepStartText, setArrival, startTextOf, takeArrival, useDismissedDrafts} from '@/stores/protocolStartText';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {draftState, type PostAnswer} from '@/test/helpers/protocolDraft';
import type {ProtocolDraftState} from '@/services/protocolDraftService';
import {mount} from '@/test/helpers/protocolPage';

import {box, closingAsks, draftButton, mountDraft, typeIn} from './draftPage';

beforeEach(() => {
  clearAllStartText();
  useDismissedDrafts.setState({ownerId: null, ids: []});
  vi.mocked(toast.error).mockClear();
});

const TEXT = 'Do statins help older adults?';
const WAIT = /You can leave this page: the draft goes on/;
const MEANWHILE = 'Someone started this protocol while you were writing. Your text is kept.';
const LIMITED = {engine_problem: 'PROTOCOL_DRAFT_LIMIT', limit_until: new Date(2026, 11, 25, 14, 5).toISOString()} as const;

const arrive = (how: 'draft' | 'hand', text: string) => {
  keepStartText('p1', text);
  setArrival('p1', how);
};
const pause = () => act(() => new Promise((resolve) => setTimeout(resolve, 100)));
const question = () => screen.findByLabelText('Review question');
const held = () => {
  let release = () => {};
  const hold = new Promise<void>((resolve) => (release = resolve));
  return {hold, release: () => act(async () => release())};
};
const ready = () => waitFor(() => expect(draftButton()).toBeEnabled());

describe('arriving to draft', () => {
  it('starts by itself, once, with the text, and gives the focus to the wait line', async () => {
    arrive('draft', TEXT);
    const {fake} = mountDraft();
    const line = await screen.findByText(WAIT);
    await waitFor(() => expect(line).toHaveFocus());
    await pause();
    expect(fake.posts).toEqual([{text: TEXT, request_id: expect.any(String), kind: 'ask'}]);
    expect(startTextOf('p1')).toBe('');
    expect(closingAsks()).toBe(false);
  });

  it('waits for the first state read', async () => {
    const {hold, release} = held();
    arrive('draft', TEXT);
    const {fake} = mountDraft({prepare: (f) => (f.hold = hold)});
    expect(await box()).toHaveValue(TEXT);
    await pause();
    expect(fake.posts).toHaveLength(0);
    await release();
    await waitFor(() => expect(fake.posts).toHaveLength(1));
  });

  it('starts also when that read failed', async () => {
    arrive('draft', TEXT);
    const {fake} = mountDraft({prepare: (f) => (f.failReads = true)});
    await waitFor(() => expect(fake.posts).toHaveLength(1));
  });

  it('a changed text is not sent by itself', async () => {
    const {hold, release} = held();
    arrive('draft', TEXT);
    const {fake} = mountDraft({prepare: (f) => (f.hold = hold)});
    await typeIn('Other');
    await release();
    await ready();
    await pause();
    expect(fake.posts).toHaveLength(0);
  });

  it.each(['effects run twice', 'the page left and opened again'])('%s: one request', async (how) => {
    arrive('draft', TEXT);
    // With the state read already in the cache, the take runs at mount, where StrictMode runs effects twice.
    const first = mountDraft(how === 'effects run twice' ? {strict: true, cachedState: true} : {});
    await waitFor(() => expect(first.fake.posts).toHaveLength(1));
    await pause();
    expect(first.fake.posts).toHaveLength(1);
    if (how === 'effects run twice') return;
    first.unmount();
    const second = mountDraft();
    await ready();
    await pause();
    expect(second.fake.posts).toHaveLength(0);
    expect(first.fake.posts).toHaveLength(1);
  });

  it.each<[string, Partial<ProtocolDraftState>, PostAnswer, string | RegExp]>([
    ['no engine', {engine_problem: 'MISSING_API_KEY'}, {status: 409, code: 'MISSING_API_KEY'}, 'The AI needs a key from an AI company, such as OpenAI or Anthropic, which charges for use.'],
    ['limit reached', LIMITED, {status: 429, code: 'PROTOCOL_DRAFT_LIMIT'}, /^You have used today's AI drafts\./],
    ['no worker', {}, {status: 503}, 'Could not start the draft. Your text is kept.'],
    ['offline', {}, 'offline', 'Could not start the draft. Your text is kept.'],
    ['too many requests', {}, {status: 429}, 'Too many requests. Wait a minute and try again.'],
  ])('%s: the start box shows the text and the reason, once, and nothing is sent again', async (name, state, answer, sentence) => {
    arrive('draft', TEXT);
    const first = mountDraft({
      prepare: (f) => {
        f.post = answer;
        f.onPost = () => {
          f.state = draftState(state);
          f.failReads = answer === 'offline';
        };
      },
    });
    const line = await screen.findByText(sentence);
    if (name === 'no engine' || name === 'limit reached') await waitFor(() => expect(line).toHaveFocus());
    await pause();
    expect(screen.getAllByText(sentence)).toHaveLength(1);
    expect(await box()).toHaveValue(TEXT);
    expect(toast.error).not.toHaveBeenCalled();
    expect(closingAsks()).toBe(true);
    expect(first.fake.posts).toHaveLength(1);
    first.unmount();
    const second = mountDraft();
    await box();
    await pause();
    expect(second.fake.posts).toHaveLength(0);
  });

  it('too many requests: after the refusal the button is on again and sends the same request', async () => {
    arrive('draft', TEXT);
    const {fake} = mountDraft({prepare: (f) => (f.post = {status: 429})});
    await screen.findByText('Too many requests. Wait a minute and try again.');
    await ready();
    act(() => draftButton().click());
    await waitFor(() => expect(fake.posts).toHaveLength(2));
    expect(fake.posts[1].request_id).toBe(fake.posts[0].request_id);
  });

  it('a draft without a text is never noted', () => {
    setArrival('p1', 'draft');
    expect(takeArrival('p1', 'draft')).toBe(false);
  });

  it('a protocol written meanwhile: nothing is sent, now or later, and the text is offered', async () => {
    arrive('draft', TEXT);
    const {fake} = mountDraft({empty: false});
    expect(await screen.findByText(MEANWHILE)).toBeInTheDocument();
    await pause();
    expect(fake.posts).toHaveLength(0);
    expect(takeArrival('p1', 'draft')).toBe(false);
    expect(startTextOf('p1')).toBe(TEXT);
  });
});

it('a read that fills the protocol before the first state read answers: the note is forgotten', async () => {
  const {hold, release} = held();
  arrive('draft', TEXT);
  const {fake, queryClient} = mountDraft({prepare: (f) => (f.hold = hold)});
  await box();
  // The server's protocol is not empty: the page reads it, and the box gives way.
  await act(() => queryClient.refetchQueries({queryKey: protocolKeys.document('p1')}));
  await question();
  await release();
  await pause();
  expect(takeArrival('p1', 'draft')).toBe(false);
  expect(fake.posts).toHaveLength(0);
  expect(startTextOf('p1')).toBe(TEXT);
});

describe('arriving to fill it in by hand', () => {
  it('opens the document with the text as an unsaved review question, focused, and asks no AI', async () => {
    arrive('hand', TEXT);
    const {fake} = mountDraft();
    const field = await question();
    expect(field).toHaveValue(TEXT);
    await waitFor(() => expect(field).toHaveFocus());
    expect(startTextOf('p1')).toBe('');
    expect(closingAsks()).toBe(true);
    await pause();
    expect(fake.posts).toHaveLength(0);
  });

  it('with nothing typed opens the empty document', async () => {
    setArrival('p1', 'hand');
    mountDraft();
    expect(await question()).toHaveValue('');
  });

  it('over 4,000 characters keeps the whole text in the notice, with Copy', async () => {
    arrive('hand', 'x'.repeat(60_000));
    mountDraft();
    expect(await question()).toHaveValue('');
    expect(await screen.findByText('Your text is kept.')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Copy it'})).toBeInTheDocument();
    expect(startTextOf('p1')).toHaveLength(60_000);
    expect(closingAsks()).toBe(true);
  });

  it('never replaces an answer that was written meanwhile', async () => {
    arrive('hand', TEXT);
    mountDraft({empty: false, values: {'protocol_metadata.review_question': 'Theirs'}});
    expect(await question()).toHaveValue('Theirs');
    expect(await screen.findByText(MEANWHILE)).toBeInTheDocument();
    expect(startTextOf('p1')).toBe(TEXT);
  });

  it('an arrival by hand opens a protocol that holds only a search', async () => {
    arrive('hand', TEXT);
    await mount({
      values: {search_strategy: 'statins[tiab]'},
      read: (stored) => ({...stored, is_empty: false, is_unstarted: true}),
      waitFor: 'Review question',
    });
    expect(await question()).toHaveValue(TEXT);
    expect(startTextOf('p1')).toBe('');
  });

  it('is not done again after Back', async () => {
    arrive('hand', TEXT);
    const first = mountDraft();
    await question();
    first.unmount();
    mountDraft();
    expect(await box()).toHaveValue('');
  });
});

it('created from the sidebar, the dialog closed with Escape, then refused: the reason takes the focus', async () => {
  let finish = (_result: Awaited<ReturnType<typeof createProject>>): void => undefined;
  vi.mocked(createProject).mockReturnValue(new Promise((resolve) => (finish = resolve)));
  const user = userEvent.setup();
  const {fake} = mountDraft({path: '/projects/p1?tab=overview', state: LIMITED, beside: <SidebarHeader />});
  fake.post = {status: 429, code: 'PROTOCOL_DRAFT_LIMIT'};
  await box();
  // The new project's page is not on screen until the landing.
  const toggleBody = screen.getByRole('button', {name: 'toggle body'});
  fireEvent.click(toggleBody);
  const switcher = screen.getAllByRole('button').find((button) => button.getAttribute('aria-keyshortcuts') === 'G S')!;
  await user.click(switcher);
  await user.click(await screen.findByRole('menuitem', {name: layout.createNewProject}));
  await user.type(await screen.findByRole('textbox', {name: 'Your question or idea'}), TEXT);
  await user.click(draftButton());
  await user.keyboard('{Escape}');
  await waitFor(() => expect(switcher).toHaveFocus());

  await act(async () => finish({ok: true, data: {projectId: 'p1'}}));
  fireEvent.click(toggleBody);

  await waitFor(() => expect(fake.posts).toHaveLength(1));
  await waitFor(() => expect(screen.getByText(/^You have used today's AI drafts\./)).toHaveFocus());
});
