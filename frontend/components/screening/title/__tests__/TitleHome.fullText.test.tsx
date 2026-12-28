/**
 * The full-text home: how many are left and how many have no PDF, Add PDFs, the last answers with
 * their reasons, and what stands there when nothing is left. Real English copy, the API mocked.
 */
import {act, cleanup, screen, waitFor, within} from '@testing-library/react';
import {http} from 'msw';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('sonner', () => {
  const toast = Object.assign(vi.fn(), {success: vi.fn(), error: vi.fn(), dismiss: vi.fn()});
  return {toast};
});
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

const members = vi.hoisted(() => ({data: [] as unknown[]}));
vi.mock('@/hooks/hitl/useProjectMembers', () => ({useProjectMembers: () => members}));
vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock(['art1'], 'configured'),
);
vi.mock('@/lib/pdfIdentifiers', () => ({readPdfIdentifiers: async () => ({})}));
vi.mock('@/components/reporting/MethodsView', () => ({MethodsView: () => <p>Draft methods</p>}));

const phone = vi.hoisted(() => ({value: false}));
vi.mock('@/hooks/use-mobile', async (original) => ({
  ...(await original<typeof import('@/hooks/use-mobile')>()),
  useIsPhone: () => phone.value,
}));

import {answerQueueOf, clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {ScreeningConfigRead, ScreeningRecordRow, ScreeningRecordsRead} from '@/services/screeningService';
import {
  type HomeOptions,
  address,
  answered,
  ASSIGNMENT_URL,
  client,
  config,
  DECISIONS_URL,
  fail,
  heading,
  held,
  ok,
  onMethods,
  onSetup,
  read,
  RECORDS_URL,
  renderHome,
  restartRows,
  row,
  serve,
  VIEWER,
} from '@/test/helpers/titleHome';
import {server} from '@/test/mocks/server';

beforeEach(() => {
  restartRows();
  members.data = [];
  phone.value = false;
  localStorage.clear();
  onSetup.mockClear();
  onMethods.mockClear();
});
afterEach(() => {
  clearAnswerQueues();
  client?.clear();
  vi.useRealTimers();
});

describe('TitleHome at full text', () => {
  const FULL = {full_text_reviewer_count: 1, full_text_enrolled: 3};
  const report = (overrides: Partial<ScreeningRecordRow> = {}) => row({phase: 'full_text', has_pdf: true, ...overrides});
  const excluded = (day: number, overrides: Partial<ScreeningRecordRow> = {}) =>
    report({
      status: 'excluded',
      my_decision: 'exclude',
      my_exclusion_reason: 'Animal study',
      my_answered_at: `2026-12-${String(day).padStart(2, '0')}T10:00:00Z`,
      ...overrides,
    });

  function openFull(
    full: ScreeningRecordRow[],
    {cfg = config(FULL), title = [answered(1)], ...options}: HomeOptions & {cfg?: ScreeningConfigRead; title?: ScreeningRecordRow[]} = {},
    overrides: Partial<ScreeningRecordsRead> = {},
  ) {
    serve(title, cfg);
    held.full = read(full, {phase: 'full_text', ...overrides});
    return renderHome({phase: 'full_text', at: '&screeningTab=full_text', ...options});
  }
  const many = (count: number, overrides: Partial<ScreeningRecordRow> = {}) =>
    Array.from({length: count}, () => report(overrides));

  it('says how many are left and how many have no PDF, and Start becomes Continue', async () => {
    const first = openFull([...many(46), ...many(12, {has_pdf: false})]);
    expect(await heading('58 full texts left')).toBeInTheDocument();
    expect(screen.getByText('46 to read, 12 without a PDF.')).toBeInTheDocument();
    expect(screen.getByText('Read the text, then answer Exclude with one main reason, or Include.')).toBeInTheDocument();
    await first.user.click(screen.getByRole('button', {name: 'Start screening'}));
    expect(address()).toBe('?tab=screening&screeningTab=full_text&read=1');
    first.unmount();
    clearAnswerQueues();

    openFull([excluded(1), report()]);
    expect(await heading('1 full text left')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Continue'})).toBeInTheDocument();
    expect(screen.queryByText(/without a PDF/)).toBeNull();
  });

  it('counts the held copies apart, not in what is left', async () => {
    openFull([report(), report({held_as_duplicate: true, has_pdf: false}), report({held_as_duplicate: true})]);
    expect(await heading('1 full text left')).toBeInTheDocument();
    expect(screen.getByText('2 wait as possible duplicates.')).toBeInTheDocument();
    expect(screen.getByText('A manager compares them.')).toBeInTheDocument();
    expect(screen.queryByText(/without a PDF/)).toBeNull();
  });

  it('nothing kept yet: the way back to Title & abstract', async () => {
    const {user} = openFull([]);
    expect(await screen.findByRole('heading', {name: 'No full texts yet'})).toBeInTheDocument();
    expect(screen.queryByRole('link', {name: 'Import records'})).toBeNull();
    await user.click(screen.getByRole('button', {name: 'Title & abstract'}));
    expect(address()).toBe('?tab=screening&screeningTab=title_abstract');
  });

  it("nothing left: the included reports, or the colleague's number", async () => {
    const first = openFull([excluded(1)]);
    expect(await heading('1 screened.')).toBeInTheDocument();
    expect(await screen.findByRole('link', {name: 'Open included reports'})).toBeInTheDocument();
    first.unmount();
    clearAnswerQueues();

    members.data = [
      {user_id: 'u1', role: 'manager', user_full_name: 'Me'},
      {user_id: 'u2', role: 'reviewer', user_full_name: 'Ana'},
    ];
    openFull([excluded(1, {status: 'waiting'}), excluded(2, {status: 'waiting'})], {
      cfg: config({...FULL, full_text_reviewer_count: 2}),
    });
    expect(await heading('You are done. Ana has 2 left.')).toBeInTheDocument();
  });

  it('nothing left here, but at title and abstract: it says so and leads there', async () => {
    const {user} = openFull([excluded(1)], {title: [row(), row()]});
    expect(await heading('1 screened.')).toBeInTheDocument();
    expect(await screen.findByText('2 left at title and abstract.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: 'Go to Title & abstract'}));
    expect(address()).toBe('?tab=screening&screeningTab=title_abstract');
  });

  it('last answers show the reason, and Not retrieved with its mark', async () => {
    const lost = excluded(2, {status: 'not_retrieved', my_decision: 'not_retrieved', my_exclusion_reason: null, has_pdf: false});
    const {user} = openFull([excluded(1), lost, report()]);
    const list = await screen.findByRole('list', {name: 'Your last answers'});
    const [newest, oldest] = within(list).getAllByRole('button');
    expect(newest).toHaveTextContent('Not retrieved');
    expect(newest.querySelector('svg')).toHaveClass('text-muted-foreground');
    expect(oldest).toHaveTextContent(/Exclude\s*Animal study/);
    await user.click(newest);
    expect(address()).toBe(`?tab=screening&screeningTab=full_text&article=${lost.article_id}`);
  });

  it('the last record has its reason', async () => {
    const last = excluded(1);
    openFull([last, report()], {}, {undoable: {assignment_id: last.assignment_id!, decision_id: 'd1'}});
    const undo = await screen.findByRole('button', {name: 'Undo'});
    expect(undo.parentElement!.parentElement).toHaveTextContent(/Barros 2022\..*Exclude, *Animal study/);
  });

  it('an unsaved answer shows with Retry', async () => {
    const open = report();
    const {user} = openFull([open, report()]);
    const sent: unknown[] = [];
    server.use(
      http.post(DECISIONS_URL, async ({request: asked}) => {
        sent.push(await asked.json());
        return fail(500, 'INTERNAL_ERROR');
      }),
      http.get(ASSIGNMENT_URL, () => ok({id: open.assignment_id, project_id: 'p1', status: 'awaiting_me', my_decision: null})),
    );
    await screen.findByRole('button', {name: 'Start screening'});
    act(() => {
      answerQueueOf('u1', 'p1', 'full_text', () => {
        throw new Error('the home made it');
      }).answer(open.assignment_id, {decision: 'exclude', exclusionReason: 'Animal study'});
    });
    expect(await screen.findByText('Not saved: Barros 2022')).toBeInTheDocument();
    // Its own place says it, so no line does.
    expect(screen.queryByText(/^Full text, not saved/)).toBeNull();
    await user.click(screen.getByRole('button', {name: 'Retry'}));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({decision: 'exclude', exclusion_reason: 'Animal study'});
  });

  it('Add PDFs opens the batch dialog with every row; a viewer has no button', async () => {
    const matched: unknown[] = [];
    const first = openFull([report({title: 'With one'}), report({title: 'Lost', has_pdf: false}), excluded(1, {title: 'Out'})]);
    server.use(
      http.post('*/api/v1/projects/:projectId/articles/match-files', async ({request: asked}) => {
        matched.push(await asked.json());
        return ok({results: [{index: 0, filename: 'a.pdf', status: 'unmatched', candidates: []}]});
      }),
    );
    await first.user.click(await screen.findByRole('button', {name: 'Add PDFs'}));
    const dialog = await screen.findByRole('dialog', {name: 'Add PDFs to full-text reports'});
    await first.user.upload(within(dialog).getByLabelText('Select PDFs'), new File(['x'], 'a.pdf', {type: 'application/pdf'}));
    await waitFor(() => expect(matched).toHaveLength(1));
    await first.user.click(await within(dialog).findByRole('combobox', {name: 'Report for a.pdf'}));
    for (const name of ['With one', 'Lost', 'Out']) {
      expect(await screen.findByRole('option', {name: new RegExp(name)})).toBeInTheDocument();
    }
    first.unmount();
    clearAnswerQueues();

    openFull([report({has_pdf: false}), excluded(1, {my_decision: null})], {cfg: config({...VIEWER, ...FULL})});
    expect(await heading('2 records. 1 decided.')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: /Add PDF|Start screening|Continue|Undo/})).toBeNull();
    expect(screen.getByRole('button', {name: 'Missing PDFs (1)'})).toBeInTheDocument();
  });

  it('Add PDFs has the focus again when its dialog closes', async () => {
    const {user} = openFull([report({has_pdf: false})]);
    await user.click(await screen.findByRole('button', {name: 'Add PDFs'}));
    await screen.findByRole('dialog', {name: 'Add PDFs to full-text reports'});
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(screen.getByRole('button', {name: 'Add PDFs'})).toHaveFocus());
  });

  it('Missing PDFs (3) opens the list with them; with none there is no button', async () => {
    const first = openFull([...many(2, {has_pdf: false}), excluded(1, {has_pdf: false}), report()]);
    await first.user.click(await screen.findByRole('button', {name: 'Missing PDFs (3)'}));
    expect(address()).toBe('?tab=screening&screeningTab=full_text&list=1&pdf=missing');
    first.unmount();
    clearAnswerQueues();

    const second = openFull([report()]);
    await second.user.click(await screen.findByRole('button', {name: /^All records/}));
    expect(address()).toBe('?tab=screening&screeningTab=full_text&list=1');
    expect(screen.queryByRole('button', {name: /Missing PDFs/})).toBeNull();
  });

  it('the row says who decides at full text', async () => {
    openFull([report()], {cfg: config({...FULL, full_text_reviewer_count: 2, full_text_decides: 'two_people'})});
    expect(await screen.findByRole('button', {name: /Who decides.*Two people decide\./})).toBeInTheDocument();
  });

  it('new full texts after finishing are said, apart from title and abstract', async () => {
    const done = openFull([excluded(1)]);
    await heading('1 screened.');
    done.unmount();
    clearAnswerQueues();
    openFull([excluded(1, {article_id: 'art1x'}), report(), report()]);
    expect(await heading('2 new full texts to read')).toBeInTheDocument();
  });

  it('a list that did not load: one line and Retry', async () => {
    const {user} = openFull([report()]);
    let broken = true;
    server.use(http.get(RECORDS_URL, () => (broken ? fail(500, 'INTERNAL_ERROR') : ok(held.full))));
    // The first read may already be there: the home keeps what it has, so read anew.
    client.clear();
    cleanup();
    clearAnswerQueues();
    renderHome({phase: 'full_text'});
    expect(await screen.findByText('Could not load the records')).toBeInTheDocument();
    broken = false;
    await user.click(screen.getByRole('button', {name: 'Try again'}));
    expect(await heading('1 full text left')).toBeInTheDocument();
  });
});
