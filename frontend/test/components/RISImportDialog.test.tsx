import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {RISImportDialog} from '@/components/articles/RISImportDialog';
import {articleKeys} from '@/lib/query-keys';
import {screeningKeys} from '@/lib/query-keys/screening';
import {server} from '@/test/mocks/server';

const URL = '*/api/v1/projects/:projectId/articles/import/ris';
const ok = (data: unknown) => HttpResponse.json({ok: true, data});
const RIS = (n: number) =>
  Array.from({length: n}, (_, i) => `TY  - JOUR\nTI  - Study ${i + 1}\nDO  - 10.1/${i}\nER  - \n`).join('\n');

function setup(onImportComplete = vi.fn()) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/projects/p1']}>
        <RISImportDialog open onOpenChange={vi.fn()} projectId="p1" onImportComplete={onImportComplete}/>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return {invalidate, onImportComplete, view};
}

async function pick(n: number) {
  const input = document.getElementById('ris-file-input') as HTMLInputElement;
  await userEvent.upload(input, new File([RIS(n)], 'refs.ris', {type: 'text/plain'}));
  await screen.findByText(/record\(s\) found/);
}

beforeEach(() => vi.clearAllMocks());

describe('RISImportDialog write path', () => {
  it('sends the parsed records, shows created/skipped, offers Go to Screening and invalidates', async () => {
    let body: {records: Array<{title: string}>} | null = null;
    server.use(
      http.post(URL, async ({request}) => {
        body = (await request.json()) as typeof body;
        return ok({created: 2, skipped: 1, failed: []});
      }),
    );
    const {invalidate, onImportComplete} = setup();
    await pick(3);

    await userEvent.click(screen.getByRole('button', {name: /^Import 3/}));

    expect(await screen.findByText('2 imported')).toBeInTheDocument();
    expect(screen.getByText('1 already in the project')).toBeInTheDocument();
    expect(body!.records.map((r) => r.title)).toEqual(['Study 1', 'Study 2', 'Study 3']);
    expect(screen.getByRole('link', {name: 'Go to Screening'})).toHaveAttribute('href', expect.stringContaining('tab=screening'));
    expect(onImportComplete).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({queryKey: articleKeys.byProject('p1')});
    expect(invalidate).toHaveBeenCalledWith({queryKey: screeningKeys.project('p1')});
  });

  it('a partial failure lists the failed rows and keeps the created ones', async () => {
    server.use(http.post(URL, () => ok({created: 2, skipped: 0, failed: [{index: 1, title: 'Study 2', reason: 'MISSING_TITLE', fields: []}]})));
    setup();
    await pick(3);

    await userEvent.click(screen.getByRole('button', {name: /^Import 3/}));

    expect(await screen.findByText('2 imported')).toBeInTheDocument();
    expect(screen.getByText('1 could not be imported')).toBeInTheDocument();
    expect(screen.getByText(/Record 2: Study 2/)).toBeInTheDocument();
    expect(screen.getByRole('link', {name: 'Go to Screening'})).toBeInTheDocument();
  });

  it('names the rows skipped for a field over its cap and the field, and keeps the created ones', async () => {
    server.use(
      http.post(URL, () =>
        ok({
          created: 2,
          skipped: 0,
          failed: [{index: 2, title: 'Study 3', reason: 'FIELD_TOO_LONG', fields: ['abstract', 'journal_title']}],
        }),
      ),
    );
    setup();
    await pick(3);

    await userEvent.click(screen.getByRole('button', {name: /^Import 3/}));

    expect(await screen.findByText('2 imported')).toBeInTheDocument();
    expect(screen.getByText('1 could not be imported')).toBeInTheDocument();
    expect(screen.getByText('Record 3: Study 3 (too long, not imported: abstract, journal_title)')).toBeInTheDocument();
  });

  it('a file with nothing importable shows the error and every row with its reason', async () => {
    server.use(
      http.post(URL, () =>
        HttpResponse.json(
          {
            ok: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'No record in the file could be imported',
              details: {
                failed: [
                  {index: 0, title: 'Study 1', reason: 'FIELD_TOO_LONG', fields: ['abstract']},
                  {index: 1, title: '', reason: 'MISSING_TITLE', fields: []},
                ],
              },
            },
          },
          {status: 422},
        ),
      ),
    );
    setup();
    await pick(2);

    await userEvent.click(screen.getByRole('button', {name: /^Import 2/}));

    expect(await screen.findByRole('alert')).toHaveTextContent('No record in the file could be imported');
    expect(screen.getByText('2 could not be imported')).toBeInTheDocument();
    expect(screen.getByText('Record 1: Study 1 (too long, not imported: abstract)')).toBeInTheDocument();
    expect(screen.getByText('Record 2: No title (no title)')).toBeInTheDocument();
    expect(screen.queryByRole('link', {name: 'Go to Screening'})).toBeNull();
  });

  it('offers no Go to Screening when nothing was created', async () => {
    server.use(http.post(URL, () => ok({created: 0, skipped: 3, failed: []})));
    const {onImportComplete} = setup();
    await pick(3);
    await userEvent.click(screen.getByRole('button', {name: /^Import 3/}));

    expect(await screen.findByText('3 already in the project')).toBeInTheDocument();
    expect(screen.queryByRole('link', {name: 'Go to Screening'})).toBeNull();
    expect(onImportComplete).not.toHaveBeenCalled();
  });

  it('disables the trigger and Cancel while the request is in flight', async () => {
    server.use(http.post(URL, () => new Promise<never>(() => {})));
    setup();
    await pick(2);

    await userEvent.click(screen.getByRole('button', {name: /^Import 2/}));

    await waitFor(() => expect(screen.getByRole('button', {name: /Importing/})).toBeDisabled());
    expect(screen.getByRole('button', {name: 'Cancel'})).toBeDisabled();
  });

  it('shows the server error and keeps the file so the user can retry', async () => {
    server.use(http.post(URL, () => HttpResponse.json({ok: false, error: {code: 'FORBIDDEN', message: 'Reviewer role required'}}, {status: 403})));
    setup();
    await pick(2);

    await userEvent.click(screen.getByRole('button', {name: /^Import 2/}));

    expect(await screen.findByRole('alert')).toHaveTextContent('Reviewer role required');
    expect(screen.getByRole('button', {name: /^Import 2/})).toBeEnabled();
  });
});
