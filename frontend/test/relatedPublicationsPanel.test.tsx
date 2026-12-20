/**
 * The Related view of the article panel: what every member reads about the study an
 * article belongs to, with the history of reversed links.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/services/studiesService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/studiesService')>()),
  fetchStudies: vi.fn(),
}));

import {RelatedPublicationsPanel} from '@/components/articles/RelatedPublicationsPanel';
import {fetchStudies, type StudiesRead} from '@/services/studiesService';

const ok = <T,>(data: T) => ({ok: true as const, data});
const fail = (error: Error) => ({ok: false as const, error});

const LINK = {
  doi: null,
  pmid: null,
  publication_year: 2024,
  journal_title: 'Lancet',
  created_by: 'u1',
  created_by_name: 'Ada Manager',
  created_at: '2026-03-12T10:00:00Z',
  removed_at: null,
  removed_by: null,
  removed_by_name: null,
};

const STUDIES: StudiesRead = {
  overlap_flags: [],
  studies: [
    {
      id: 's1',
      label: 'ACME trial',
      created_by: 'u1',
      created_by_name: 'Ada Manager',
      created_at: '2026-03-12T10:00:00Z',
      reports: [
        {...LINK, article_id: 'a1', title: 'ACME full paper', role: 'primary', justification: 'The full results'},
        {...LINK, article_id: 'a2', title: 'ACME conference abstract', role: 'secondary', justification: 'Same cohort and arms'},
        {
          ...LINK,
          article_id: 'a3',
          title: 'ACME protocol',
          role: 'secondary',
          justification: 'Protocol of the same trial',
          removed_at: '2026-03-14T09:00:00Z',
          removed_by: 'u1',
          removed_by_name: 'Ada Manager',
        },
      ],
    },
  ],
};

function renderPanel(articleId: string) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  return render(
    <QueryClientProvider client={client}>
      <RelatedPublicationsPanel projectId="p1" articleId={articleId} />
    </QueryClientProvider>,
  );
}

describe('RelatedPublicationsPanel', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows a busy region while the studies load', () => {
    vi.mocked(fetchStudies).mockReturnValue(new Promise(() => {}));
    renderPanel('a1');
    expect(screen.getByRole('status', {name: 'Loading related publications'})).toHaveAttribute('aria-busy', 'true');
  });

  it('shows the error and retries', async () => {
    vi.mocked(fetchStudies).mockResolvedValueOnce(fail(new Error('boom'))).mockResolvedValueOnce(ok(STUDIES));
    renderPanel('a1');
    expect(await screen.findByText('Could not load related publications')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: 'Try again'}));
    expect(await screen.findByRole('heading', {name: 'ACME trial'})).toBeInTheDocument();
  });

  it('explains the empty state for a report no study holds', async () => {
    vi.mocked(fetchStudies).mockResolvedValue(ok(STUDIES));
    renderPanel('zzz');
    expect(await screen.findByText('Not linked to a study')).toBeInTheDocument();
    expect(screen.getByText(/each keeps its own screening and extraction/)).toBeInTheDocument();
  });

  it('lists the live reports of the study with role, justification and who linked them', async () => {
    vi.mocked(fetchStudies).mockResolvedValue(ok(STUDIES));
    renderPanel('a2');
    const list = await screen.findByRole('list', {name: 'Reports of this study'});
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByText('ACME full paper')).toBeInTheDocument();
    expect(within(items[0]).getByText('Primary')).toBeInTheDocument();
    expect(within(items[0]).getByText('The full results')).toBeInTheDocument();
    expect(within(items[1]).getByText('Secondary')).toBeInTheDocument();
    expect(within(items[1]).getByText('This report')).toBeInTheDocument();
    expect(within(items[1]).getByText('Linked by Ada Manager on Mar 12, 2026')).toBeInTheDocument();
  });

  it('keeps reversed links in a history that names who reversed them', async () => {
    vi.mocked(fetchStudies).mockResolvedValue(ok(STUDIES));
    renderPanel('a1');
    const history = await screen.findByRole('list', {name: 'History'});
    const [entry] = within(history).getAllByRole('listitem');
    expect(within(entry).getByText('ACME protocol')).toBeInTheDocument();
    expect(within(entry).getByText('Reversed by Ada Manager on Mar 14, 2026')).toBeInTheDocument();
    expect(within(screen.getByRole('list', {name: 'Reports of this study'})).queryByText('ACME protocol')).toBeNull();
  });

  it('says so when no link was ever reversed', async () => {
    const clean: StudiesRead = {
      overlap_flags: [],
      studies: [{...STUDIES.studies[0], reports: STUDIES.studies[0].reports.slice(0, 2)}],
    };
    vi.mocked(fetchStudies).mockResolvedValue(ok(clean));
    renderPanel('a1');
    expect(await screen.findByText('No links were reversed.')).toBeInTheDocument();
  });

  it('shows the history of a study the report was reversed from, under the empty state', async () => {
    vi.mocked(fetchStudies).mockResolvedValue(ok(STUDIES));
    renderPanel('a3');
    expect(await screen.findByText('Not linked to a study')).toBeInTheDocument();
    expect(within(screen.getByRole('list', {name: 'History'})).getByText('ACME protocol')).toBeInTheDocument();
  });

  it('reads the studies of the project it is mounted on', async () => {
    vi.mocked(fetchStudies).mockResolvedValue(ok(STUDIES));
    renderPanel('a1');
    await screen.findByRole('heading', {name: 'ACME trial'});
    expect(fetchStudies).toHaveBeenCalledWith('p1');
  });
});
