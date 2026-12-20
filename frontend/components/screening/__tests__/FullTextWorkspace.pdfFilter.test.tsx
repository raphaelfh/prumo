/**
 * `?pdf=` at full text: a deep link filters the list, the "Missing PDFs (n)"
 * shortcut and the filter panel write the same param, the zero state offers
 * every report back, and `?pdf=missing` without `?status=` lists every row.
 */
import {screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('sonner', () => ({toast: Object.assign(vi.fn(), {success: vi.fn(), error: vi.fn(), warning: vi.fn()})}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({user: {id: 'u1'}, session: null, loading: false, signOut: vi.fn()}),
}));
vi.mock('@/services/articlesService', () => ({uploadArticleFile: vi.fn(), fetchMainFileInfo: vi.fn()}));
vi.mock('@/components/runs/RunPdfContent', () => ({RunPdfContent: () => <div data-testid="pdf" />}));
vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock(['art1', 'art2', 'art3']),
);

import {config, renderWorkspace, row, search, serveAssignments, serveRecords} from './screeningWorkspace.fixtures';

const FT = {phase: 'full_text', ta_outcome: 'include', ta_outcome_kind: 'consensus', ta_reviewer_count: 2} as const;
const WITH_PDF = row({...FT, title: 'Sepsis bundles', has_pdf: true});
const NO_PDF_A = row({...FT, article_id: 'art2', assignment_id: 'a2', queue_rank: 2, title: 'Asthma cohort'});
const NO_PDF_B = row({...FT, article_id: 'art3', assignment_id: 'a3', queue_rank: 3, title: 'Gout registry'});
const FT_CONFIG = config({full_text_reviewer_count: 1, full_text_enrolled: 3});
const FT_PATH = '/projects/p1?tab=screening&screeningTab=full_text';

function open(rows = [WITH_PDF, NO_PDF_A, NO_PDF_B], query = '') {
  serveRecords(rows, 'full_text');
  serveAssignments(rows);
  return renderWorkspace({cfg: FT_CONFIG, path: `${FT_PATH}${query}`, phase: 'full_text'});
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

describe('?pdf= at full text', () => {
  it('filters to the reports without a PDF on a deep link and counts them', async () => {
    open(undefined, '&pdf=missing');

    expect(await screen.findByText('Asthma cohort')).toBeInTheDocument();
    expect(screen.getByText('Gout registry')).toBeInTheDocument();
    expect(screen.queryByText('Sepsis bundles')).toBeNull();
    expect(screen.getByRole('button', {name: 'Missing PDFs (2)'})).toHaveAttribute('aria-pressed', 'true');
  });

  it('the shortcut toggles the param and keeps the other params', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', {name: 'Missing PDFs (2)'}));

    await waitFor(() => expect(search().get('pdf')).toBe('missing'));
    expect(search().get('screeningTab')).toBe('full_text');
    expect(screen.queryByText('Sepsis bundles')).toBeNull();

    await user.click(screen.getByRole('button', {name: 'Missing PDFs (2)'}));
    await waitFor(() => expect(search().has('pdf')).toBe(false));
    expect(await screen.findByText('Sepsis bundles')).toBeInTheDocument();
  });

  it('ignores an unknown value', async () => {
    open(undefined, '&pdf=foo');
    expect(await screen.findByText('Sepsis bundles')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Missing PDFs (2)'})).toHaveAttribute('aria-pressed', 'false');
  });

  it('Missing PDFs (0) explains itself and offers every report back', async () => {
    const user = userEvent.setup();
    open([WITH_PDF], '&pdf=missing');

    expect(await screen.findByText('Every full-text report has a PDF attached.')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Missing PDFs (0)'})).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: 'Show all reports'}));
    expect(await screen.findByText('Sepsis bundles')).toBeInTheDocument();
    expect(search().has('pdf')).toBe(false);
  });

  it('the filter panel writes the same param', async () => {
    const user = userEvent.setup();
    open();
    await screen.findByText('Sepsis bundles');

    await user.click(screen.getByRole('button', {name: 'Filter'}));
    await user.click(screen.getByLabelText('PDF'));
    await user.click(screen.getByRole('checkbox', {name: 'Missing'}));

    await waitFor(() => expect(search().get('pdf')).toBe('missing'));
    await waitFor(() => expect(screen.queryByText('Sepsis bundles')).toBeNull());
    expect(screen.getByText('Asthma cohort')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Missing PDFs (2)'})).toHaveAttribute('aria-pressed', 'true');
  });

  it('lists a Not retrieved report without a PDF under ?pdf=missing when no ?status= is given', async () => {
    const notRetrieved = row({
      ...FT,
      article_id: 'art4',
      assignment_id: 'a4',
      queue_rank: 4,
      title: 'Lost report',
      status: 'not_retrieved',
      outcome: 'not_retrieved',
    });
    open([WITH_PDF, NO_PDF_A, notRetrieved], '&pdf=missing');

    expect(await screen.findByText('Lost report')).toBeInTheDocument();
    expect(screen.getByText('Asthma cohort')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Missing PDFs (2)'})).toHaveAttribute('aria-pressed', 'true');
  });

  it('title/abstract ignores ?pdf=missing and has no shortcut', async () => {
    serveRecords([row({title: 'Alpha trial', has_pdf: true})]);
    serveAssignments([row()]);
    renderWorkspace({path: '/projects/p1?tab=screening&pdf=missing'});
    expect(await screen.findByText('Alpha trial')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: /Missing PDFs/})).toBeNull();
  });
});
