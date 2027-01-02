/**
 * Searching the project's reports for one to link: the cached library list, no search
 * endpoint. Removed duplicates and the current report are never offered; reports already
 * in a study are listed as unavailable with the reason.
 */
import {useState} from 'react';
import {render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/hooks/shared/useLibraryArticlesQuery', () => ({useLibraryArticlesQuery: vi.fn()}));
vi.mock('@/hooks/screening/useDuplicateGroups', () => ({useRemovedDuplicateIds: vi.fn()}));

import {ReportPicker} from '@/components/articles/ReportPicker';
import {useRemovedDuplicateIds} from '@/hooks/screening/useDuplicateGroups';
import {useLibraryArticlesQuery} from '@/hooks/shared/useLibraryArticlesQuery';

const ARTICLES = [
  {id: 'a1', title: 'ACME full paper', doi: null, pmid: null, authors: null, publication_year: 2024},
  {id: 'a2', title: 'ACME conference abstract', doi: null, pmid: null, authors: null, publication_year: 2023},
  {id: 'a3', title: 'ACME removed copy', doi: null, pmid: null, authors: null, publication_year: 2023},
  {id: 'a4', title: 'ACME protocol', doi: null, pmid: null, authors: null, publication_year: 2022},
  {id: 'a5', title: 'Unrelated cohort', doi: null, pmid: null, authors: null, publication_year: 2020},
];

const DUPLICATES = {article_ids: ['a3']};

const read = (over: Record<string, unknown> = {}) => ({
  data: undefined,
  isPending: false,
  isError: false,
  refetch: vi.fn(),
  ...over,
});

/** Holds the search text, as the dialogs do. */
function Picker(props: Omit<React.ComponentProps<typeof ReportPicker>, 'query' | 'onQueryChange'>) {
  const [query, setQuery] = useState('');
  return <ReportPicker {...props} query={query} onQueryChange={setQuery} />;
}

function setup(props: Partial<React.ComponentProps<typeof Picker>> = {}) {
  const onSelect = vi.fn();
  render(
    <Picker
      projectId="p1"
      currentId="a1"
      linkedLabels={new Map([['a4', 'ACME trial']])}
      selectedId={null}
      onSelect={onSelect}
      {...props}
    />,
  );
  return {onSelect};
}

const search = (text: string) =>
  userEvent.type(screen.getByRole('searchbox', {name: 'Search the project reports'}), text);

describe('ReportPicker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useLibraryArticlesQuery).mockReturnValue(read({data: ARTICLES}) as never);
    vi.mocked(useRemovedDuplicateIds).mockReturnValue(read({data: DUPLICATES}) as never);
  });

  it('asks for a search first and lists nothing', () => {
    setup();
    expect(screen.getByText('Search by title, author, DOI or PMID.')).toBeInTheDocument();
    expect(screen.queryByRole('list', {name: 'Matching reports'})).toBeNull();
  });

  it('tells reports with the same title apart by first author and year', async () => {
    const twin = (id: string, authors: string[] | null, publication_year: number | null) => ({
      id, title: 'Nurse-led clinics', doi: null, pmid: null, authors, publication_year,
    });
    const twins = [
      twin('b1', ['Barros, Ana', 'Costa, Rui'], 2018),
      twin('b2', ['Dias, Eva'], null),
      twin('b3', null, 2021),
      twin('b4', null, null),
    ];
    vi.mocked(useLibraryArticlesQuery).mockReturnValue(read({data: twins}) as never);
    setup();
    await search('nurse');
    const list = await screen.findByRole('list', {name: 'Matching reports'});
    expect(within(list).getAllByRole('button').map((one) => one.textContent?.trim())).toEqual([
      'Nurse-led clinics Barros 2018',
      'Nurse-led clinics Dias',
      'Nurse-led clinics 2021',
      'Nurse-led clinics',
    ]);
  });

  it('leaves out the reports the caller excludes', async () => {
    setup({excludeIds: new Set(['a2'])});
    await search('acme');
    const list = await screen.findByRole('list', {name: 'Matching reports'});
    expect(within(list).queryByText('ACME conference abstract')).toBeNull();
    expect(within(list).getByText('ACME protocol')).toBeInTheDocument();
  });

  it('reads the cached library and the duplicates of the project, nothing else', () => {
    setup();
    expect(useLibraryArticlesQuery).toHaveBeenCalledWith('p1');
    expect(useRemovedDuplicateIds).toHaveBeenCalledWith('p1');
  });

  it('leaves out the current report and a report removed as a duplicate', async () => {
    setup();
    await search('acme');
    const list = await screen.findByRole('list', {name: 'Matching reports'});
    const titles = within(list)
      .getAllByRole('listitem')
      .map((item) => item.textContent ?? '');
    expect(titles).toHaveLength(2);
    expect(titles.join('|')).toContain('ACME conference abstract');
    expect(titles.join('|')).toContain('ACME protocol');
    expect(titles.join('|')).not.toContain('ACME full paper');
    expect(titles.join('|')).not.toContain('ACME removed copy');
  });

  it('asks to refine the search when the results hit the cap, and not otherwise', async () => {
    const many = Array.from({length: 60}, (_, i) => ({
      id: `m${i}`, title: `Cohort report ${i}`, doi: null, pmid: null, authors: null, publication_year: 2020,
    })); // fmt: skip
    vi.mocked(useLibraryArticlesQuery).mockReturnValue(read({data: many}) as never);
    setup();
    await search('cohort');
    expect(await screen.findByText('Showing the first 50 matches. Refine your search to see more.')).toBeInTheDocument();
  });

  it('shows no refine note below the cap', async () => {
    setup();
    await search('acme');
    await screen.findByRole('list', {name: 'Matching reports'});
    expect(screen.queryByText(/Refine your search/)).toBeNull();
  });

  it('keeps a pair marked distinct available', async () => {
    setup();
    await search('unrelated');
    expect(await screen.findByRole('button', {name: /Unrelated cohort/})).toBeEnabled();
  });

  it('shows a report already in a study as unavailable, with the reason', async () => {
    const {onSelect} = setup();
    await search('protocol');
    const button = await screen.findByRole('button', {name: /ACME protocol/});
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription('Already in the study ACME trial');
    await userEvent.click(button);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('selects an available report', async () => {
    const {onSelect} = setup();
    await search('conference');
    await userEvent.click(await screen.findByRole('button', {name: /ACME conference abstract/}));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({id: 'a2'}));
  });

  it('marks the selected report as pressed', async () => {
    setup({selectedId: 'a2'});
    await search('conference');
    expect(await screen.findByRole('button', {name: /ACME conference abstract/})).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('says so when nothing matches', async () => {
    setup();
    await search('zzzz');
    expect(await screen.findByText('No report matches this search.')).toBeInTheDocument();
  });

  it('shows a busy region while either read loads', () => {
    vi.mocked(useRemovedDuplicateIds).mockReturnValue(read({isPending: true}) as never);
    setup();
    expect(screen.getByRole('status', {name: 'Loading project reports'})).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it('shows the error and retries the read that failed', async () => {
    const refetch = vi.fn();
    vi.mocked(useLibraryArticlesQuery).mockReturnValue(read({isError: true, refetch}) as never);
    setup();
    expect(screen.getByText('Could not load the project reports')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: 'Try again'}));
    expect(refetch).toHaveBeenCalled();
  });

  it('leaves out a removed record past the hundredth', async () => {
    const ids = Array.from({length: 150}, (_, i) => `gone${i}`);
    vi.mocked(useRemovedDuplicateIds).mockReturnValue(read({data: {article_ids: [...ids, 'a2']}}) as never);
    setup();
    await search('acme');
    const list = await screen.findByRole('list', {name: 'Matching reports'});
    expect(within(list).queryByText('ACME conference abstract')).toBeNull();
    expect(within(list).getByText('ACME removed copy')).toBeInTheDocument();
  });

  it('retries the duplicates read when that is the one that failed', async () => {
    const refetch = vi.fn();
    vi.mocked(useRemovedDuplicateIds).mockReturnValue(read({isError: true, refetch}) as never);
    setup();
    await userEvent.click(screen.getByRole('button', {name: 'Try again'}));
    expect(refetch).toHaveBeenCalled();
  });
});
