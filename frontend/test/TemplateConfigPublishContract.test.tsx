/**
 * The Publish contract on screen (slice B-9b2b).
 *
 * A sibling of `TemplateConfigDiffSheet.test.tsx`, which owns the READ-ONLY
 * sheet and sits near the 800-line file-size ratchet. This file owns what
 * the sheet does once it stops being read-only: the acknowledgement gate,
 * the contract it submits, and the drift phase that clears every tick.
 *
 * Copy is deliberately NOT mocked — the sentences are the contract.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {ReactNode} from 'react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/services/templateService', async () => {
  const {templateServiceMock} = await import('./mocks/templateService');
  return templateServiceMock();
});
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {error: vi.fn(), success: vi.fn(), info: vi.fn(), dismiss: vi.fn()}),
}));

import {toast} from 'sonner';

import {TemplateConfigDiffSheet} from '@/components/extraction/template-config/TemplateConfigDiffSheet';
import {extraction, templateConfig} from '@/lib/copy';

import {
  loadTemplateConfigDiff,
  loadTemplateConfigStatus,
  republishTemplateVersion,
} from './mocks/templateService';

type Tier = 'additive' | 'cosmetic' | 'semantic' | 'destructive';

interface RowSeed {
  id: string;
  variant: string;
  tier: Tier;
  label_path?: string[];
  affects_recorded_data?: boolean;
}

function row(seed: RowSeed) {
  return {
    label_path: ['Section A', 'Field X'],
    attribute: null,
    before: null,
    after: null,
    before_opaque_state: null,
    after_opaque_state: null,
    reorder_count: null,
    affects_recorded_data: false,
    ...seed,
  };
}

function diffOk(rows: RowSeed[], fingerprint = 'fp-1') {
  const changes: Record<Tier, ReturnType<typeof row>[]> = {
    additive: [],
    cosmetic: [],
    semantic: [],
    destructive: [],
  };
  for (const seed of rows) changes[seed.tier].push(row(seed));
  return {
    ok: true,
    data: {
      project_template_id: 't1',
      status: 'available',
      changes,
      fingerprint,
    },
  };
}

function renderSheet(version: number | null = 1) {
  const onClose = vi.fn();
  const queryClient = new QueryClient({
    defaultOptions: {queries: {retry: false}},
  });
  const wrapper = ({children}: {children: ReactNode}) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  render(
    <TemplateConfigDiffSheet
      projectId="p1"
      templateId="t1"
      version={version}
      onClose={onClose}
      blockers={[]}
      onShowInGrid={vi.fn()}
    />,
    {wrapper},
  );
  return {onClose};
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('TemplateConfigDiffSheet — the publish contract (B-9b2b)', () => {
  const DESTRUCTIVE: RowSeed[] = [
    {
      id: 'd1',
      variant: 'field_removed',
      tier: 'destructive',
      label_path: ['Section A', 'Doomed field'],
    },
  ];

  it('Publish stays disabled until every destructive row is confirmed', async () => {
    loadTemplateConfigDiff.mockResolvedValue(diffOk(DESTRUCTIVE));
    renderSheet();

    const publish = await screen.findByRole('button', {
      name: extraction.configPublishButton,
    });
    expect(publish).toBeDisabled();

    await userEvent.click(await screen.findByRole('checkbox'));
    await waitFor(() => expect(publish).toBeEnabled());
  });

  it('submits the fingerprint, the ticked rows and the note', async () => {
    loadTemplateConfigDiff.mockResolvedValue(diffOk(DESTRUCTIVE, 'fp-live'));
    republishTemplateVersion.mockResolvedValue({
      ok: true,
      data: {version_id: 'v9', version: 9, changed: true, repinned_run_count: 0},
    });
    renderSheet();

    await userEvent.click(await screen.findByRole('checkbox'));
    await userEvent.type(
      screen.getByLabelText(templateConfig.publishNoteLabel),
      'because',
    );
    await userEvent.click(
      screen.getByRole('button', {name: extraction.configPublishButton}),
    );

    await waitFor(() => expect(republishTemplateVersion).toHaveBeenCalledTimes(1));
    expect(republishTemplateVersion).toHaveBeenCalledWith('p1', 't1', {
      expected_fingerprint: 'fp-live',
      acknowledged: [{id: 'd1', tier: 'destructive'}],
      note: 'because',
    });
  });

  it('a recompute with a new fingerprint clears every confirmation', async () => {
    // THE bug this slice exists to prevent: ticks that survive a recompute
    // mean the manager confirms a list they never saw. The sheet keys its
    // acknowledgements to the fingerprint they were given for, so a
    // reviewer recording an answer mid-sheet wipes them.
    loadTemplateConfigDiff.mockResolvedValue(diffOk(DESTRUCTIVE, 'fp-old'));
    renderSheet();

    await userEvent.click(await screen.findByRole('checkbox'));
    const publish = screen.getByRole('button', {
      name: extraction.configPublishButton,
    });
    await waitFor(() => expect(publish).toBeEnabled());

    // The same rows, a different projection — a tier escalated elsewhere.
    loadTemplateConfigDiff.mockResolvedValue(diffOk(DESTRUCTIVE, 'fp-new'));
    republishTemplateVersion.mockResolvedValue({ok: false, error: {message: 'drift'}});
    await userEvent.click(publish);

    await waitFor(() => expect(screen.getByRole('checkbox')).not.toBeChecked());
    await waitFor(() =>
      expect(
        screen.getByRole('button', {name: extraction.configPublishButton}),
      ).toBeDisabled(),
    );
  });

  it('tells the manager when a no-op publish dropped their note', async () => {
    loadTemplateConfigDiff.mockResolvedValue(diffOk([]));
    republishTemplateVersion.mockResolvedValue({
      ok: true,
      data: {version_id: 'v1', version: 1, changed: false, repinned_run_count: 0},
    });
    renderSheet();

    await userEvent.type(
      await screen.findByLabelText(templateConfig.publishNoteLabel),
      'nowhere to live',
    );
    await userEvent.click(
      screen.getByRole('button', {name: extraction.configPublishButton}),
    );

    await waitFor(() =>
      expect(toast.info).toHaveBeenCalledWith(templateConfig.publishNoteNotRecorded),
    );
  });
});

describe('TemplateConfigDiffSheet — a publish whose answer is lost', () => {
  const LOST = {ok: false, error: new Error('Failed to fetch')};
  const status = (active_version: number, has_pending_changes: boolean) =>
    loadTemplateConfigStatus.mockResolvedValue({ok: true, data: {active_version, has_pending_changes}});
  async function publishWithNote() {
    loadTemplateConfigDiff.mockResolvedValue(diffOk([]));
    const sheet = renderSheet(1);
    await userEvent.type(await screen.findByLabelText(templateConfig.publishNoteLabel), 'why');
    await userEvent.click(screen.getByRole('button', {name: extraction.configPublishButton}));
    return sheet;
  }

  it('says which version was stored, and closes', async () => {
    republishTemplateVersion.mockResolvedValue(LOST);
    status(2, false);
    const {onClose} = await publishWithNote();

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Published v2');
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
  });

  it.each([
    ['the version did not move', () => status(1, true)],
    ['the version cannot be read either', () => loadTemplateConfigStatus.mockResolvedValue(LOST)],
  ])('says that no answer came, and stays with the note, when %s', async (_when, answer) => {
    republishTemplateVersion.mockResolvedValue(LOST);
    answer();
    const {onClose} = await publishWithNote();

    await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith(templateConfig.errors_publishNoAnswer));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText(templateConfig.publishNoteLabel)).toHaveValue('why');
  });

  it('pressed again, it names the version the first press stored, with its note', async () => {
    republishTemplateVersion.mockResolvedValueOnce(LOST).mockResolvedValueOnce({
      ok: true,
      data: {version_id: 'v2', version: 2, changed: false, repinned_run_count: 0},
    });
    loadTemplateConfigStatus.mockResolvedValue(LOST);
    await publishWithNote();
    const publish = screen.getByRole('button', {name: extraction.configPublishButton});
    await waitFor(() => expect(publish).toBeEnabled());
    await userEvent.click(publish);

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Published v2'));
    expect(toast.info).not.toHaveBeenCalled();
  });
});

describe('TemplateConfigDiffSheet — the undiffable shapes stay publishable', () => {
  // Regression guard. Gating Publish on `status === 'available'` stranded
  // every template with a pre-0026 baseline: nothing to acknowledge, so
  // Publish stayed disabled, and Discard is independently disabled for the
  // same templates — no forward path and no backward one. The server
  // accepts a null fingerprint here and heals the baseline by republishing
  // from live rows.
  it.each([
    ['baseline_too_old' as const],
    ['initial_version' as const],
  ])('publishes a %s draft with a null fingerprint', async (status) => {
    loadTemplateConfigDiff.mockResolvedValue({
      ok: true,
      data: {project_template_id: 't1', status, changes: undefined, fingerprint: null},
    });
    republishTemplateVersion.mockResolvedValue({
      ok: true,
      data: {version_id: 'v2', version: 2, changed: true, repinned_run_count: 0},
    });
    renderSheet();

    const publish = await screen.findByRole('button', {
      name: extraction.configPublishButton,
    });
    await waitFor(() => expect(publish).toBeEnabled());
    await userEvent.click(publish);

    await waitFor(() => expect(republishTemplateVersion).toHaveBeenCalledTimes(1));
    expect(republishTemplateVersion).toHaveBeenCalledWith('p1', 't1', {
      expected_fingerprint: null,
      acknowledged: [],
      note: null,
    });
  });

  it('keeps Publish disabled while the diff is still loading or failed', async () => {
    loadTemplateConfigDiff.mockRejectedValue(new Error('offline'));
    renderSheet();

    const publish = await screen.findByRole('button', {
      name: extraction.configPublishButton,
    });
    await waitFor(() => expect(publish).toBeDisabled());
    expect(republishTemplateVersion).not.toHaveBeenCalled();
  });
});
