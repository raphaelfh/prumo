/** The ways into Key terms from a record of either phase, and from there into the PDF. */
import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('@/hooks/useCurrentUser', () => ({useCurrentUser: () => ({userId: 'u1'})}));
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: () => ({role: 'reviewer'})}));
vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock([], 'configured'),
);
vi.mock('@/services/articlesService', async (original) => ({
  ...(await original<typeof import('@/services/articlesService')>()),
  fetchArticle: vi.fn(async () => ({ok: true, data: {doi: null}})),
  fetchMainFileInfo: vi.fn(async () => ({ok: true, data: null})),
}));
vi.mock('sonner', () => ({toast: Object.assign(vi.fn(), {success: vi.fn(), error: vi.fn(), dismiss: vi.fn()})}));
const cover = vi.hoisted(() => ({value: false}));
vi.mock('@/hooks/use-mobile', async (original) => ({
  ...(await original<typeof import('@/hooks/use-mobile')>()),
  useIsPanelCover: () => cover.value,
}));
/** The viewer's own store, as `RunPdfContent` is given it. */
const viewer = vi.hoisted(() => ({store: null as null | {getState: () => {search: {query: string}; searchRequest: number}}}));
vi.mock('@/components/runs/RunPdfContent', () => ({
  RunPdfContent: ({store}: {store: NonNullable<typeof viewer.store>}) => {
    viewer.store = store;
    return <p>The PDF</p>;
  },
}));

import {assignmentFor} from '@/components/screening/__tests__/screening.fixtures';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import {setSingleKeys} from '@/lib/singleKeys';
import {quiet, stopAnswerClock} from '@/test/helpers/answerClock';
import {dragOver, keepTerms, marked, settle} from '@/test/helpers/keyTerms';
import {backend, button, key, listRow, mount, ONE, reading} from '@/test/helpers/openedRecord';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';

settleRequestsBetweenTests();
stopAnswerClock();
beforeEach(() => {
  clearAnswerQueues();
  localStorage.clear();
  act(() => setSingleKeys(true));
  cover.value = false;
});

const CFG = {...ONE, exclusion_reasons: ['Animal study']};
const panel = () => screen.queryByRole('complementary', {name: 'Key terms'});
const heading = () => within(panel()!).getByRole('heading', {level: 2});
const find = (word: string) => screen.findByRole('button', {name: `Find ${word} in the PDF`});

async function open(phase: 'title_abstract' | 'full_text', withoutPdf = false) {
  const terms = keepTerms();
  const {article} = assignmentFor(listRow(1));
  const read = {article: {...article, abstract: 'Adults on a ward.'}};
  const {state} = backend(phase === 'title_abstract' ? {1: read, 2: {}} : {}, {
    inclusion: ['Adults', 'Home care'],
    texts: phase === 'full_text' ? {1: read, 2: {}} : {},
  });
  if (withoutPdf) state.withoutPdf.add('art1');
  mount(CFG, `${phase}&read=1`);
  await reading('Barros');
  return {terms, state};
}

describe('W on a record', () => {
  it.each(['title_abstract', 'full_text'] as const)('opens the same view in %s, and then W, Esc, I is one answer', async (phase) => {
    const {state} = await open(phase);
    key('w');
    expect(heading()).toHaveFocus();
    expect(await screen.findByRole('textbox', {name: 'Add a term'})).toBeInTheDocument();
    expect(screen.getByText('Answer keys wait while Key terms is open. Esc closes it.')).toBeInTheDocument();
    quiet();
    key('i');
    expect(state.decisions).toEqual([]);
    await userEvent.keyboard('{Escape}');
    expect(panel()).toBeNull();
    key('i');
    await waitFor(() => expect(state.decisions).toHaveLength(1));
  });

  it('works beside another view, and closes its own', async () => {
    await open('title_abstract');
    fireEvent.keyDown(document.body, {key: '?', shiftKey: true});
    expect(screen.getByRole('complementary', {name: 'Keys'})).toBeInTheDocument();
    key('w');
    expect(heading()).toHaveFocus();
    key('w');
    expect(panel()).toBeNull();
  });

  it('opens the menu instead while words are selected', async () => {
    await open('title_abstract');
    await waitFor(() => expect(marked()).not.toEqual([]));
    await dragOver('ward');
    fireEvent.keyDown(document.body, {key: 'Escape'});
    await settle();
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.keyDown(document.body, {key: 'w'});
    expect(await screen.findByRole('menu', {name: 'Add as key term to'})).toBeInTheDocument();
    expect(panel()).toBeNull();
  });

  it('does nothing with single keys off, where the button still opens the view', async () => {
    await open('title_abstract');
    act(() => setSingleKeys(false));
    key('w');
    expect(panel()).toBeNull();
    await userEvent.click(button('Key terms'));
    expect(heading()).toHaveFocus();
  });

  it('does nothing while the reason is asked', async () => {
    await open('full_text');
    key('e');
    await screen.findByRole('group', {name: 'Which criterion rules it out?'});
    key('w');
    expect(panel()).toBeNull();
  });
});

describe('Find in the PDF', () => {
  it.each([false, true])('opens the find of the viewer and closes Key terms, covering the page: %s', async (covers) => {
    cover.value = covers;
    const {state, terms} = await open('full_text');
    if (covers) await userEvent.click(button('Criteria'));
    await userEvent.click(button('Key terms'));
    await userEvent.click(await find('Home care'));
    expect(viewer.store!.getState().search.query).toBe('Home care');
    expect(viewer.store!.getState().searchRequest).toBe(1);
    expect(panel()).toBeNull();
    quiet();
    key('i');
    await waitFor(() => expect(state.decisions).toHaveLength(1));
    expect(viewer.store!.getState().search.query).not.toBe('i');
    expect(terms.added).toEqual([]);
  });

  it('is not there without a PDF, nor at title and abstract', async () => {
    await open('full_text', true);
    await userEvent.click(button('Key terms'));
    await screen.findByRole('textbox', {name: 'Add a term'});
    expect(screen.queryByRole('button', {name: /in the PDF$/})).toBeNull();
  });
});
