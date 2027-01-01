import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {ProjectContext} from '@/contexts/ProjectContext';
import {server} from '@/test/mocks/server';
import type {ProjectSummary} from '@/types/project';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn().mockResolvedValue({data: {session: {access_token: 't'}}})}},
}));
const triggerDownload = vi.fn();
vi.mock('@/lib/download', () => ({triggerDownload: (...a: unknown[]) => triggerDownload(...a)}));
const toastError = vi.fn();
vi.mock('sonner', () => ({toast: {error: (...a: unknown[]) => toastError(...a)}}));

import {AuditLogView} from '@/components/reporting/AuditLogView';

const AUDIT_URL = '*/api/v1/projects/:projectId/audit';
const ENTRY = {
  id: 'e1', occurred_at: '2026-12-01T10:00:00Z', source: 'agent', actor_name: 'Ana Silva',
  via: 'Claude', action: 'propose_extraction', outcome: 'applied', error_code: 'SECRET_CODE',
  target_label: 'PROBAST', provider: null, model: null, prompt_tokens: null, completion_tokens: null,
};
const AI_ENTRY = {
  ...ENTRY, id: 'e2', source: 'ai', actor_name: null, via: null, action: 'title_abstract_prescreen',
  error_code: null, target_label: null, provider: 'openai', model: 'gpt-x', prompt_tokens: 1200, completion_tokens: 80,
};
const page = (items: object[], total: number, offset = 0) => ({items, total, limit: 50, offset});

function view() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  return render(
    <QueryClientProvider client={client}>
      <ProjectContext.Provider value={{project: {id: 'p1', name: 'Sepsis'} as ProjectSummary, setProject: vi.fn(), activeTab: 'prisma'}}>
        <AuditLogView projectId="p1" />
      </ProjectContext.Provider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  triggerDownload.mockReset();
  toastError.mockReset();
});

describe('AuditLogView', () => {
  it('lists attributed rows with tool, outcome and target', async () => {
    server.use(http.get(AUDIT_URL, () => HttpResponse.json({ok: true, data: page([ENTRY, AI_ENTRY], 2)})));
    view();
    expect(await screen.findByText('Ana Silva via Claude')).toBeInTheDocument();
    expect(screen.getByText('propose_extraction')).toBeInTheDocument();
    expect(screen.getByText('PROBAST')).toBeInTheDocument();
    expect(screen.getByText('Unknown member')).toBeInTheDocument();
    expect(screen.getByText('1,200 in, 80 out')).toBeInTheDocument();
    // The code is reachable to assistive tech, visually hidden, never a visible column.
    expect(screen.getByText('SECRET_CODE')).toHaveClass('sr-only');
  });

  it('names a call for suggested terms, and leaves the other kinds as they are', async () => {
    const rows = [
      {...AI_ENTRY, id: 'e3', action: 'suggest'},
      {...AI_ENTRY, id: 'e4', action: 'screen'},
      {...ENTRY, id: 'e5', action: 'suggest'},
    ];
    server.use(http.get(AUDIT_URL, () => HttpResponse.json({ok: true, data: page(rows, 3)})));
    view();
    expect(await screen.findByRole('cell', {name: 'Suggested search terms'})).toBeInTheDocument();
    expect(screen.getByRole('cell', {name: 'screen'})).toBeInTheDocument();
    // The agent's tool of the same name keeps its own.
    expect(screen.getAllByRole('cell', {name: 'suggest'})).toHaveLength(1);
  });

  it('names the model of an AI call, also when its tokens are not known, and none for an agent', async () => {
    const rows = [
      AI_ENTRY,
      {...AI_ENTRY, id: 'e6', model: 'gpt-y', prompt_tokens: null, completion_tokens: null},
      ENTRY,
    ];
    server.use(http.get(AUDIT_URL, () => HttpResponse.json({ok: true, data: page(rows, 3)})));
    view();
    const headers = (await screen.findAllByRole('columnheader')).map((header) => header.textContent);
    const at = headers.indexOf('Model');
    expect(at).toBeGreaterThan(-1);
    const models = screen.getAllByRole('row').slice(1).map((row) => row.children[at].textContent);
    expect(models).toEqual(['gpt-x', 'gpt-y', '']);
    expect(screen.getAllByRole('row').map((row) => row.children.length)).toEqual(Array(4).fill(headers.length));
  });

  it('keeps the pager when a later page comes back empty', async () => {
    server.use(http.get(AUDIT_URL, ({request}) => {
      const offset = Number(new URL(request.url).searchParams.get('offset') ?? '0');
      return HttpResponse.json({ok: true, data: offset === 0 ? page([ENTRY], 60) : page([], 10, offset)});
    }));
    const user = userEvent.setup();
    view();
    await screen.findByText('Ana Silva via Claude');
    await user.click(screen.getByRole('button', {name: 'Next page'}));
    const previous = await screen.findByRole('button', {name: 'Previous page'});
    await waitFor(() => expect(screen.queryByText('Ana Silva via Claude')).toBeNull());
    expect(previous).toBeEnabled();
    await user.click(previous);
    expect(await screen.findByText('Ana Silva via Claude')).toBeInTheDocument();
  });

  it('shows an empty state with no rows', async () => {
    server.use(http.get(AUDIT_URL, () => HttpResponse.json({ok: true, data: page([], 0)})));
    view();
    expect(await screen.findByText('No AI or connected app has worked in this project yet.')).toBeInTheDocument();
    expect(screen.getByText(/What people do in prumo themselves.* is not listed here/)).toBeInTheDocument();
  });

  it('pages forward and back', async () => {
    const seen: string[] = [];
    server.use(http.get(AUDIT_URL, ({request}) => {
      const offset = new URL(request.url).searchParams.get('offset') ?? '0';
      seen.push(offset);
      return HttpResponse.json({ok: true, data: page([{...ENTRY, id: `e${offset}`}], 120, Number(offset))});
    }));
    const user = userEvent.setup();
    view();
    await screen.findByText('Ana Silva via Claude');
    expect(screen.getByRole('button', {name: 'Previous page'})).toBeDisabled();
    await user.click(screen.getByRole('button', {name: 'Next page'}));
    await waitFor(() => expect(seen).toContain('50'));
    await waitFor(() => expect(screen.getByRole('button', {name: 'Previous page'})).toBeEnabled());
    await user.click(screen.getByRole('button', {name: 'Previous page'}));
    await waitFor(() => expect(seen.filter((o) => o === '0').length).toBeGreaterThan(1));
  });

  it('downloads the CSV through the export endpoint', async () => {
    let format: string | null = null;
    server.use(
      http.get(AUDIT_URL, () => HttpResponse.json({ok: true, data: page([ENTRY], 1)})),
      http.get(`${AUDIT_URL}/export`, ({request}) => {
        format = new URL(request.url).searchParams.get('format');
        return new HttpResponse('id,action\ne1,propose_extraction\n', {
          headers: {'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="audit-log.csv"'},
        });
      }),
    );
    const user = userEvent.setup();
    view();
    await screen.findByText('Ana Silva via Claude');
    await user.click(screen.getByRole('button', {name: 'Export CSV'}));
    await waitFor(() => expect(triggerDownload).toHaveBeenCalledTimes(1));
    expect(format).toBe('csv');
    expect(triggerDownload.mock.calls[0][1]).toBe('sepsis-audit-log.csv');
  });

  it('downloads the JSON export, served as octet-stream', async () => {
    server.use(
      http.get(AUDIT_URL, () => HttpResponse.json({ok: true, data: page([ENTRY], 1)})),
      http.get(`${AUDIT_URL}/export`, () =>
        new HttpResponse('[]', {
          headers: {'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="audit-log.json"'},
        })),
    );
    const user = userEvent.setup();
    view();
    await screen.findByText('Ana Silva via Claude');
    await user.click(screen.getByRole('button', {name: 'Export JSON'}));
    await waitFor(() => expect(triggerDownload).toHaveBeenCalledTimes(1));
    expect(triggerDownload.mock.calls[0][1]).toBe('sepsis-audit-log.json');
  });

  it('says so when the log is over the export limit', async () => {
    server.use(
      http.get(AUDIT_URL, () => HttpResponse.json({ok: true, data: page([ENTRY], 1)})),
      http.get(`${AUDIT_URL}/export`, () =>
        HttpResponse.json({ok: false, error: {code: 'AUDIT_EXPORT_TOO_LARGE', message: 'too many'}}, {status: 422})),
    );
    const user = userEvent.setup();
    view();
    await screen.findByText('Ana Silva via Claude');
    await user.click(screen.getByRole('button', {name: 'Export CSV'}));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(expect.stringMatching(/too large to export/i)));
    expect(triggerDownload).not.toHaveBeenCalled();
  });

  it('toasts a generic failure for any other export error', async () => {
    server.use(
      http.get(AUDIT_URL, () => HttpResponse.json({ok: true, data: page([ENTRY], 1)})),
      http.get(`${AUDIT_URL}/export`, () =>
        HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'x'}}, {status: 500})),
    );
    const user = userEvent.setup();
    view();
    await screen.findByText('Ana Silva via Claude');
    await user.click(screen.getByRole('button', {name: 'Export JSON'}));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Could not export the audit log'));
  });

  it('shows an error state with retry', async () => {
    server.use(http.get(AUDIT_URL, () => HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'x'}}, {status: 500})));
    view();
    expect(await screen.findByRole('button', {name: /try again/i})).toBeInTheDocument();
  });
});
