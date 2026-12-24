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
const ok = (data: object) => HttpResponse.json({ok: true, data: {sync_run_id: 'r1', ...data}});
const forbidden = () =>
  HttpResponse.json({ok: false, error: {code: 'FORBIDDEN', message: 'Reviewer role required'}}, {status: 403});
type Body = {first_index: number; sync_run_id?: string; file?: {import_id: string}; records: unknown[]};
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
    expect(screen.getByText(/Line 6: Study 2/)).toBeInTheDocument();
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
    expect(screen.getByText('Line 11: Study 3 (too long, not imported: abstract, journal_title)')).toBeInTheDocument();
  });

  it('shows every row when nothing could be imported', async () => {
    server.use(
      http.post(URL, () =>
        ok({
          created: 0,
          skipped: 0,
          failed: [
            {index: 0, title: 'Study 1', reason: 'FIELD_TOO_LONG', fields: ['abstract']},
            {index: 1, title: '', reason: 'MISSING_TITLE', fields: []},
          ],
        }),
      ),
    );
    setup();
    await pick(2);

    await userEvent.click(screen.getByRole('button', {name: /^Import 2/}));

    expect(await screen.findByText('2 could not be imported')).toBeInTheDocument();
    expect(screen.getByText('Line 1: Study 1 (too long, not imported: abstract)')).toBeInTheDocument();
    expect(screen.getByText('Line 6: No title (no title)')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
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

  it('shows the server error, keeps the file and invalidates: a lost answer may hide a write', async () => {
    server.use(http.post(URL, forbidden));
    const {invalidate, onImportComplete} = setup();
    await pick(2);

    await userEvent.click(screen.getByRole('button', {name: /^Import 2/}));

    expect(await screen.findByRole('alert')).toHaveTextContent('Reviewer role required');
    expect(screen.getByRole('button', {name: /^Import 2/})).toBeEnabled();
    expect(invalidate).toHaveBeenCalledWith({queryKey: articleKeys.byProject('p1')});
    expect(invalidate).toHaveBeenCalledWith({queryKey: screeningKeys.project('p1')});
    expect(onImportComplete).not.toHaveBeenCalled();
  });

  it('keeps what a failed run created, invalidates, and goes on from the failed batch', async () => {
    const bodies: Body[] = [];
    server.use(
      http.post(URL, async ({request}) => {
        bodies.push((await request.json()) as Body);
        if (bodies.length === 2) return forbidden();
        return ok({created: bodies.length === 1 ? 500 : 1, skipped: 0, failed: []});
      }),
    );
    const {invalidate, onImportComplete} = setup();
    await pick(501);

    await userEvent.click(screen.getByRole('button', {name: /^Import 501/}));

    expect(await screen.findByRole('alert')).toHaveTextContent('Reviewer role required');
    expect(screen.getByText('500 imported')).toBeInTheDocument();
    expect(invalidate).toHaveBeenCalledWith({queryKey: articleKeys.byProject('p1')});
    expect(invalidate).toHaveBeenCalledWith({queryKey: screeningKeys.project('p1')});
    expect(onImportComplete).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole('button', {name: /^Import 501/}));

    expect(await screen.findByText('501 imported')).toBeInTheDocument();
    expect(bodies[2]).toMatchObject({first_index: 500, sync_run_id: 'r1'});
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a file imported to the end is sent from the start when picked again', async () => {
    const bodies: Body[] = [];
    server.use(
      http.post(URL, async ({request}) => {
        bodies.push((await request.json()) as Body);
        return ok({created: 0, skipped: 2, failed: []});
      }),
    );
    setup();

    for (const calls of [1, 2]) {
      await pick(2);
      await userEvent.click(screen.getByRole('button', {name: /^Import 2/}));
      await screen.findByText('2 already in the project');
      expect(bodies).toHaveLength(calls);
    }
    expect(bodies[1].first_index).toBe(0);
    expect(bodies[1].file!.import_id).not.toBe(bodies[0].file!.import_id);
  });
});
