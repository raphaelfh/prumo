/**
 * ScreeningWorkspace at `full_text` (spec §7): the list-level states, the
 * full-text status views, the PDF column and filter, the Reason column on by
 * default, "Start screening", the list shortcuts standing down while
 * maximized, the outer shell winning ⇧⌘\ and Escape over the nested PDF
 * split, the unknown `?status=` rewrite, "Export excluded reports" and "Send
 * to full text". `RunPdfContent` is a stub: it pulls pdfjs.
 */
import {fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http} from 'msw';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('sonner', () => ({toast: Object.assign(vi.fn(), {success: vi.fn(), error: vi.fn(), warning: vi.fn()})}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({user: {id: 'u1'}, session: null, loading: false, signOut: vi.fn()}),
}));
vi.mock('@/services/articlesService', () => ({
  uploadArticleFile: vi.fn(),
  fetchMainFileInfo: vi.fn(),
}));
vi.mock('@/components/runs/RunPdfContent', () => ({
  RunPdfContent: () => <div data-testid="pdf" />,
}));

import {toast} from 'sonner';

import {fetchMainFileInfo} from '@/services/articlesService';
import type {ScreeningConfigRead, ScreeningRecordRow} from '@/services/screeningService';
import {server} from '@/test/mocks/server';

import {
  config,
  fail,
  assignmentFor,
  MANAGER,
  ok,
  panel,
  RECORDS_URL,
  records,
  renderWorkspace,
  REVIEWER,
  row,
  search,
  serveAssignments,
  serveRecords,
  VIEWER,
} from './screeningWorkspace.fixtures';

// The screening toolbar's "Open included reports" link reads the review scope.
vi.mock('@/services/articleScopeService', async () => (await import('@/test/helpers/scopeMocks')).scopeServiceMock([]));

const FILES_URL = '*/api/v1/articles/:articleId/files';
const TEXT_BLOCKS_URL = '*/api/v1/article-files/:fileId/text-blocks';

const MAIN_FILE = {
  id: 'f1',
  fileRole: 'MAIN',
  fileType: 'application/pdf',
  storageKey: 'p1/art1/main.pdf',
  createdAt: '2026-10-01T00:00:00Z',
  extractionStatus: 'completed',
  originalFilename: 'main.pdf',
};

const FT = {phase: 'full_text', ta_outcome: 'include', ta_outcome_kind: 'consensus', ta_reviewer_count: 2} as const;
const WITH_PDF = row({...FT, title: 'Sepsis bundles', has_pdf: true});
const NO_PDF = row({...FT, article_id: 'art2', assignment_id: 'a2', queue_rank: 2, title: 'Asthma cohort'});
const EXCLUDED = row({
  ...FT,
  article_id: 'art3',
  assignment_id: 'a3',
  queue_rank: 3,
  title: '=Excluded trial',
  status: 'excluded',
  my_decision: 'exclude',
  my_exclusion_reason: 'Wrong population',
  outcome: 'exclude',
  outcome_exclusion_reason: 'Wrong population',
  has_pdf: true,
});
const GONE = row({
  ...FT,
  article_id: 'art4',
  assignment_id: 'a4',
  queue_rank: 4,
  title: 'Lost report',
  status: 'not_retrieved',
  my_decision: 'not_retrieved',
  outcome: 'not_retrieved',
});
const FT_ROWS = [WITH_PDF, NO_PDF, EXCLUDED, GONE];

/** Full text on, with reports enrolled. */
function ftConfig(overrides: Partial<ScreeningConfigRead> = {}): ScreeningConfigRead {
  return config({
    exclusion_reasons: ['Wrong population'],
    full_text_reviewer_count: 2,
    full_text_enrolled: 4,
    ...overrides,
  });
}

function renderFullText(cfg: ScreeningConfigRead = ftConfig(), path = '/projects/p1?tab=screening&screeningTab=full_text') {
  return renderWorkspace({cfg, path, phase: 'full_text'});
}

const originalMatchMedia = window.matchMedia;

/** jsdom's stub answers every query false, which reads as below `lg`. */
function setDesktop() {
  window.matchMedia = ((query: string) => ({
    matches: query.includes('min-width: 1024px'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

beforeEach(() => {
  vi.mocked(toast).mockClear();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  vi.mocked(fetchMainFileInfo).mockResolvedValue({ok: true, data: null} as never);
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
});

describe('Full-text workspace — list-level states', () => {
  it('shows skeleton rows', async () => {
    server.use(http.get(RECORDS_URL, () => new Promise(() => {})));
    renderFullText();
    const busy = await screen.findByRole('region', {name: 'Loading screening…'});
    expect(busy.querySelectorAll('[data-slot="skeleton-row"]').length).toBeGreaterThan(0);
  });

  it('shows an error with retry', async () => {
    let calls = 0;
    server.use(
      http.get(RECORDS_URL, () => {
        calls += 1;
        return fail(500, 'INTERNAL_ERROR');
      }),
    );
    const user = userEvent.setup();
    renderFullText();
    expect(await screen.findByText('Could not load screening')).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: 'Try again'}));
    await waitFor(() => expect(calls).toBe(2));
  });

  it('shows the 403 error state', async () => {
    server.use(http.get(RECORDS_URL, () => fail(403, 'FORBIDDEN')));
    renderFullText();
    expect(await screen.findByText('You do not have permission to do this.')).toBeInTheDocument();
  });

  it('reads the full-text phase', async () => {
    let phase: string | null = null;
    server.use(
      http.get(RECORDS_URL, ({request}) => {
        phase = new URL(request.url).searchParams.get('phase');
        return ok({exclusion_reasons: [], inclusion_criteria: [], phase: 'full_text', removed_duplicate_ids: [], reviewer_count: 2, rows: FT_ROWS});
      }),
    );
    renderFullText();
    expect(await screen.findByRole('button', {name: 'Sepsis bundles'})).toBeInTheDocument();
    expect(phase).toBe('full_text');
  });

  it.each([
    ['a manager', MANAGER],
    ['a member', REVIEWER],
    ['a viewer', VIEWER],
  ])('says kept records appear by themselves to %s', async (_role, flags) => {
    serveRecords([], 'full_text');
    renderFullText(ftConfig({...flags, full_text_enrolled: 0}));
    expect(await screen.findByRole('heading', {name: 'No records in full text yet'})).toBeInTheDocument();
    expect(screen.getByText('Records kept at title and abstract appear here by themselves.')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: /full text/})).toBeNull();
  });

  it('with no protocol criteria shows no criteria panel and offers the seven usual reasons', async () => {
    const usual = [
      'Wrong population', 'Wrong intervention or exposure', 'Wrong comparator', 'Wrong outcome',
      'Wrong study design', 'Wrong publication type', 'Other',
    ];
    server.use(
      http.get(RECORDS_URL, () =>
        ok({...records(FT_ROWS, 'full_text'), exclusion_reasons: usual}),
      ),
      http.get(FILES_URL, () => ok([])),
    );
    serveAssignments(FT_ROWS, (r) => ({...assignmentFor(r), exclusion_reasons: usual}));
    const user = userEvent.setup();
    renderFullText(ftConfig({...REVIEWER, exclusion_reasons: []}));

    await user.click(await screen.findByRole('button', {name: 'Start screening'}));
    await user.click(await screen.findByRole('button', {name: /^Exclude/}));

    const dialog = await screen.findByRole('dialog', {name: /reason/i});
    expect(within(dialog).getAllByRole('button').filter((b) => usual.some((u) => b.textContent?.includes(u))))
      .toHaveLength(7);
    expect(screen.queryByRole('complementary', {name: 'Screening criteria'})).toBeNull();
    expect(screen.queryByRole('button', {name: /^Criteria \(/})).toBeNull();
  });
});

describe('Full-text workspace — the list', () => {
  it('lists Not retrieved and hides the Maybe view', async () => {
    serveRecords(FT_ROWS, 'full_text');
    renderFullText(ftConfig(MANAGER));
    expect(await screen.findByRole('tab', {name: /^Not retrieved/})).toBeInTheDocument();
    expect(screen.queryByRole('tab', {name: /^Maybe/})).toBeNull();
  });

  it('shows the PDF column and filters missing PDFs', async () => {
    serveRecords(FT_ROWS, 'full_text');
    const user = userEvent.setup();
    renderFullText(ftConfig(MANAGER));
    await screen.findByRole('button', {name: 'Sepsis bundles'});
    expect(screen.getByRole('columnheader', {name: 'PDF'})).toBeInTheDocument();
    const withPdf = screen.getByRole('button', {name: 'Sepsis bundles'}).closest('tr')!;
    expect(within(withPdf).getByText('Attached')).toBeInTheDocument();
    const without = screen.getByRole('button', {name: 'Asthma cohort'}).closest('tr')!;
    expect(within(without).getByText('Missing')).toBeInTheDocument();

    await user.click(screen.getByRole('button', {name: 'Filter'}));
    await user.click(screen.getByLabelText('PDF'));
    await user.click(screen.getByRole('checkbox', {name: 'Missing'}));
    await waitFor(() => expect(screen.queryByRole('button', {name: 'Sepsis bundles'})).toBeNull());
    expect(screen.getByRole('button', {name: 'Asthma cohort'})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Lost report'})).toBeInTheDocument();
  });

  it('shows the Reason column by default', async () => {
    serveRecords(FT_ROWS, 'full_text');
    renderFullText(ftConfig(MANAGER));
    await screen.findByRole('button', {name: 'Sepsis bundles'});
    expect(screen.getByRole('columnheader', {name: 'Reason'})).toBeInTheDocument();
    const excluded = screen.getByRole('button', {name: '=Excluded trial'}).closest('tr')!;
    expect(within(excluded).getByText('Wrong population')).toBeInTheDocument();
  });

  it('shows the full-text decision in the Mine column', async () => {
    serveRecords(FT_ROWS, 'full_text');
    renderFullText(ftConfig(MANAGER));
    const gone = (await screen.findByRole('button', {name: 'Lost report'})).closest('tr')!;
    expect(within(gone).getAllByText('Not retrieved').length).toBeGreaterThan(0);
  });

  it('Start screening at full text', async () => {
    serveRecords(FT_ROWS, 'full_text');
    serveAssignments(FT_ROWS);
    server.use(http.get(FILES_URL, () => ok([])));
    const user = userEvent.setup();
    renderFullText(ftConfig(REVIEWER));
    await user.click(await screen.findByRole('button', {name: 'Start screening'}));
    await waitFor(() => expect(search().get('article')).toBe('art1'));
    expect(panel()).toHaveAttribute('data-maximized', 'true');
    expect(await screen.findByRole('heading', {name: 'Sepsis bundles'})).toBeInTheDocument();
  });

  it('shows no Start screening to a viewer', async () => {
    serveRecords(FT_ROWS, 'full_text');
    renderFullText(ftConfig(VIEWER));
    await screen.findByRole('button', {name: 'Sepsis bundles'});
    expect(screen.queryByRole('button', {name: 'Start screening'})).toBeNull();
  });

  it('list shortcuts are off while maximized', async () => {
    serveRecords(FT_ROWS, 'full_text');
    serveAssignments(FT_ROWS);
    server.use(http.get(FILES_URL, () => ok([])));
    const user = userEvent.setup();
    renderFullText(ftConfig(REVIEWER));
    const searchBox = await screen.findByPlaceholderText('Search records…');

    // Precondition: ⌘F focuses the list search while the list is showing.
    fireEvent.keyDown(document.body, {key: 'f', ctrlKey: true});
    expect(searchBox).toHaveFocus();
    searchBox.blur();

    await user.click(screen.getByRole('button', {name: 'Start screening'}));
    await waitFor(() => expect(panel()).toHaveAttribute('data-maximized', 'true'));
    fireEvent.keyDown(document.body, {key: 'f', ctrlKey: true});
    expect(searchBox).not.toHaveFocus();
  });

  it('outer ⇧⌘\\ and Escape win over the nested PDF split, one step per press', async () => {
    setDesktop();
    serveRecords(FT_ROWS, 'full_text');
    serveAssignments(FT_ROWS);
    server.use(
      http.get(FILES_URL, () => ok([MAIN_FILE])),
      http.get(TEXT_BLOCKS_URL, () => ok([])),
    );
    const user = userEvent.setup();
    renderFullText(ftConfig(REVIEWER));
    const chord = () => fireEvent.keyDown(window, {key: '|', code: 'Backslash', ctrlKey: true, shiftKey: true});
    const escape = () => fireEvent.keyDown(window, {key: 'Escape'});

    await user.click(await screen.findByRole('button', {name: 'Start screening'}));
    await waitFor(() => expect(panel()).toHaveAttribute('data-maximized', 'true'));
    expect(await screen.findByTestId('assessment-shell-form')).toBeInTheDocument();

    chord();
    await waitFor(() => expect(panel()).not.toHaveAttribute('data-maximized'));
    expect(screen.queryByTestId('assessment-shell-form')).toBeNull();
    expect(panel()).not.toBeNull();

    chord();
    await waitFor(() => expect(panel()).toHaveAttribute('data-maximized', 'true'));
    expect(screen.getByTestId('assessment-shell-form')).toBeInTheDocument();

    escape();
    await waitFor(() => expect(panel()).not.toHaveAttribute('data-maximized'));
    expect(panel()).not.toBeNull();

    escape();
    await waitFor(() => expect(panel()).toBeNull());
    expect(search().get('article')).toBe('art1');

    escape();
    await waitFor(() => expect(search().has('article')).toBe(false));
  });
});

describe('Full-text workspace — ?status=', () => {
  it.each(['maybe', 'bogus'])(
    'falls back to the role default for a status the phase lacks (%s)',
    async (status) => {
      serveRecords(FT_ROWS, 'full_text');
      renderFullText(ftConfig(REVIEWER), `/projects/p1?tab=screening&screeningTab=full_text&status=${status}`);
      await waitFor(() => expect(search().get('status')).toBe('to_screen'));
      expect(screen.getByRole('tab', {name: /^To screen/})).toHaveAttribute('aria-selected', 'true');
      expect(search().get('screeningTab')).toBe('full_text');
    },
  );

  it('keeps a status the phase lists', async () => {
    serveRecords(FT_ROWS, 'full_text');
    renderFullText(ftConfig(REVIEWER), '/projects/p1?tab=screening&screeningTab=full_text&status=not_retrieved');
    expect(await screen.findByRole('tab', {name: /^Not retrieved/})).toHaveAttribute('aria-selected', 'true');
    expect(search().get('status')).toBe('not_retrieved');
  });
});

describe('Export excluded reports', () => {
  const createObjectURL = vi.fn((_blob: Blob) => 'blob:excluded');
  const originals = {create: URL.createObjectURL, revoke: URL.revokeObjectURL};
  beforeEach(() => {
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = vi.fn();
    createObjectURL.mockClear();
  });
  afterEach(() => {
    URL.createObjectURL = originals.create;
    URL.revokeObjectURL = originals.revoke;
  });

  it('Export excluded reports downloads one row per excluded report', async () => {
    const second = row({
      ...FT,
      article_id: 'art5',
      assignment_id: 'a5',
      queue_rank: 5,
      title: 'Second excluded',
      status: 'excluded',
      outcome: 'exclude',
      outcome_exclusion_reason: 'Wrong population',
    });
    serveRecords([...FT_ROWS, second], 'full_text');
    const clicks: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicks.push(this.download);
    });
    const user = userEvent.setup();
    // A viewer exports too, and the view (To screen for a reviewer) does not narrow it.
    renderFullText(ftConfig(VIEWER), '/projects/p1?tab=screening&screeningTab=full_text&status=to_screen');
    await user.click(await screen.findByRole('button', {name: 'Export excluded reports'}));

    expect(clicks).toEqual(['excluded-reports.csv']);
    const lines = (await createObjectURL.mock.calls[0][0].text()).split('\r\n');
    expect(lines).toHaveLength(3);
    expect(lines[1].startsWith("'=Excluded trial,")).toBe(true);
    expect(lines[2].startsWith('Second excluded,')).toBe(true);
    click.mockRestore();
  });
});

describe('Title/abstract progress link', () => {
  it('opens full text and drops status and article', async () => {
    const ta: ScreeningRecordRow[] = [row(), row({article_id: 'art2', assignment_id: 'a2', queue_rank: 2, title: 'Beta'})];
    serveRecords(ta);
    serveAssignments(ta);
    const user = userEvent.setup();
    renderWorkspace({
      cfg: config({full_text_reviewer_count: 2, full_text_enrolled: 4}),
      path: '/projects/p1?tab=screening&screeningTab=title_abstract&status=all&article=art1',
    });
    await user.click(await screen.findByRole('button', {name: '4 in full text →'}));
    await waitFor(() => expect(search().get('screeningTab')).toBe('full_text'));
    expect(search().has('status')).toBe(false);
    expect(search().has('article')).toBe(false);
    expect(search().get('tab')).toBe('screening');
  });
});
