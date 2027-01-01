/**
 * RunAIBatchDialog — confirm payload and the F1/F3/F4 error branches
 * (spec 2026-09-15 §10, §11.3).
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render as rtlRender, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {ReactElement} from 'react';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: null}})}},
}));

const mutate = vi.fn();
const start = vi.hoisted(() => ({error: null as Error | null, reset: vi.fn()}));
const engine = vi.hoisted(() => ({data: undefined as unknown}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({role: 'reviewer', isManager: false, loading: false, reload: vi.fn()}),
}));
vi.mock('@/hooks/extraction/useExtractionBatches', () => ({
  useStartBatch: () => ({mutate, isPending: false, isError: start.error !== null, error: start.error, reset: start.reset}),
}));

vi.mock('@/hooks/extraction/useLlmEngine', () => ({
  useLlmEngine: () => ({data: engine.data, isPending: false, isError: false}),
  useClearMyEngine: () => ({mutate: vi.fn(), isPending: false, isError: false}),
}));

vi.mock('sonner', () => ({
  toast: {success: vi.fn(), error: vi.fn()},
}));

import {toast} from 'sonner';

import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {projectKeys} from '@/lib/query-keys';
import {screeningKeys} from '@/lib/query-keys/screening';
import {RunAIBatchDialog} from '@/components/extraction/batch/RunAIBatchDialog';

const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
const render = (node: ReactElement) =>
  rtlRender(
    <MemoryRouter initialEntries={['/projects/p1?tab=extraction']}>
      <QueryClientProvider client={client}>{node}</QueryClientProvider>
    </MemoryRouter>,
  );

const base = {
  open: true,
  onOpenChange: vi.fn(),
  projectId: 'p1',
  templateId: 't1',
  articleIds: ['a1', 'a2'],
  onStarted: vi.fn(),
};

describe('RunAIBatchDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    start.error = null;
    engine.data = undefined;
    base.onOpenChange = vi.fn();
    base.onStarted = vi.fn();
  });

  it('sends the exact start payload with skip=true by default', async () => {
    const user = userEvent.setup();
    render(<RunAIBatchDialog {...base} />);
    await user.click(screen.getByRole('button', {name: 'Run AI'}));
    expect(mutate).toHaveBeenCalledWith(
      {
        project_id: 'p1',
        template_id: 't1',
        article_ids: ['a1', 'a2'],
        skip_articles_with_ai_suggestions: true,
      },
      expect.any(Object),
    );
  });

  it('sends skip=false when defaultSkipExisting is false', async () => {
    const user = userEvent.setup();
    render(<RunAIBatchDialog {...base} defaultSkipExisting={false} />);
    await user.click(screen.getByRole('button', {name: 'Run AI'}));
    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({skip_articles_with_ai_suggestions: false}),
      expect.any(Object),
    );
  });

  it('sends the scope with the selection', async () => {
    const user = userEvent.setup();
    render(<RunAIBatchDialog {...base} scope="included" />);
    await user.click(screen.getByRole('button', {name: 'Run AI'}));
    expect(mutate.mock.calls[0][0]).toEqual({
      project_id: 'p1',
      template_id: 't1',
      article_ids: ['a1', 'a2'],
      scope: 'included',
      skip_articles_with_ai_suggestions: true,
    });
  });

  it('sends the external scope as it is: the server resolves it and refuses reports outside it', async () => {
    const user = userEvent.setup();
    render(<RunAIBatchDialog {...base} scope="external" />);
    await user.click(screen.getByRole('button', {name: 'Run AI'}));
    expect(mutate.mock.calls[0][0]).toMatchObject({scope: 'external', article_ids: ['a1', 'a2']});
  });

  it('omits scope when none is given (retry and run-remaining start from an earlier batch)', async () => {
    const user = userEvent.setup();
    render(<RunAIBatchDialog {...base} />);
    await user.click(screen.getByRole('button', {name: 'Run AI'}));
    expect(mutate.mock.calls[0][0]).not.toHaveProperty('scope');
  });

  describe('BATCH_SCOPE_CHANGED', () => {
    const refuse = (ids: string[]) =>
      mutate.mockImplementation((_vars, opts) => {
        opts.onError(new ApiError('BATCH_SCOPE_CHANGED', 'left', 409, undefined, {article_ids: ids}));
      });

    it('names the reports that left the scope, starts nothing and clears the selection', async () => {
      const user = userEvent.setup();
      const onRefused = vi.fn();
      refuse(['a2']);
      render(
        <RunAIBatchDialog {...base} scope="included" titleById={new Map([['a2', 'Second trial']])} onRefused={onRefused} />,
      );
      await user.click(screen.getByRole('button', {name: 'Run AI'}));
      expect(toast.error).toHaveBeenCalledWith(
        t('scope', 'batchRefusedTitle'),
        expect.objectContaining({description: t('scope', 'batchRefusedBody').replace('{{titles}}', 'Second trial')}),
      );
      expect(onRefused).toHaveBeenCalledTimes(1);
      expect(base.onStarted).not.toHaveBeenCalled();
    });

    it('shortens a long list and falls back to the id for an unknown title', async () => {
      const user = userEvent.setup();
      refuse(['a1', 'a2', 'a3', 'a4', 'a5']);
      render(<RunAIBatchDialog {...base} scope="included" titleById={new Map([['a1', 'First']])} />);
      await user.click(screen.getByRole('button', {name: 'Run AI'}));
      const shown = 'First, a2, a3';
      expect(toast.error).toHaveBeenCalledWith(
        t('scope', 'batchRefusedTitle'),
        expect.objectContaining({
          description: t('scope', 'batchRefusedBody').replace(
            '{{titles}}',
            t('scope', 'batchRefusedMore').replace('{{titles}}', shown).replace('{{n}}', '2'),
          ),
        }),
      );
    });

    it('refreshes the scope after a refusal', async () => {
      const user = userEvent.setup();
      refuse(['a2']);
      render(<RunAIBatchDialog {...base} scope="included" />);
      await user.click(screen.getByRole('button', {name: 'Run AI'}));
      expect(invalidateSpy).toHaveBeenCalledWith({queryKey: screeningKeys.project('p1')});
    });
  });

  it('without a key it says so before anybody presses Run, and Run is off', () => {
    const pair = {provider: 'openai', model: 'm', mode: 'fast', retired: false};
    engine.data = {default: pair, effective: {...pair, connection_id: null}, catalog: [], availability: {openai: null}};
    render(<RunAIBatchDialog {...base} />);
    expect(screen.getByText(t('aiKey', 'missing'))).toBeVisible();
    expect(screen.getByRole('link', {name: 'Add an AI key'})).toHaveAttribute('href', '/settings?tab=integrations');
    expect(screen.getByRole('button', {name: 'Run AI'})).toBeDisabled();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByRole('button', {name: 'Go on without AI'})).toBeEnabled();
  });

  it('a start refused for its engine is explained in the dialog, which reads the engine again', async () => {
    const user = userEvent.setup();
    mutate.mockImplementation((_vars, opts) => {
      start.error = new ApiError('MISSING_API_KEY', 'boom', 409);
      opts.onError(start.error);
    });
    const view = render(<RunAIBatchDialog {...base} />);
    await user.click(screen.getByRole('button', {name: 'Run AI'}));
    expect(toast.error).not.toHaveBeenCalled();
    expect(invalidateSpy).toHaveBeenCalledWith({queryKey: projectKeys.llmEngine('p1')});
    expect(base.onOpenChange).not.toHaveBeenCalled();
    view.unmount();
    render(<RunAIBatchDialog {...base} />);
    expect(screen.getByText(t('aiKey', 'missing'))).toBeVisible();
    await user.click(screen.getByRole('button', {name: 'Go on without AI'}));
    expect(start.reset).toHaveBeenCalledOnce();
    expect(base.onOpenChange).toHaveBeenCalledWith(false);
  });

  it('shows the queue-down toast on SERVICE_UNAVAILABLE', async () => {
    const user = userEvent.setup();
    mutate.mockImplementation((_vars, opts) => {
      opts.onError(new ApiError('SERVICE_UNAVAILABLE', 'boom', 503));
    });
    render(<RunAIBatchDialog {...base} />);
    await user.click(screen.getByRole('button', {name: 'Run AI'}));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('The AI queue is unavailable', expect.anything()),
    );
  });

  it('shows the already-active toast on AI_BATCH_ALREADY_ACTIVE', async () => {
    const user = userEvent.setup();
    mutate.mockImplementation((_vars, opts) => {
      opts.onError(new ApiError('AI_BATCH_ALREADY_ACTIVE', 'boom', 409, undefined, {batch_id: 'b1'}));
    });
    render(<RunAIBatchDialog {...base} />);
    await user.click(screen.getByRole('button', {name: 'Run AI'}));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('An AI batch is already running for this tool'),
    );
  });

  it('closes and calls onStarted on success', async () => {
    const user = userEvent.setup();
    const batch = {id: 'b1'};
    mutate.mockImplementation((_vars, opts) => {
      opts.onSuccess(batch);
    });
    render(<RunAIBatchDialog {...base} />);
    await user.click(screen.getByRole('button', {name: 'Run AI'}));
    await waitFor(() => expect(base.onOpenChange).toHaveBeenCalledWith(false));
    expect(base.onStarted).toHaveBeenCalledWith(batch);
    expect(toast.success).toHaveBeenCalled();
  });

  it('wires the toast "View" action to onViewBatch, not onStarted', async () => {
    const user = userEvent.setup();
    const batch = {id: 'b1'};
    const onViewBatch = vi.fn();
    mutate.mockImplementation((_vars, opts) => {
      opts.onSuccess(batch);
    });
    render(<RunAIBatchDialog {...base} onViewBatch={onViewBatch} />);
    await user.click(screen.getByRole('button', {name: 'Run AI'}));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());

    const [, options] = vi.mocked(toast.success).mock.calls[0];
    const action = (options as unknown as {action: {onClick: (e: MouseEvent) => void}}).action;
    action.onClick(new MouseEvent('click'));

    expect(onViewBatch).toHaveBeenCalledWith('b1');
  });
});
