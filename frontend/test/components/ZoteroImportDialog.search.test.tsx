/** The options step of the Zotero dialog asks which search the collection came from. */
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn()}}));
vi.mock('@/contexts/ProjectContext', () => ({useProject: () => ({project: null})}));

import {ZoteroImportDialog} from '@/components/articles/ZoteroImportDialog';
import {localToday} from '@/lib/search/sources';
import {clickTwice} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';

const ok = (data: unknown) => HttpResponse.json({ok: true, data});
const noCounts = {
  totalReceived: 3, persisted: 0, updated: 0, skipped: 0, failed: 0, removedAtSource: 0, reactivated: 0,
};
/** The body of the sync without a search. */
const PLAIN_BODY = {
  projectId: 'p1', collectionKey: 'c1', maxItems: 1000, includeAttachments: true, updateExisting: true,
};

/** Serves one collection and a sync that ends with `counts`; returns the sync bodies. */
function serveZotero(counts: Partial<typeof noCounts> = {}, searchRunId?: string) {
  const sent: unknown[] = [];
  server.use(
    http.post('*/api/v1/zotero/list-collections', () =>
      ok({collections: [{key: 'c1', data: {name: 'Trials'}, meta: {numItems: 3}}]}),
    ),
    http.post('*/api/v1/zotero/sync-collection', async ({request}) => {
      sent.push(await request.json());
      return ok({syncRunId: 'run-1', searchRunId});
    }),
    http.post('*/api/v1/zotero/sync-status', () =>
      ok({syncRunId: 'run-1', status: 'completed', counts: {...noCounts, ...counts}}),
    ),
  );
  return sent;
}

function renderDialog(onImportComplete = vi.fn()) {
  const dialog = (open: boolean) => (
    <ZoteroImportDialog open={open} onOpenChange={vi.fn()} projectId="p1" onImportComplete={onImportComplete}/>
  );
  const view = render(dialog(true), {wrapper: MemoryRouter});
  return {setOpen: (open: boolean) => view.rerender(dialog(open)), onImportComplete};
}

type User = ReturnType<typeof userEvent.setup>;

async function toOptions(user: User) {
  await user.click(await screen.findByText('Trials'));
  await user.click(screen.getByRole('button', {name: /next/i}));
}

const sourceSelect = () => screen.getByRole('combobox', {name: 'Where the references came from'});

async function pickSource(user: User, name: string) {
  await user.click(sourceSelect());
  await user.click(await screen.findByRole('option', {name}));
}

const start = (user: User) => user.click(screen.getByRole('button', {name: /start import/i}));

describe('ZoteroImportDialog search', () => {
  it('the options step asks for the search and starts at not recorded', async () => {
    serveZotero();
    const user = userEvent.setup();
    renderDialog();
    await toOptions(user);
    expect(sourceSelect()).toHaveTextContent('Several databases / not recorded');
    expect(screen.queryByLabelText('Date of the search')).not.toBeInTheDocument();
  });

  it('a database is sent with the sync', async () => {
    const sent = serveZotero();
    const user = userEvent.setup();
    renderDialog();
    await toOptions(user);
    await pickSource(user, 'Embase');
    await start(user);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({...PLAIN_BODY, search: {source: 'embase', searched_on: localToday()}});
  });

  it("not recorded sends today's body", async () => {
    const sent = serveZotero();
    const user = userEvent.setup();
    renderDialog();
    await toOptions(user);
    await start(user);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual(PLAIN_BODY);
  });

  it('two clicks in one tick start one sync', async () => {
    const sent = serveZotero();
    const user = userEvent.setup();
    renderDialog();
    await toOptions(user);
    await clickTwice(screen.getByRole('button', {name: /start import/i}));
    expect(await screen.findByText('Import finished')).toBeInTheDocument();
    expect(sent).toHaveLength(1);
  });

  it('an incomplete draft disables Start import and says why', async () => {
    serveZotero();
    const user = userEvent.setup();
    renderDialog();
    await toOptions(user);
    await pickSource(user, 'Embase');
    await user.clear(screen.getByLabelText('Date of the search'));
    expect(screen.getByRole('button', {name: /start import/i})).toBeDisabled();
    expect(screen.getByRole('button', {name: /start import/i})).toHaveAccessibleDescription(
      'Pick the date of the search.',
    );
  });

  it('closing and opening the dialog resets the draft', async () => {
    serveZotero();
    const user = userEvent.setup();
    const {setOpen} = renderDialog();
    await toOptions(user);
    await pickSource(user, 'Embase');
    setOpen(false);
    setOpen(true);
    await toOptions(user);
    expect(sourceSelect()).toHaveTextContent('Several databases / not recorded');
  });

  it.each([
    ['names a search', 'Embase', 1],
    ['names none', null, 0],
  ] as const)('a sync that only skipped items refreshes the counts when it names a search: %s', async (_name, source, calls) => {
    serveZotero({skipped: 3});
    const user = userEvent.setup();
    const {onImportComplete} = renderDialog();
    await toOptions(user);
    if (source) await pickSource(user, source);
    await start(user);
    expect(await screen.findByText('Import finished')).toBeInTheDocument();
    await waitFor(() => expect(onImportComplete).toHaveBeenCalledTimes(calls));
  });

  it('a sync that names a search and ends minimised with only skipped items refreshes the counts', async () => {
    serveZotero();
    let end = () => {};
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    server.use(
      http.post('*/api/v1/zotero/sync-status', async () => {
        await ended;
        return ok({syncRunId: 'run-1', status: 'completed', counts: {...noCounts, skipped: 3}});
      }),
    );
    const user = userEvent.setup();
    const {setOpen, onImportComplete} = renderDialog();
    await toOptions(user);
    await pickSource(user, 'Embase');
    await start(user);
    await user.click(await screen.findByRole('button', {name: 'Minimize'}));
    await user.click(await screen.findByRole('button', {name: 'Continue in background'}));
    setOpen(false);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onImportComplete).not.toHaveBeenCalled();

    end();

    await waitFor(() => expect(onImportComplete).toHaveBeenCalledTimes(1));
  });

  it.each([
    ['an older API that drops the search is told, in place of success', undefined, true],
    ['a saved search ends in plain success', 'search-1', false],
  ] as const)('%s', async (_name, searchRunId, warned) => {
    serveZotero({persisted: 3}, searchRunId);
    const user = userEvent.setup();
    renderDialog();
    await toOptions(user);
    await pickSource(user, 'Embase');
    await start(user);
    expect(await screen.findByText('Import finished')).toBeInTheDocument();
    const warning = screen.queryByText(
      'The search was not saved with this import. When it ends, import the same collection again to add it.',
    );
    const success = screen.queryByText('Import completed successfully!');
    expect(warning !== null).toBe(warned);
    expect(success !== null).toBe(!warned);
  });
});
