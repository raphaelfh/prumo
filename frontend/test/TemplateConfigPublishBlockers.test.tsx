/** What the publish review does while something typed is not safe yet. */
import {act, render, screen, waitFor} from '@testing-library/react';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/services/templateService', async () => {
  const {templateServiceMock} = await import('./mocks/templateService');
  return templateServiceMock();
});
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {error: vi.fn(), success: vi.fn(), dismiss: vi.fn(), info: vi.fn()}),
}));

import {toast} from 'sonner';

import {TemplateConfigDiffSheet} from '@/components/extraction/template-config/TemplateConfigDiffSheet';
import type {PublishBlocker} from '@/components/extraction/template-config/publishBlockers';
import {TemplatePublishRefusal} from '@/services/templateService';
import {trackTemplateWrite} from '@/stores/templateSaves';

import {diffOk} from './helpers/templateDiffSheet';
import {loadTemplateConfigDiff, republishTemplateVersion} from './mocks/templateService';

const noOptions: PublishBlocker = {
  key: 'f1:options',
  text: '“Design” is a choice question without options. Add its options, or change its type.',
  target: {kind: 'field', fieldId: 'f1', group: 'options'},
};

function renderSheet(blockers: PublishBlocker[] = []) {
  const onClose = vi.fn();
  const onShowInGrid = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false}}})}>
      <TemplateConfigDiffSheet
        projectId="p1"
        templateId="t1"
        version={1}
        onClose={onClose}
        blockers={blockers}
        onShowInGrid={onShowInGrid}
      />
    </QueryClientProvider>,
  );
  return {onClose, onShowInGrid};
}

const publishButton = () => screen.getByRole('button', {name: 'Publish'});

beforeEach(() => {
  vi.clearAllMocks();
  loadTemplateConfigDiff.mockResolvedValue(diffOk([]));
});

describe('TemplateConfigDiffSheet before it can publish', () => {
  it('names what has to be settled and goes there', async () => {
    const {onClose, onShowInGrid} = renderSheet([noOptions]);
    expect(screen.getByText(noOptions.text)).toBeInTheDocument();
    await waitFor(() => expect(loadTemplateConfigDiff).toHaveBeenCalled());
    expect(publishButton()).toBeDisabled();

    await userEvent.click(screen.getByRole('button', {name: `Show: ${noOptions.text}`}));
    expect(onClose).toHaveBeenCalled();
    expect(onShowInGrid).toHaveBeenCalledExactlyOnceWith(noOptions.target);
  });

  it('waits for a change on its way, then lists the changes', async () => {
    let arrive = () => {};
    const write = trackTemplateWrite('t1', () => new Promise<void>((done) => (arrive = done)));
    renderSheet();
    expect(screen.getByText('Saving your last change…')).toBeInTheDocument();
    expect(publishButton()).toBeDisabled();
    expect(loadTemplateConfigDiff).not.toHaveBeenCalled();

    await act(async () => {
      arrive();
      await write;
    });
    await waitFor(() => expect(publishButton()).toBeEnabled());
  });

  it('names the questions when the server finds a choice without options', async () => {
    republishTemplateVersion.mockResolvedValue({
      ok: false,
      error: new TemplatePublishRefusal('refused', 'PUBLISH_CHOICE_WITHOUT_OPTIONS', [], [
        'Design',
        'Outcomes',
      ]),
    });
    renderSheet();
    await waitFor(() => expect(publishButton()).toBeEnabled());
    await userEvent.click(publishButton());

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    expect(vi.mocked(toast.error).mock.calls[0][0]).toContain('Design');
    expect(vi.mocked(toast.error).mock.calls[0][0]).toContain('Outcomes');
  });
});
