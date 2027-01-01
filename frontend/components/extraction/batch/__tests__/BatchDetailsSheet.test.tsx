/**
 * BatchDetailsSheet (spec 2026-09-15 §11.6): groups items by outcome,
 * shows only the applicable footer actions, and Retry failed opens
 * RunAIBatchDialog with the failed ids and the skip checkbox unchecked.
 */
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const useBatchDetailMock = vi.fn();
vi.mock('@/hooks/extraction/useExtractionBatches', () => ({
  useBatchDetail: (...args: unknown[]) => useBatchDetailMock(...args),
  useCancelBatch: () => ({mutate: vi.fn(), isPending: false}),
  useResumeBatch: () => ({mutate: vi.fn(), isPending: false}),
}));

let lastDialogProps: Record<string, unknown> | undefined;
vi.mock('@/components/extraction/batch/RunAIBatchDialog', () => ({
  RunAIBatchDialog: (props: Record<string, unknown>) => {
    lastDialogProps = props;
    if (!props.open) return null;
    return <div data-testid="run-ai-batch-dialog" />;
  },
}));

import {BatchDetailsSheet} from '@/components/extraction/batch/BatchDetailsSheet';

function detail(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'b1',
    kind: 'extraction',
    project_id: 'p1',
    project_name: 'Project 1',
    template_id: 't1',
    template_name: 'Template 1',
    state: 'active',
    stalled: true,
    stop_code: null,
    stop_message: null,
    started_by_agent: false,
    agent_token_name: null,
    created_at: '2026-09-15T00:00:00Z',
    finished_at: null,
    counts: {
      done: 1,
      done_with_issues: 0,
      needs_attention: 1,
      not_run: 1,
      queued: 0,
      running: 0,
      skipped: 1,
      total: 4,
    },
    items: [
      {
        article_id: 'a-done',
        title: 'Done article',
        outcome: 'done',
        reason_code: null,
        message: null,
        failed_sections: null,
        total_sections: null,
      },
      {
        article_id: 'a-needs-attention',
        title: 'Needs attention article',
        outcome: 'needs_attention',
        reason_code: 'PDF_NOT_FOUND',
        message: 'No PDF on file',
        failed_sections: null,
        total_sections: null,
      },
      {
        article_id: 'a-skipped',
        title: 'Skipped article',
        outcome: 'skipped',
        reason_code: 'ALREADY_HAS_AI_SUGGESTIONS',
        message: null,
        failed_sections: null,
        total_sections: null,
      },
      {
        article_id: 'a-not-run',
        title: 'Not run article',
        outcome: 'not_run',
        reason_code: 'STOPPED_ENGINE_ERROR',
        message: null,
        failed_sections: null,
        total_sections: null,
      },
    ],
    ...overrides,
  };
}

describe('BatchDetailsSheet', () => {
  beforeEach(() => {
    lastDialogProps = undefined;
  });

  it('renders the four group headings in order with reason lines and footer actions', () => {
    useBatchDetailMock.mockReturnValue({data: detail()});
    render(<MemoryRouter><BatchDetailsSheet batchId="b1" onOpenChange={vi.fn()} /></MemoryRouter>);

    const headings = screen.getAllByRole('heading', {level: 3}).map((h) => h.textContent);
    expect(headings).toEqual(['Needs attention', 'Skipped', 'Not run', 'Done']);

    expect(screen.getByText('Extraction error')).toBeInTheDocument();
    expect(screen.getByText('Already has AI suggestions')).toBeInTheDocument();
    expect(screen.getByText('Not run — the batch stopped')).toBeInTheDocument();

    expect(screen.getByRole('button', {name: 'Cancel batch'})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Resume'})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Retry failed'})).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Run remaining'})).toBeInTheDocument();
  });

  it('shows no footer action for a finished batch with only done items', () => {
    useBatchDetailMock.mockReturnValue({
      data: detail({
        state: 'finished',
        stalled: false,
        counts: {
          done: 1,
          done_with_issues: 0,
          needs_attention: 0,
          not_run: 0,
          queued: 0,
          running: 0,
          skipped: 0,
          total: 1,
        },
        items: [
          {
            article_id: 'a-done',
            title: 'Done article',
            outcome: 'done',
            reason_code: null,
            message: null,
            failed_sections: null,
            total_sections: null,
          },
        ],
      }),
    });
    render(<MemoryRouter><BatchDetailsSheet batchId="b1" onOpenChange={vi.fn()} /></MemoryRouter>);

    expect(screen.queryByRole('button', {name: 'Cancel batch'})).not.toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Resume'})).not.toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Retry failed'})).not.toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Run remaining'})).not.toBeInTheDocument();
  });

  it('Retry failed opens the dialog with the failed ids and skip unchecked', async () => {
    const user = userEvent.setup();
    useBatchDetailMock.mockReturnValue({data: detail()});
    render(<MemoryRouter><BatchDetailsSheet batchId="b1" onOpenChange={vi.fn()} /></MemoryRouter>);

    await user.click(screen.getByRole('button', {name: 'Retry failed'}));

    expect(lastDialogProps?.open).toBe(true);
    expect(lastDialogProps?.articleIds).toEqual(['a-needs-attention']);
    expect(lastDialogProps?.defaultSkipExisting).toBe(false);
    // An earlier batch's ids are not a scope selection: the retry starts without one.
    expect(lastDialogProps).not.toHaveProperty('scope');
  });

  it('labels an agent-started batch with its token name', () => {
    useBatchDetailMock.mockReturnValue({data: detail({started_by_agent: true, agent_token_name: 'CLI token'})});
    render(<MemoryRouter><BatchDetailsSheet batchId="b1" onOpenChange={vi.fn()} /></MemoryRouter>);

    expect(screen.getByText('Started by agent · CLI token')).toBeInTheDocument();
  });

  it('labels an agent-started batch whose token name is gone without a name', () => {
    useBatchDetailMock.mockReturnValue({data: detail({started_by_agent: true, agent_token_name: null})});
    render(<MemoryRouter><BatchDetailsSheet batchId="b1" onOpenChange={vi.fn()} /></MemoryRouter>);

    expect(screen.getByText('Started by agent')).toBeInTheDocument();
  });

  it('shows no agent label on a batch started in the app', () => {
    useBatchDetailMock.mockReturnValue({data: detail()});
    render(<MemoryRouter><BatchDetailsSheet batchId="b1" onOpenChange={vi.fn()} /></MemoryRouter>);

    expect(screen.queryByText(/Started by agent/)).not.toBeInTheDocument();
  });

  it('explains why a stopped batch stopped', () => {
    useBatchDetailMock.mockReturnValue({
      data: detail({state: 'stopped', stalled: false, stop_code: 'AGENT_RUNS_DISABLED'}),
    });
    render(<MemoryRouter><BatchDetailsSheet batchId="b1" onOpenChange={vi.fn()} /></MemoryRouter>);

    expect(screen.getByText('Stopped: agent-started runs were turned off for this project')).toBeInTheDocument();
  });

  it('explains an unknown stop code without showing it', () => {
    useBatchDetailMock.mockReturnValue({
      data: detail({state: 'stopped', stalled: false, stop_code: 'SOMETHING_NEW'}),
    });
    render(<MemoryRouter><BatchDetailsSheet batchId="b1" onOpenChange={vi.fn()} /></MemoryRouter>);

    expect(screen.getByText('Stopped for an unexpected reason')).toBeInTheDocument();
    expect(screen.queryByText(/SOMETHING_NEW/)).not.toBeInTheDocument();
  });

  it('gives a queued item withheld by an agent guard its own reason', () => {
    useBatchDetailMock.mockReturnValue({
      data: detail({
        items: [
          {
            article_id: 'a-guard',
            title: 'Guarded article',
            outcome: 'not_run',
            reason_code: 'STOPPED_AGENT_GUARD',
            message: null,
            failed_sections: null,
            total_sections: null,
          },
        ],
      }),
    });
    render(<MemoryRouter><BatchDetailsSheet batchId="b1" onOpenChange={vi.fn()} /></MemoryRouter>);

    expect(screen.getByText('Not run — the agent run was stopped')).toBeInTheDocument();
  });

  it('says that an article was removed as a duplicate while the AI worked on it', () => {
    useBatchDetailMock.mockReturnValue({
      data: detail({
        items: [
          {
            article_id: 'a-removed',
            title: 'Second copy',
            outcome: 'needs_attention',
            reason_code: 'ARTICLE_REMOVED_DUPLICATE',
            message: 'This article was removed as a duplicate. A manager can undo that in Duplicates.',
            failed_sections: null,
            total_sections: null,
          },
        ],
      }),
    });
    render(<MemoryRouter><BatchDetailsSheet batchId="b1" onOpenChange={vi.fn()} /></MemoryRouter>);

    expect(screen.getByText('Removed as a duplicate')).toBeInTheDocument();
  });

  it('never shows an unknown reason code', () => {
    useBatchDetailMock.mockReturnValue({
      data: detail({
        items: [
          {
            article_id: 'a-unknown',
            title: 'Unknown article',
            outcome: 'not_run',
            reason_code: 'SOMETHING_NEW',
            message: null,
            failed_sections: null,
            total_sections: null,
          },
        ],
      }),
    });
    render(<MemoryRouter><BatchDetailsSheet batchId="b1" onOpenChange={vi.fn()} /></MemoryRouter>);

    expect(screen.getByText('Not completed for an unexpected reason')).toBeInTheDocument();
    expect(screen.queryByText(/SOMETHING_NEW/)).not.toBeInTheDocument();
  });
});
