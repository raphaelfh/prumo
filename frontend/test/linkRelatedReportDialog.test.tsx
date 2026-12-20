/**
 * The link dialog, search and compare stage: pick another report of the project and read
 * both side by side. A manager-only flow (the panel mounts it for managers only).
 */
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/hooks/shared/useLibraryArticlesQuery', () => ({useLibraryArticlesQuery: vi.fn()}));
vi.mock('@/hooks/screening/useDuplicates', () => ({
  useDuplicates: () => ({data: {open: [], resolved: []}, isPending: false, isError: false, refetch: vi.fn()}),
}));

import {LinkRelatedReportDialog} from '@/components/articles/LinkRelatedReportDialog';
import {useLibraryArticlesQuery} from '@/hooks/shared/useLibraryArticlesQuery';

const ARTICLES = [
  {id: 'a1', title: 'ACME full paper', doi: '10.1/acme', pmid: '111', authors: ['Smith J'], publication_year: 2024},
  {id: 'a2', title: 'ACME conference abstract', doi: null, pmid: '222', authors: ['Smith J'], publication_year: 2023},
];
const CURRENT = {id: 'a1', title: 'ACME full paper', authors: ['Smith J'], year: 2024, doi: '10.1/acme', pmid: '111'};

function setup() {
  const onOpenChange = vi.fn();
  render(
    <LinkRelatedReportDialog
      projectId="p1"
      current={CURRENT}
      linkedLabels={new Map()}
      open
      onOpenChange={onOpenChange}
    />,
  );
  return {onOpenChange};
}

describe('LinkRelatedReportDialog (search and compare)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useLibraryArticlesQuery).mockReturnValue({
      data: ARTICLES,
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    } as never);
  });

  it('opens on the search with no comparison yet', () => {
    setup();
    expect(screen.getByRole('dialog', {name: 'Link a related report'})).toBeInTheDocument();
    expect(screen.getByText(/Both stay in screening and extraction/)).toBeInTheDocument();
    expect(screen.queryByRole('table', {name: 'Compare the two reports'})).toBeNull();
  });

  it('compares the two reports once one is chosen', async () => {
    setup();
    await userEvent.type(screen.getByRole('searchbox', {name: 'Search the project reports'}), 'conference');
    await userEvent.click(await screen.findByRole('button', {name: /ACME conference abstract/}));
    expect(screen.getByRole('table', {name: 'Compare the two reports'})).toBeInTheDocument();
    expect(screen.getByRole('row', {name: 'PMID 111 222'})).toBeInTheDocument();
  });

  it('closes on cancel', async () => {
    const {onOpenChange} = setup();
    await userEvent.click(screen.getByRole('button', {name: 'Cancel'}));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
