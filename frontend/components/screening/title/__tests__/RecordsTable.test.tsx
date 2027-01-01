import {act, cleanup, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {useSearchParams} from 'react-router';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {
  config,
  FT,
  ftConfig,
  RECORDS_URL,
  row,
  VIEWER,
} from '@/components/screening/__tests__/screening.fixtures';
import {RecordsPage} from '@/components/screening/title/RecordsPage';
import {TooltipProvider} from '@/components/ui/tooltip';
import {useKeyboardShortcuts} from '@/hooks/useKeyboardShortcuts';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import {screeningPlace} from '@/lib/screening/place';
import {setSingleKeys} from '@/lib/singleKeys';
import type {ScreeningConfigRead, ScreeningPhase} from '@/services/screeningService';
import {server} from '@/test/mocks/server';

import {address, fakeScrolling, renderList, serveLists, windowWidth} from './listHarness';

const ALPHA = row({my_decision: 'exclude', status: 'excluded', outcome: 'exclude'});
const BETA = row({article_id: 'art2', assignment_id: 'a2', queue_rank: 2, title: 'Beta cohort', first_author: 'Barros, M'});
/** A colleague answered; the server says nothing of it to me. */
const GAMMA = row({article_id: 'art3', assignment_id: 'a3', queue_rank: 3, title: 'Gamma review'});

const request = {requesting: false, requestFailed: false, request: vi.fn(), stopped: false, retry: vi.fn()};
function List({phase, cfg}: {phase: ScreeningPhase; cfg: ScreeningConfigRead}) {
  const [params] = useSearchParams();
  return (
    <RecordsPage
      phase={phase}
      projectId="p1"
      config={cfg}
      show={screeningPlace(params, {canManage: false}).show}
      check={undefined}
      request={request}
      onSetup={vi.fn()}
      onAiMatch={vi.fn()}
    />
  );
}

const show = (overrides: Parameters<typeof config>[0] = {}) =>
  renderList(<List phase="title_abstract" cfg={config(overrides)} />, 'title_abstract');

const many = (count: number) =>
  Array.from({length: count}, (_, n) =>
    row({article_id: `art${n}`, assignment_id: `a${n}`, queue_rank: n, title: `Record ${n}`}),
  );

/** The shell's `G` sequences, which the app always has mounted. */
function ShellKeys() {
  useKeyboardShortcuts({enabled: true, bindings: [{type: 'sequence', prefix: 'g', key: 'r', handler: () => {}}]});
  return null;
}

const button = (name: string) => screen.getByRole('button', {name});
const opener = button;

let restoreScrolling: () => void;
let width: ReturnType<typeof windowWidth>;

beforeEach(() => {
  restoreScrolling = fakeScrolling();
  width = windowWidth(1280);
});

afterEach(() => {
  cleanup();
  clearAnswerQueues();
  restoreScrolling();
  width.restore();
  setSingleKeys(true);
  vi.restoreAllMocks();
});

describe('The records of a phase', () => {
  it('lists article, year, source and my answer in queue order', async () => {
    serveLists([BETA, ALPHA]);
    show();
    const table = await screen.findByRole('table');
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
      '',
      'Article',
      'Year',
      'Source',
      'Your answer',
    ]);
    const [, first, second] = within(table).getAllByRole('row');
    expect(first).toHaveTextContent(/Alpha trial.*Smith J.*2021.*PubMed.*Exclude/);
    expect(second).toHaveTextContent(/Beta cohort.*Barros, M/);
  });

  // jsdom has no layout: this pins the class contract. 12px inside the border, and 16px each way.
  it('gives a finger 44px on the 14px boxes', async () => {
    serveLists([ALPHA]);
    show();
    await screen.findByRole('table');
    for (const box of screen.getAllByRole('checkbox')) {
      expect(box).toHaveClass('h-3.5', '[@media(pointer:coarse)]:after:-inset-4');
    }
  });

  it('a viewer reads the outcome in place of Your answer', async () => {
    serveLists([
      row({status: 'included', outcome: 'include'}),
      row({article_id: 'art2', assignment_id: 'a2', queue_rank: 2, title: 'Beta cohort', status: 'in_review'}),
    ]);
    show(VIEWER);
    const table = await screen.findByRole('table');
    expect(within(table).queryByRole('columnheader', {name: 'Your answer'})).toBeNull();
    expect(within(table).getByRole('columnheader', {name: 'Outcome'})).toBeInTheDocument();
    const [, first, second] = within(table).getAllByRole('row');
    expect(first).toHaveTextContent('Include');
    expect(second).toHaveTextContent('In review');
  });

  it("a reviewer's list never shows an outcome that is not theirs to see", async () => {
    serveLists([
      GAMMA,
      row({article_id: 'art4', assignment_id: 'a4', queue_rank: 4, title: 'Delta', status: 'waiting', my_decision: 'maybe'}),
    ]);
    show();
    const table = await screen.findByRole('table');
    const [, gamma, delta] = within(table).getAllByRole('row');
    for (const word of ['Include', 'Exclude', 'Maybe']) expect(gamma).not.toHaveTextContent(word);
    expect(delta).toHaveTextContent('Maybe');
    expect(delta).not.toHaveTextContent('Include');
  });

  it('opens a record with a history step', async () => {
    const user = userEvent.setup();
    serveLists([ALPHA, BETA]);
    show();
    await screen.findByRole('table');
    await user.click(opener('Beta cohort'));
    expect(address().get('screeningTab')).toBe('title_abstract');
    expect(address().get('article')).toBe('art2');
    await user.click(screen.getByRole('button', {name: 'Back to the list'}));
    await waitFor(() => expect(document.activeElement).toBe(opener('Beta cohort')));
  });

  it('is one tab stop; arrows, J, K, Enter and x', async () => {
    const user = userEvent.setup();
    serveLists([ALPHA, BETA, GAMMA]);
    show();
    const table = await screen.findByRole('table');
    const stops = () => [...table.querySelectorAll<HTMLElement>('tbody button')].filter((el) => el.tabIndex === 0);
    expect(stops()).toEqual([opener('Alpha trial')]);

    opener('Alpha trial').focus();
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(opener('Beta cohort'));
    expect(stops()).toEqual([opener('Beta cohort')]);
    await user.keyboard('j');
    expect(document.activeElement).toBe(opener('Gamma review'));
    await user.keyboard('k');
    expect(document.activeElement).toBe(opener('Beta cohort'));
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(opener('Alpha trial'));
    await user.keyboard('x');
    expect(screen.getByRole('checkbox', {name: 'Select Alpha trial'})).toBeChecked();
    await user.keyboard('x');
    expect(screen.getByRole('checkbox', {name: 'Select Alpha trial'})).not.toBeChecked();
    await user.keyboard('j{Enter}');
    expect(address().get('article')).toBe('art2');
  });

  it('with single keys off, arrows and Enter still work, and J and x do nothing', async () => {
    const user = userEvent.setup();
    setSingleKeys(false);
    serveLists([ALPHA, BETA]);
    show();
    await screen.findByRole('table');
    opener('Alpha trial').focus();
    await user.keyboard('jx');
    expect(document.activeElement).toBe(opener('Alpha trial'));
    expect(screen.getByRole('checkbox', {name: 'Select Alpha trial'})).not.toBeChecked();
    await user.keyboard(' ');
    expect(screen.getByRole('checkbox', {name: 'Select Alpha trial'})).toBeChecked();
    await user.keyboard('{ArrowDown}{Enter}');
    expect(address().get('article')).toBe('art2');
  });

  it('opening a record keeps which list it is, and nothing else of the place', async () => {
    const user = userEvent.setup();
    serveLists([ALPHA, BETA]);
    renderList(<List phase="title_abstract" cfg={config()} />, 'title_abstract', '&show=all&pdf=missing&read=1&phase=x&status=all');
    await screen.findByRole('table');
    await user.click(opener('Beta cohort'));
    expect(Object.fromEntries(address())).toEqual({
      tab: 'screening',
      screeningTab: 'title_abstract',
      show: 'all',
      pdf: 'missing',
      article: 'art2',
    });
  });

  it('Space checks and unchecks the focused row, once per press, and opens nothing', async () => {
    const user = userEvent.setup();
    serveLists([ALPHA, BETA]);
    show();
    await screen.findByRole('table');
    opener('Beta cohort').focus();
    const box = screen.getByRole('checkbox', {name: 'Select Beta cohort'});
    await user.keyboard('{ >3/}');
    expect(box).toBeChecked();
    expect(opener('Beta cohort')).toHaveFocus();
    await user.keyboard(' ');
    expect(box).not.toBeChecked();
    expect(address().get('article')).toBeNull();
    // Other places keep their own Space.
    await user.type(screen.getByPlaceholderText('Search articles…'), 'a b');
    expect(screen.getByPlaceholderText('Search articles…')).toHaveValue('a b');
  });

  it('the search text is there again after a record was opened, and gone when the list is opened anew', async () => {
    const user = userEvent.setup();
    serveLists([ALPHA, BETA]);
    const {unmount} = show();
    await screen.findByRole('table');
    await user.type(screen.getByPlaceholderText('Search articles…'), 'beta');
    await user.click(opener('Beta cohort'));
    await user.click(screen.getByRole('button', {name: 'Back to the list'}));
    expect(screen.getByPlaceholderText('Search articles…')).toHaveValue('beta');
    await waitFor(() => expect(opener('Beta cohort')).toHaveFocus());
    expect(screen.queryByRole('button', {name: 'Alpha trial'})).toBeNull();
    unmount();

    show();
    await screen.findByRole('table');
    expect(screen.getByPlaceholderText('Search articles…')).toHaveValue('');
  });

  it('a letter after G runs no list key', async () => {
    const user = userEvent.setup();
    serveLists([ALPHA, BETA]);
    renderList(
      <>
        <ShellKeys />
        <List phase="title_abstract" cfg={config()} />
      </>,
      'title_abstract',
    );
    await screen.findByRole('table');
    opener('Alpha trial').focus();
    await user.keyboard('gj');
    expect(document.activeElement).toBe(opener('Alpha trial'));
  });

  it('Back gives the focus to a row that was outside the window', async () => {
    const user = userEvent.setup();
    serveLists(many(300));
    show();
    const table = await screen.findByRole('table');
    expect(screen.queryByRole('button', {name: 'Record 200'})).toBeNull();
    table.closest<HTMLElement>('[data-record-scroller]')!.scrollTo({top: 200 * 48});
    await user.click(await screen.findByRole('button', {name: 'Record 200'}));
    await user.click(screen.getByRole('button', {name: 'Back to the list'}));
    await waitFor(() => expect(document.activeElement).toHaveTextContent('Record 200'), {timeout: 3000});
  });

  it('2,000 rows draw only the visible ones', async () => {
    serveLists(many(2000));
    show();
    const table = await screen.findByRole('table');
    expect(table).toHaveAttribute('aria-rowcount', '2001');
    expect(within(table).getAllByRole('row').length).toBeLessThan(60);
  });

  it('search keeps focus and text when the width crosses 800', async () => {
    const user = userEvent.setup();
    serveLists([ALPHA, BETA]);
    show();
    await screen.findByRole('table');
    const field = screen.getByPlaceholderText('Search articles…');
    await user.type(field, 'beta');
    for (const next of [799, 390, 1280]) {
      act(() => width.set(next));
      expect(screen.getByPlaceholderText('Search articles…')).toBe(field);
      expect(document.activeElement).toBe(field);
      expect(field).toHaveValue('beta');
    }
    expect(screen.queryByRole('button', {name: 'Alpha trial'})).toBeNull();
  });

  it('⌘F goes to the search field', async () => {
    serveLists([ALPHA]);
    show();
    await screen.findByRole('table');
    fireEvent.keyDown(window, {key: 'f', metaKey: true});
    expect(document.activeElement).toBe(screen.getByPlaceholderText('Search articles…'));
  });

  it('at 390 each record is a card: title, name and year, my answer', async () => {
    width.set(390);
    serveLists([row({my_decision: 'include', status: 'included', first_author: 'Barros, M', publication_year: 2022})]);
    show();
    const card = (await screen.findByRole('button', {name: 'Alpha trial'})).closest<HTMLElement>('[role="listitem"]')!;
    expect(screen.queryByRole('table')).toBeNull();
    expect(card).toHaveTextContent(/Alpha trial.*Barros 2022.*Include/);
  });

  it('export holds the checked rows', async () => {
    const user = userEvent.setup();
    const blobs: Blob[] = [];
    const names: string[] = [];
    let isRevokedAtOnce: boolean | null = null;
    URL.createObjectURL = vi.fn((blob: Blob) => (blobs.push(blob), 'blob:x'));
    const revoke = (URL.revokeObjectURL = vi.fn());
    // Safari and Firefox cancel a download whose address is gone in the same task.
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
      queueMicrotask(() => {
        isRevokedAtOnce = revoke.mock.calls.length > 0;
      });
    });
    serveLists([ALPHA, BETA, GAMMA]);
    show();
    await screen.findByRole('table');
    await user.click(screen.getByRole('checkbox', {name: 'Select Beta cohort'}));
    await user.click(screen.getByRole('button', {name: 'Export selected'}));
    const csv = await blobs[0].text();
    expect(csv.split('\r\n')).toHaveLength(2);
    expect(csv).toContain('art2');
    expect(names).toEqual(['screening-records.csv']);
    await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:x'));
    expect(isRevokedAtOnce).toBe(false);
  });

  it('shift-click checks a range, and the header box checks every shown row', async () => {
    const user = userEvent.setup();
    serveLists(many(5));
    show();
    await screen.findByRole('table');
    await user.click(screen.getByRole('checkbox', {name: 'Select Record 1'}));
    await user.keyboard('{Shift>}');
    await user.click(screen.getByRole('checkbox', {name: 'Select Record 3'}));
    await user.keyboard('{/Shift}');
    expect(screen.getByText('3 selected')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', {name: 'Select all articles'}));
    expect(screen.getByText('5 selected')).toBeInTheDocument();
  });

  it('what is checked is said in the head of the table, so that no row moves', async () => {
    const user = userEvent.setup();
    serveLists(many(3));
    show();
    await screen.findByRole('table');
    await user.click(screen.getByRole('checkbox', {name: 'Select Record 1'}));
    expect(screen.getByText('1 selected').closest('thead')).not.toBeNull();
    expect(button('Export selected').closest('thead')).not.toBeNull();
    // The column keeps its name.
    expect(screen.getByRole('columnheader', {name: /^Article\b/})).toBeInTheDocument();
  });

  it('another search unchecks: nothing out of sight is exported', async () => {
    const user = userEvent.setup();
    serveLists([ALPHA, BETA]);
    show();
    await screen.findByRole('table');
    await user.click(screen.getByRole('checkbox', {name: 'Select Alpha trial'}));
    await user.type(screen.getByPlaceholderText('Search articles…'), 'beta');
    expect(screen.queryByText(/selected/)).toBeNull();
    await user.clear(screen.getByPlaceholderText('Search articles…'));
    expect(screen.getByRole('checkbox', {name: 'Select Alpha trial'})).not.toBeChecked();
  });

  it.each([
    ['a short list', 60, 1500, 'Record 35'],
    ['a list of which a window is mounted', 300, 9600, 'Record 205'],
  ])('Back puts the row of %s where it stood', async (_, length, scrolled, name) => {
    const user = userEvent.setup();
    serveLists(many(length));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const at = this.closest('[data-index]')?.getAttribute('data-index');
      const top = 100 + (at ? 32 + Number(at) * 48 - (this.closest('[data-record-scroller]')?.scrollTop ?? 0) : 0);
      const height = this.hasAttribute('data-record-scroller') ? 600 : 48;
      return {top, bottom: top + height, height, width: 800, left: 0, right: 800, x: 0, y: top, toJSON: () => ({})};
    });
    show();
    const scroller = () => document.querySelector<HTMLElement>('[data-record-scroller]')!;
    await screen.findByRole('table');
    act(() => scroller().scrollTo({top: scrolled}));
    await user.click(await screen.findByRole('button', {name}));
    await user.click(screen.getByRole('button', {name: 'Back to the list'}));
    await waitFor(() => expect(opener(name)).toHaveFocus());
    expect(scroller().scrollTop).toBe(scrolled);
  });

  it('a window takes the height of a row as it is, not rounded: else rows drift from where they are thought to be', async () => {
    serveLists(many(300));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const height = this.hasAttribute('data-record-row') ? 31.5 : 600;
      return {top: 0, bottom: height, height, width: 800, left: 0, right: 800, x: 0, y: 0, toJSON: () => ({})};
    });
    show();
    const table = await screen.findByRole('table');
    const measured = table.querySelectorAll('[data-record-row]').length;
    act(() => document.querySelector('[data-record-scroller]')!.scrollTo({top: 9600}));
    await screen.findByRole('button', {name: 'Record 205'});
    const first = Number(table.querySelector('[data-record-row]')!.getAttribute('data-index'));
    const above = table.querySelector<HTMLElement>('tbody > [aria-hidden]')!;
    // Those that were never mounted are taken for 48.
    expect(parseFloat(above.style.height)).toBe(measured * 31.5 + (first - measured) * 48);
  });

  it('a long title has two lines', async () => {
    serveLists([ALPHA]);
    show();
    expect(await screen.findByRole('button', {name: 'Alpha trial'})).toHaveClass('line-clamp-2');
  });

  it('⌘A checks only what the search shows, and Esc unchecks it', async () => {
    const user = userEvent.setup();
    serveLists([ALPHA, BETA, GAMMA]);
    show();
    await screen.findByRole('table');
    await user.type(screen.getByPlaceholderText('Search articles…'), 'beta');
    await user.click(document.body);
    await user.keyboard('{Meta>}a{/Meta}');
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByText(/selected/)).toBeNull();
    expect(screen.getByRole('checkbox', {name: 'Select Beta cohort'})).not.toBeChecked();
  });

  it('a later read moves no focus, and a checked record that is gone is not counted', async () => {
    const user = userEvent.setup();
    serveLists([ALPHA, BETA, GAMMA]);
    const {client} = show();
    await screen.findByRole('table');
    await user.click(screen.getByRole('checkbox', {name: 'Select Alpha trial'}));
    await user.click(screen.getByRole('checkbox', {name: 'Select Beta cohort'}));
    opener('Alpha trial').focus();
    const box = screen.getByRole('checkbox', {name: 'Select Gamma review'});
    box.focus();
    serveLists([{...ALPHA, queue_rank: 9}, GAMMA]);
    await act(() => client.refetchQueries());
    await waitFor(() => expect(screen.queryByRole('button', {name: 'Beta cohort'})).toBeNull());
    const [, first] = within(screen.getByRole('table')).getAllByRole('row');
    expect(first).toHaveTextContent('Gamma review');
    expect(box).toHaveFocus();
    expect(screen.getByText('1 selected')).toBeInTheDocument();
  });

  it.each([1280, 390])('at %s says why a record is in nobody’s queue', async (at) => {
    width.set(at);
    serveLists([
      row({held_as_duplicate: true}),
      row({article_id: 'art2', assignment_id: 'a2', queue_rank: 2, title: 'Beta cohort', selected_elsewhere: true}),
    ]);
    show();
    const line = (name: string) => opener(name).closest<HTMLElement>('[data-record-row]')!;
    await screen.findByRole('button', {name: 'Alpha trial'});
    expect(line('Alpha trial')).toHaveTextContent('Possible duplicate');
    expect(line('Beta cohort')).toHaveTextContent('Selected elsewhere');
  });

  it('says when nothing matches the search, and clears it', async () => {
    const user = userEvent.setup();
    serveLists([ALPHA]);
    show();
    await screen.findByRole('table');
    await user.type(screen.getByPlaceholderText('Search articles…'), 'zzz');
    expect(screen.getByText('No articles match')).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: 'Clear search'}));
    expect(opener('Alpha trial')).toBeInTheDocument();
  });

  it('an empty project has one sentence and the way to Articles', async () => {
    serveLists([]);
    show();
    expect(await screen.findByRole('link', {name: 'Import articles'})).toBeInTheDocument();
  });

  it('keeps the list, its search and its focus when a later read fails', async () => {
    const user = userEvent.setup();
    serveLists([ALPHA, BETA]);
    const {client} = show();
    await screen.findByRole('table');
    opener('Beta cohort').focus();
    let asked = 0;
    server.use(
      http.get(RECORDS_URL, () => {
        asked += 1;
        return HttpResponse.json({ok: false, error: {code: 'X', message: 'Broke'}}, {status: 400});
      }),
    );
    await act(() => client.refetchQueries().catch(() => {}));
    expect(asked).toBeGreaterThan(0);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(document.activeElement).toBe(opener('Beta cohort'));
    await user.keyboard('{Enter}');
    expect(address().get('article')).toBe('art2');
  });

  it('a row that is not in the list any more takes no focus when it is there again', async () => {
    const user = userEvent.setup();
    serveLists([ALPHA, BETA]);
    const {client} = show();
    await screen.findByRole('table');
    await user.click(opener('Beta cohort'));
    serveLists([ALPHA]);
    await act(() => client.refetchQueries());
    await user.click(screen.getByRole('button', {name: 'Back to the list'}));
    await screen.findByRole('table');
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.queryByRole('button', {name: 'Beta cohort'})).toBeNull();
    const field = screen.getByPlaceholderText('Search articles…');
    await user.click(field);
    serveLists([ALPHA, BETA]);
    await act(() => client.refetchQueries());
    await screen.findByRole('button', {name: 'Beta cohort'});
    expect(document.activeElement).toBe(field);
  });

  it('a failed read shows one line and Retry', async () => {
    server.use(http.get(RECORDS_URL, () => HttpResponse.json({ok: false, error: {code: 'X', message: 'Broke'}}, {status: 500})));
    show();
    expect(await screen.findByRole('button', {name: 'Try again'}, {timeout: 5000})).toBeInTheDocument();
  });
});

describe('The records of a phase at full text', () => {
  const READ = row({...FT, title: 'Alpha trial', has_pdf: true, my_decision: 'exclude', status: 'excluded', outcome: 'exclude', my_exclusion_reason: 'Animal study', outcome_exclusion_reason: 'Animal study'});
  const LOST = row({...FT, article_id: 'art2', assignment_id: 'a2', queue_rank: 2, title: 'Beta cohort', status: 'not_retrieved', my_decision: 'not_retrieved'});
  const LEFT = row({...FT, article_id: 'art3', assignment_id: 'a3', queue_rank: 3, title: 'Gamma review'});
  const FULL_ROWS = [READ, LOST, LEFT];

  function showFull(rest = '&show=all', overrides: Parameters<typeof config>[0] = {}) {
    return renderList(
      <TooltipProvider>
        <List phase="full_text" cfg={ftConfig(overrides)} />
      </TooltipProvider>,
      'full_text',
      rest,
    );
  }

  /** The CSV files a person downloads, as text. */
  function downloads() {
    const blobs: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => (blobs.push(blob), 'blob:x'));
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    return blobs;
  }

  it('has the PDF, my answer with its reason, and Not retrieved', async () => {
    serveLists([], FULL_ROWS);
    showFull();
    const table = await screen.findByRole('table');
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
      '',
      'Article',
      'Year',
      'Source',
      'PDF',
      'Your answer',
    ]);
    const [, read, lost, left] = within(table).getAllByRole('row');
    expect(read).toHaveTextContent(/Alpha trial.*Added.*Exclude.*Animal study/);
    expect(lost).toHaveTextContent(/Beta cohort.*Missing.*Not retrieved/);
    expect(left).toHaveTextContent(/Gamma review.*Missing$/);
  });

  it('in a narrow list the PDF state goes under the title, so that the title keeps its room', async () => {
    serveLists([], FULL_ROWS);
    showFull();
    const table = await screen.findByRole('table');
    // jsdom has no layout: each state is there twice, and the width of the list shows one of them.
    expect(within(table).getByRole('columnheader', {name: 'PDF'})).toHaveClass('hidden', '@2xl:table-cell');
    const [, read, lost] = within(table).getAllByRole('row');
    expect(within(read).getByText('PDF added')).toHaveClass('@2xl:hidden');
    expect(within(lost).getByText('PDF missing')).toHaveClass('@2xl:hidden');
  });

  it('without an author the PDF state starts where the title starts', async () => {
    serveLists([], [{...READ, first_author: null, journal_title: null}]);
    showFull();
    const line = (await screen.findByText('PDF added')).parentElement!;
    expect(line.children).toHaveLength(1);
  });

  it('Add PDFs has the focus again when its dialog closes', async () => {
    serveLists([], FULL_ROWS);
    showFull();
    await userEvent.click(await screen.findByRole('button', {name: 'Add PDFs'}));
    await screen.findByRole('dialog', {name: 'Add PDFs to full-text articles'});
    // The list behind it takes no key.
    fireEvent.keyDown(window, {key: 'x'});
    expect(screen.queryByText('1 selected')).toBeNull();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(screen.getByRole('button', {name: 'Add PDFs'})).toHaveFocus());
  });

  it('a viewer reads the outcome with its reason, and adds nothing', async () => {
    serveLists([], [{...READ, my_decision: null, my_exclusion_reason: null}]);
    showFull('&show=all', VIEWER);
    const table = await screen.findByRole('table');
    expect(within(table).getAllByRole('row')[1]).toHaveTextContent(/Exclude.*Animal study/);
    expect(screen.queryByRole('button', {name: /Add PDF/})).toBeNull();
    expect(screen.getByRole('button', {name: 'Export excluded articles'})).toBeInTheDocument();
  });

  it('the PDF filter and the search work together, and Back keeps both', async () => {
    const user = userEvent.setup();
    serveLists([], FULL_ROWS);
    showFull();
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', {name: 'Show them'}));
    expect(address().toString()).toBe('tab=screening&screeningTab=full_text&show=all&pdf=missing');
    expect(screen.queryByRole('button', {name: 'Alpha trial'})).toBeNull();
    await user.type(screen.getByPlaceholderText('Search articles…'), 'gamma');
    expect(screen.queryByRole('button', {name: 'Beta cohort'})).toBeNull();

    await user.click(opener('Gamma review'));
    expect(Object.fromEntries(address())).toMatchObject({show: 'all', pdf: 'missing', article: 'art3'});
    await user.click(screen.getByRole('button', {name: 'Back to the list'}));
    await waitFor(() => expect(opener('Gamma review')).toHaveFocus());
    expect(screen.getByPlaceholderText('Search articles…')).toHaveValue('gamma');
    expect(screen.queryByRole('button', {name: 'Beta cohort'})).toBeNull();

    await user.click(screen.getByRole('button', {name: 'Show all'}));
    expect(address().has('pdf')).toBe(false);
  });

  it('Show them unchecks: nothing out of sight is exported', async () => {
    const user = userEvent.setup();
    serveLists([], FULL_ROWS);
    showFull();
    await user.click(await screen.findByRole('checkbox', {name: 'Select Alpha trial'}));
    await user.click(button('Show them'));
    expect(screen.queryByText(/selected/)).toBeNull();
    expect(address().get('pdf')).toBe('missing');
  });

  it('nothing matches: Clear search leaves the PDF filter, which has its own way out', async () => {
    const user = userEvent.setup();
    serveLists([], FULL_ROWS);
    showFull('&show=all&pdf=missing');
    await screen.findByRole('table');
    await user.type(screen.getByPlaceholderText('Search articles…'), 'alpha');
    expect(screen.getByText('No articles match')).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: 'Clear search'}));
    expect(opener('Beta cohort')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Alpha trial'})).toBeNull();
    await user.click(screen.getByRole('button', {name: 'Show all'}));
    expect(opener('Alpha trial')).toBeInTheDocument();
    expect(address().toString()).toBe('tab=screening&screeningTab=full_text&show=all');
  });

  it('nothing without a PDF: one sentence, and the way to every record', async () => {
    const user = userEvent.setup();
    serveLists([], [READ]);
    showFull('&show=all&pdf=missing');
    expect(await screen.findByText('No full text needs a PDF now.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: 'Show all'}));
    expect(opener('Alpha trial')).toBeInTheDocument();
  });

  it('an address with only the ones that have a PDF can be left', async () => {
    const user = userEvent.setup();
    serveLists([], FULL_ROWS);
    showFull('&show=all&pdf=attached');
    await screen.findByRole('table');
    expect(screen.queryByRole('button', {name: 'Beta cohort'})).toBeNull();
    await user.click(screen.getByRole('button', {name: 'Show all'}));
    expect(opener('Beta cohort')).toBeInTheDocument();
  });

  it('export holds the checked rows, with reasons', async () => {
    const user = userEvent.setup();
    const blobs = downloads();
    serveLists([], FULL_ROWS);
    showFull();
    await screen.findByRole('table');
    await user.click(screen.getByRole('checkbox', {name: 'Select Alpha trial'}));
    await user.click(screen.getByRole('button', {name: 'Export selected'}));
    const csv = await blobs[0].text();
    expect(csv.split('\r\n')).toHaveLength(2);
    expect(csv).toContain('Animal study');
  });

  it('Export excluded articles holds all of them, whatever the filter', async () => {
    const user = userEvent.setup();
    const blobs = downloads();
    serveLists([], FULL_ROWS);
    showFull('&show=all&pdf=missing');
    await screen.findByRole('table');
    expect(screen.queryByRole('button', {name: 'Alpha trial'})).toBeNull();
    await user.click(screen.getByRole('button', {name: 'Export excluded articles'}));
    const csv = await blobs[0].text();
    expect(csv.split('\r\n')).toHaveLength(2);
    expect(csv).toContain('Alpha trial');
    expect(csv).toContain('Animal study');
  });

  it('nothing kept yet: the way back to Title & abstract', async () => {
    const user = userEvent.setup();
    serveLists([ALPHA], []);
    showFull('&show=all&pdf=missing');
    await user.click(await screen.findByRole('button', {name: 'Title & abstract'}));
    expect(address().toString()).toBe('tab=screening&screeningTab=title_abstract');
  });

  it('a list that did not load: one line and Retry', async () => {
    const user = userEvent.setup();
    server.use(http.get(RECORDS_URL, () => HttpResponse.json({ok: false, error: {code: 'X', message: 'Broke'}}, {status: 400})));
    showFull();
    expect(await screen.findByText('Could not load the articles')).toBeInTheDocument();
    serveLists([], FULL_ROWS);
    await user.click(screen.getByRole('button', {name: 'Try again'}));
    expect(await screen.findByRole('table')).toBeInTheDocument();
  });

  it('at 390 the rows are cards with title, answer and PDF', async () => {
    width.set(390);
    serveLists([], FULL_ROWS);
    showFull();
    const card = (name: string) => opener(name).closest<HTMLElement>('[role="listitem"]')!;
    await screen.findByRole('button', {name: 'Alpha trial'});
    expect(screen.queryByRole('table')).toBeNull();
    expect(card('Alpha trial')).toHaveTextContent(/Alpha trial.*Animal study.*PDF added.*Exclude/);
    expect(card('Beta cohort')).toHaveTextContent(/Beta cohort.*PDF missing.*Not retrieved/);
  });
});
