import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const m = vi.hoisted(() => ({isManager: true, preview: vi.fn()}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({role: 'manager', isManager: m.isManager, loading: false}),
}));
vi.mock('@/hooks/extraction/useExportPreview', () => ({useExportPreview: (...a: unknown[]) => m.preview(...a)}));

import {ScopedView} from '@/components/scope/ScopedView';
import type {ScopeSelection} from '@/hooks/shared/useScopeSelection';
import {t} from '@/lib/copy';

const setScope = vi.fn();
const ready = (over: Partial<Extract<ScopeSelection, {status: 'ready'}>> = {}): ScopeSelection => ({
  status: 'ready', scope: 'included', requested: null, unconfigured: false, count: 2, awaitingFullText: 0, externalSelected: 0, setScope, ...over,
});
const view = (selection: ScopeSelection, templateId?: string, emptyActions?: React.ReactNode) =>
  render(
    <MemoryRouter>
      <ScopedView projectId="p1" selection={selection} templateId={templateId} emptyActions={emptyActions}>
        {(scope) => <div data-testid="child">{scope}</div>}
      </ScopedView>
    </MemoryRouter>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  m.isManager = true;
  m.preview.mockReturnValue({data: undefined, isPending: true, isError: false});
});

describe('ScopedView states', () => {
  it('shows a skeleton, never the children, while the scope loads', () => {
    view({status: 'loading'});
    expect(screen.getByRole('status', {name: t('scope', 'loading')})).toBeInTheDocument();
    expect(screen.queryByTestId('child')).toBeNull();
  });

  it('shows an error with Retry and Show all articles', async () => {
    const retry = vi.fn();
    const showAll = vi.fn();
    view({status: 'error', error: new Error('x'), forbidden: false, canShowAll: true, retry, showAll});
    await userEvent.click(screen.getByRole('button', {name: t('patterns', 'errorTryAgain')}));
    await userEvent.click(screen.getByRole('button', {name: t('scope', 'showAll')}));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(showAll).toHaveBeenCalledTimes(1);
  });

  it('a 403 names no way around it', () => {
    view({status: 'error', error: new Error('x'), forbidden: true, canShowAll: false, retry: vi.fn(), showAll: vi.fn()});
    expect(screen.getByText(t('scope', 'forbiddenBody'))).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: t('scope', 'showAll')})).toBeNull();
  });

  it('the selector is a radiogroup named for the scope, with both options (the e2e relies on it)', () => {
    view(ready({scope: 'all', unconfigured: true}));
    const group = screen.getByRole('radiogroup', {name: t('scope', 'groupAria')});
    expect(group).toBeVisible();
    expect(screen.getByRole('radio', {name: t('scope', 'all')})).toBeChecked();
  });

  it('unconfigured screening: note, a manager link, Included disabled', () => {
    view(ready({scope: 'all', unconfigured: true}));
    expect(screen.getByText(t('scope', 'unconfiguredNote'), {exact: false})).toBeInTheDocument();
    expect(screen.getByRole('link', {name: t('scope', 'unconfiguredLink')}))
      .toHaveAttribute('href', '/projects/p1?tab=screening&screeningTab=settings');
    expect(screen.getByRole('radio', {name: t('scope', 'included')})).toBeDisabled();
  });

  it('unconfigured screening: a non-manager sees the note without the link', () => {
    m.isManager = false;
    view(ready({scope: 'all', unconfigured: true}));
    expect(screen.getByText(t('scope', 'unconfiguredNote'), {exact: false})).toBeInTheDocument();
    expect(screen.queryByRole('link', {name: t('scope', 'unconfiguredLink')})).toBeNull();
  });

  it('an empty included set explains itself, keeps the toolbar actions and offers All articles', async () => {
    view(ready({count: 0, awaitingFullText: 3}), undefined, <button type="button">toolbar action</button>);
    expect(screen.getByText(t('scope', 'emptyTitle'))).toBeInTheDocument();
    expect(screen.getByText(t('scope', 'emptyAwaiting').replace('{{n}}', '3'))).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'toolbar action'})).toBeInTheDocument();
    expect(screen.queryByTestId('child')).toBeNull();
    await userEvent.click(screen.getByRole('button', {name: t('scope', 'showAll')}));
    expect(setScope).toHaveBeenCalledWith('all');
  });

  it('an external selection that is all overlap explains itself and offers All articles', async () => {
    view(ready({scope: 'external', count: 0, externalSelected: 2}));
    expect(screen.getByText(t('scope', 'externalEmptyTitle'))).toBeInTheDocument();
    expect(screen.getByText(t('scope', 'externalEmptyBody'), {exact: false})).toBeInTheDocument();
    expect(screen.getByText(t('scope', 'externalEmptyManagerHint'))).toBeInTheDocument();
    expect(screen.queryByTestId('child')).toBeNull();
    await userEvent.click(screen.getByRole('button', {name: t('scope', 'showAllReports')}));
    expect(setScope).toHaveBeenCalledWith('all');
  });

  it('the external empty state hides the manager hint from a non-manager', () => {
    m.isManager = false;
    view(ready({scope: 'external', count: 0, externalSelected: 2}));
    expect(screen.getByText(t('scope', 'externalEmptyTitle'))).toBeInTheDocument();
    expect(screen.queryByText(t('scope', 'externalEmptyManagerHint'))).toBeNull();
  });

  it('offers the external option only when the project has a selection, and the toolbar passes the choice up', async () => {
    const {unmount} = view(ready());
    expect(screen.queryByRole('radio', {name: t('scope', 'external')})).toBeNull();
    unmount();
    view(ready({externalSelected: 2}));
    await userEvent.click(screen.getByRole('radio', {name: t('scope', 'external')}));
    expect(setScope).toHaveBeenCalledWith('external');
  });

  it('an external scope with reports renders the child', () => {
    view(ready({scope: 'external', count: 1, externalSelected: 1}));
    expect(screen.getByTestId('child')).toHaveTextContent('external');
  });

  it('an empty all set renders the child (its own empty state)', () => {
    view(ready({scope: 'all', count: 0}));
    expect(screen.getByTestId('child')).toHaveTextContent('all');
  });
});

describe('ScopedView ready', () => {
  it('shows the count and the exportable figure, and changes the scope', async () => {
    m.preview.mockReturnValue({data: {exportable_count: 1, resolved_count: 2, omitted: []}, isPending: false, isError: false});
    view(ready(), 'tpl-1');
    expect(screen.getByText(/2 reports/)).toHaveTextContent('1 with exportable results');
    expect(m.preview).toHaveBeenCalledWith('p1', {
      template_id: 'tpl-1', mode: 'consensus', scope: 'included', article_ids: [], include_omitted: false,
    });
    await userEvent.click(screen.getByRole('radio', {name: t('scope', 'all')}));
    expect(setScope).toHaveBeenCalledWith('all');
  });

  it('a failed preview hides the figure and keeps the list', () => {
    m.preview.mockReturnValue({data: undefined, isPending: false, isError: true});
    view(ready(), 'tpl-1');
    expect(screen.getByText(/2 reports/)).not.toHaveTextContent('exportable');
    expect(screen.getByTestId('child')).toBeInTheDocument();
  });

  it('without a template there is no preview request', () => {
    view(ready());
    expect(m.preview).toHaveBeenCalledWith('p1', null);
  });
});
