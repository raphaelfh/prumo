/**
 * The full-text queue from the first record to the last: a record without a PDF, Skip, the end, Undo,
 * and an answer that is slow, refused or not saved. Real copy, queues, panel, viewer and header; the
 * API and the PDF engine are mocked.
 */
import {act, cleanup, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http} from 'msw';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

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
  uploadArticleFile: vi.fn(),
}));
vi.mock('sonner', () => ({toast: Object.assign(vi.fn(), {success: vi.fn(), warning: vi.fn(), error: vi.fn(), dismiss: vi.fn()})}));

const cover = vi.hoisted(() => ({value: false}));
vi.mock('@/hooks/use-mobile', async (original) => ({
  ...(await original<typeof import('@/hooks/use-mobile')>()),
  useIsPanelCover: () => cover.value,
}));

vi.mock('@/pdf-viewer/engines/pdfjs', async () => (await import('@/test/helpers/pdfEngineMock')).pdfEngineMock());

import {assignmentFor, fail, ok, records, RECORDS_URL, row} from '@/components/screening/__tests__/screeningWorkspace.fixtures';
import {screeningKeys} from '@/lib/query-keys/screening';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import {setSingleKeys} from '@/lib/singleKeys';
import {mockViewport} from '@/pdf-viewer/__tests__/mockViewport';
import {uploadArticleFile} from '@/services/articlesService';
import type {ScreeningAssignmentRead} from '@/services/screeningService';
import {quiet, stopAnswerClock} from '@/test/helpers/answerClock';
import {
  ABSTRACT,
  address,
  ask,
  ASSIGNMENT_URL,
  type Backend,
  backend,
  button,
  client,
  file,
  held,
  key,
  live,
  mount,
  noQuestion,
  offers,
  offline,
  pdfBox,
  question,
  reading,
  stored,
  title,
  withoutPdf,
} from '@/test/helpers/fullTextQueue';
import {pdf} from '@/test/helpers/pdfEngineMock';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

settleRequestsBetweenTests();
stopAnswerClock();

beforeEach(() => {
  cover.value = false;
  pdf.loads = [];
  pdf.error = null;
  localStorage.clear();
  setSingleKeys(true);
  mockViewport(300);
});
afterEach(() => {
  cleanup();
  clearAnswerQueues();
});

describe('Full text: no PDF', () => {
  /** Chooses a file in the open dialog and sends it. */
  const upload = async (state: Backend) => {
    vi.mocked(uploadArticleFile).mockImplementation(async () => {
      state.files.set('art1', [file(1)]);
      return {ok: true, data: {parseQueued: true}} as never;
    });
    await userEvent.upload(await screen.findByLabelText(/Select Files/), new File(['%PDF'], 'a.pdf', {type: 'application/pdf'}));
    await userEvent.click(button(/Upload 1 file/));
  };

  it('says so, with the abstract, the details, Add PDF and Not retrieved; E and I do nothing, N answers', async () => {
    const state = backend();
    withoutPdf(state, 1);
    mount();
    const heading = await reading('Barros');
    expect(heading).not.toHaveClass('truncate');
    expect(screen.getByText('There is no PDF for this record yet.')).toBeInTheDocument();
    expect(screen.getByText(ABSTRACT)).toBeInTheDocument();
    expect(screen.getByRole('complementary', {name: 'About this record'})).toBeInTheDocument();
    await waitFor(() => expect(offers()).toEqual(['Add PDF', 'Not retrieved']));
    expect(button('Note')).toBeInTheDocument();
    expect(button('Skip')).toBeInTheDocument();
    key('e');
    noQuestion();
    key('i');
    quiet();
    expect(heading).toBeInTheDocument();
    key('n');
    await title('Costa');
    await waitFor(() => expect(stored(state)).toEqual(['ft1:not_retrieved']));
  });

  it('after Add PDF the same record has its PDF and E, the title has the focus, and nothing is answered', async () => {
    const state = backend();
    withoutPdf(state, 1);
    mount();
    const heading = await reading('Barros');
    await userEvent.click(button('Add PDF'));
    await upload(state);
    expect(await pdfBox()).toBeInTheDocument();
    expect(offers()).toEqual(['Exclude', 'Include']);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(heading).toHaveFocus());
    expect(heading).toBeInTheDocument();
    quiet();
    ask();
    expect(question()).toBeInTheDocument();
    expect(stored(state)).toEqual([]);
  });

  it('the dialog closed without a file gives the focus back to Add PDF', async () => {
    const state = backend();
    withoutPdf(state, 1);
    mount();
    await reading('Barros');
    await userEvent.click(button('Add PDF'));
    await screen.findByRole('dialog');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(button('Add PDF')).toHaveFocus());
  });

  it.each([
    ['its text is not read yet', ['a.pdf'], [{ok: true, data: {parseQueued: false}}]],
    ['only one of two was stored', ['a.pdf', 'b.pdf'], [{ok: true, data: {parseQueued: true}}, {ok: false, error: new Error('Lost')}]],
    ['all were stored', ['a.pdf'], [{ok: true, data: {parseQueued: true}}]],
  ])('Add PDF on the next record starts empty and stays open: %s', {timeout: 15_000}, async (_, names, results) => {
    const state = backend();
    withoutPdf(state, 1);
    withoutPdf(state, 2);
    mount();
    await reading('Barros');
    await userEvent.click(button('Add PDF'));
    vi.mocked(uploadArticleFile).mockReset();
    vi.mocked(uploadArticleFile).mockImplementation(async () => {
      state.files.set('art1', [file(1)]);
      return results.shift() as never;
    });
    const chosen = names.map((name) => new File(['%PDF'], name, {type: 'application/pdf'}));
    await userEvent.upload(await screen.findByLabelText(/Select Files/), chosen);
    await userEvent.click(button(/Upload \d file/));
    await pdfBox();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    (await title('Barros')).focus();
    quiet();
    key('i');
    await reading('Costa');
    await userEvent.click(button('Add PDF'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).not.toHaveTextContent(/[ab]\.pdf/);
    // Longer than the dialog of a stored file stays open.
    await act(() => new Promise((resolve) => setTimeout(resolve, 2_200)));
    expect(dialog).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(button('Add PDF')).toHaveFocus());
    expect(vi.mocked(uploadArticleFile).mock.calls.every(([sent]) => sent.articleId === 'art1')).toBe(true);
  });

  it('the files read failed: Retry, and Not retrieved is not offered for a row that has a PDF', async () => {
    const state = backend();
    state.failFiles = true;
    mount();
    await reading('Barros');
    expect(await screen.findByText('The article files could not be loaded.')).toBeInTheDocument();
    expect(offers()).toEqual(['Exclude', 'Include']);
    key('n');
    state.failFiles = false;
    await userEvent.click(button('Try again'));
    expect(await pdfBox()).toBeInTheDocument();
    expect(stored(state)).toEqual([]);
  });
});

describe('Full text: Skip, the end and Undo', () => {
  it('Skip twice, then the end: the first skipped is back, and nothing is stored', async () => {
    const state = backend();
    mount();
    await reading('Barros');
    key('j');
    await reading('Costa');
    key('j');
    await reading('Dias');
    key('j');
    const first = await reading('Barros');
    await waitFor(() => expect(first).toHaveFocus());
    key('k');
    expect(await title('Barros')).toBeInTheDocument();
    expect(stored(state)).toEqual([]);
  });

  it('a tap on Skip works with a PDF open', async () => {
    const user = userEvent.setup();
    backend();
    mount();
    await reading('Barros');
    await pdfBox();
    await user.pointer({keys: '[TouchA]', target: button('Skip')});
    expect(await title('Costa')).toBeInTheDocument();
  });

  it('the only one left has no Skip, and J leaves it', async () => {
    backend(1);
    mount();
    const heading = await reading('Barros');
    expect(screen.queryByRole('button', {name: 'Skip'})).toBeNull();
    key('j');
    expect(heading).toBeInTheDocument();
  });

  it('the last record: the home, with the last record and Undo, which opens it with its note and no question', async () => {
    const state = backend(1);
    mount();
    await reading('Barros');
    await userEvent.click(button('Note'));
    await userEvent.type(screen.getByLabelText('Note (optional)'), 'Dogs only');
    (await title('Barros')).focus();
    quiet();
    ask();
    key('2');
    expect(await screen.findByRole('heading', {name: '1 screened.'})).toBeInTheDocument();
    expect(address()).toBe('?tab=screening&screeningTab=full_text');
    expect(screen.getByText('Barros 2020.')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Undo'}).parentElement!.parentElement).toHaveTextContent('Exclude, Animal study');
    await waitFor(() => expect(stored(state)).toEqual(['ft1:exclude, Animal study']));
    await userEvent.click(button('Undo'));
    await reading('Barros');
    noQuestion();
    expect(screen.getByLabelText('Note (optional)')).toHaveValue('Dogs only');
    expect(state.answers.size).toBe(0);
  });

  it('Back goes to the full-text home', async () => {
    backend();
    mount();
    await reading('Barros');
    await userEvent.click(button('Full text'));
    expect(address()).toBe('?tab=screening&screeningTab=full_text');
  });
});

describe('Full text: saving, and the other phase', () => {
  it('a slow save: the third press is refused and says Saving, and picks nothing', async () => {
    const state = backend();
    const {hold, release} = held();
    state.hold = hold;
    mount();
    await reading('Barros');
    key('i');
    await reading('Costa');
    key('i');
    await reading('Dias');
    ask();
    expect(screen.getByText('Choose one in the panel.')).toBeInTheDocument();
    key('1');
    expect(screen.getByText('Saving…')).toBeInTheDocument();
    expect(question()).toBeInTheDocument();
    const said = 'Not taken yet. Your last answers are being saved.';
    expect(live()).toHaveTextContent(said);
    const once = within(live() as HTMLElement).getByText(said);
    quiet();
    key('2');
    expect(within(live() as HTMLElement).getByText(said)).toBe(once);
    release();
    await waitFor(() => expect(stored(state)).toEqual(['ft1:include', 'ft2:include']));
    expect(await screen.findByText('Choose one in the panel.')).toBeInTheDocument();
    quiet();
    key('1');
    await waitFor(() => expect(stored(state).at(-1)).toBe('ft3:exclude, Not met: Adults'));
  });

  it('the record leaves full text while the question is open: said once, and the next one opens', async () => {
    const state = backend();
    mount();
    await reading('Barros');
    ask();
    state.gone.add('ft1');
    await act(() => client.invalidateQueries({queryKey: screeningKeys.project('p1')}));
    const next = await title('Costa');
    noQuestion();
    await waitFor(() => expect(next).toHaveFocus());
    await waitFor(() => expect(live().textContent).toBe('Barros 2020 is no longer in your queue.'));
  });

  it('an answer refused because the record left full text says so', async () => {
    const state = backend();
    state.refusals = [
      () => {
        state.gone.add('ft1');
        return fail(404, 'NOT_FOUND');
      },
    ];
    mount();
    await reading('Barros');
    key('i');
    await title('Costa');
    const said = 'Barros 2020: It is no longer at full text.';
    await waitFor(() => expect(live()).toHaveTextContent(said));
    expect(within(screen.getByRole('main')).getByText(said)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/no longer exists/);
  });

  it.each(['Retry of an answer that did not arrive', 'a reason that is no longer offered'])(
    'the record left full text, found by the read before it is sent again: %s',
    async (how) => {
      const state = backend();
      state.refusals = [
        () => {
          state.gone.add('ft1');
          return how.startsWith('Retry') ? offline() : fail(409, 'SCREENING_UNKNOWN_EXCLUSION_REASON');
        },
      ];
      mount();
      await reading('Barros');
      ask();
      key('2');
      const main = within(screen.getByRole('main'));
      const retry = await main.findByRole('button', {name: 'Retry'});
      if (!how.startsWith('Retry')) expect(main.getByText('It is no longer at full text.')).toBeInTheDocument();
      await userEvent.click(retry);
      await title('Costa');
      expect(main.getByText('Barros 2020: It is no longer at full text.')).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(/no longer exists/);
    },
  );

  it('a changed answer refused because the record left: the home says that, and nothing else', async () => {
    const state = backend();
    state.answers.set('ft1', {id: 'd1', decision: 'include', exclusion_reason: null, rationale: null, created_at: '2026-01-01T00:00:00Z'});
    state.refusals = [
      () => {
        state.gone.add('ft1');
        return fail(404, 'NOT_FOUND');
      },
    ];
    mount('full_text&article=art1');
    await reading('Barros');
    ask();
    key('2');
    await waitFor(() => expect(address()).toBe('?tab=screening&screeningTab=full_text'));
    const main = within(screen.getByRole('main'));
    expect(await main.findByText('Barros 2020: It is no longer at full text.')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/may not open it/);
    expect(live()).toHaveTextContent('Barros 2020: It is no longer at full text.');
  });

  it.each([
    ['a digit means the reason it stood for', '2', 'Animal study'],
    ['the next time it opens it has the new ones', 'Escape', 'Wrong dose'],
  ])('the protocol changes while the question is open: the list stays, and %s', async (_, pressed, reason) => {
    const state = backend();
    mount();
    await reading('Barros');
    ask();
    const before = question().textContent;
    state.reasons = ['Not met: Adults', 'Wrong dose', 'Animal study', 'Other'];
    await act(() => client.invalidateQueries({queryKey: screeningKeys.assignment('ft1')}));
    await waitFor(() =>
      expect(client.getQueryData<ScreeningAssignmentRead>(screeningKeys.assignment('ft1'))?.exclusion_reasons).toHaveLength(4),
    );
    expect(question().textContent).toBe(before);
    key(pressed);
    if (pressed === 'Escape') {
      ask();
      expect(question()).toHaveTextContent('Wrong dose');
      key('2');
    }
    await waitFor(() => expect(stored(state)).toEqual([`ft1:exclude, ${reason}`]));
  });

  it('a title/abstract save that failed shows here with its record and phase, and Retry opens it there', async () => {
    const state = backend();
    server.use(
      http.get(RECORDS_URL, ({request}) => {
        const phase = new URL(request.url).searchParams.get('phase');
        if (phase === 'full_text') return ok({...records(state.rows, 'full_text'), reviewer_count: 1, undoable: null});
        const waiting = row({assignment_id: 'ta1', article_id: 'art1', title: 'Barros title', first_author: 'Barros, X', publication_year: 2020});
        return ok({...records([waiting, {...waiting, assignment_id: 'ta2', article_id: 'art2', queue_rank: 2, title: 'Costa title'}]), reviewer_count: 1, undoable: null});
      }),
      http.get(ASSIGNMENT_URL, ({params}) => {
        const id = params.assignmentId as string;
        const n = Number(id.at(-1));
        return ok(assignmentFor({...state.rows[n - 1], assignment_id: id}));
      }),
    );
    const {hold, release} = held();
    state.hold = hold;
    state.refusals = [offline];
    const first = mount('title_abstract&read=1');
    await reading('Barros');
    key('i');
    await title('Costa');
    first.unmount();
    mount();
    await reading('Barros');
    release();
    const line = await within(screen.getByRole('main')).findByText(/Title & abstract, not saved: Barros 2020/);
    await userEvent.click(within(line).getByRole('button', {name: 'Retry'}));
    expect(address()).toBe('?tab=screening&screeningTab=title_abstract&read=1');
    expect(await screen.findByText('Not saved.')).toBeInTheDocument();
  });
});
