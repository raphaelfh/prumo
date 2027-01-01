/**
 * The three entry actions of a project with no references: the import menu, Add manually and
 * a way to plan eligibility first. The Articles empty state and the Overview render this one component.
 */
import {cleanup, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {ProjectEntryActions} from '@/components/articles/ProjectEntryActions';

const memberRole = vi.hoisted(() => ({role: 'manager' as 'manager' | 'viewer'}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({role: memberRole.role, isManager: memberRole.role === 'manager', loading: false}),
}));

function renderActions(onRunPlanned?: () => void) {
  const onSelectImport = vi.fn();
  const onOpenAddArticle = vi.fn();
  render(
    <MemoryRouter initialEntries={['/projects/p1?tab=overview']}>
      <ProjectEntryActions projectId="p1" onSelectImport={onSelectImport} onOpenAddArticle={onOpenAddArticle}
                           onRunPlanned={onRunPlanned}/>
    </MemoryRouter>,
  );
  return {onSelectImport, onOpenAddArticle};
}

beforeEach(() => {
  memberRole.role = 'manager';
});

describe('ProjectEntryActions', () => {
  it('offers Import references, Add manually and Plan eligibility first', () => {
    renderActions();

    expect(screen.getByRole('button', {name: 'Import references'})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Add manually'})).toBeInTheDocument();
    expect(screen.getByRole('link', {name: 'Plan eligibility first'})).toHaveAttribute(
      'href',
      expect.stringContaining('tab=protocol&section=eligibility'),
    );
  });

  it('offers Run planned searches only where the caller has some', async () => {
    renderActions();
    expect(screen.queryByRole('button', {name: 'Run planned searches'})).toBeNull();
    cleanup();

    const onRunPlanned = vi.fn();
    renderActions(onRunPlanned);
    await userEvent.click(screen.getByRole('button', {name: 'Run planned searches'}));
    expect(onRunPlanned).toHaveBeenCalledTimes(1);
  });

  it('Add manually calls the handler once', async () => {
    const {onOpenAddArticle} = renderActions();

    await userEvent.click(screen.getByRole('button', {name: 'Add manually'}));

    expect(onOpenAddArticle).toHaveBeenCalledTimes(1);
  });

  it('opens the same three import methods and reports the chosen one', async () => {
    const user = userEvent.setup();
    const {onSelectImport} = renderActions();

    await user.click(screen.getByRole('button', {name: 'Import references'}));
    const names = ['PubMed file or IDs', 'File from a reference manager', 'Zotero library'];
    (await screen.findAllByRole('menuitem')).forEach((item, i) => expect(item).toHaveAccessibleName(names[i]));
    await user.click(screen.getByRole('menuitem', {name: 'File from a reference manager'}));

    expect(onSelectImport).toHaveBeenCalledWith('ris');
  });

  it('shows every import method disabled with the reason to a viewer', async () => {
    memberRole.role = 'viewer';
    const user = userEvent.setup();
    const {onSelectImport} = renderActions();

    await user.click(screen.getByRole('button', {name: 'Import references'}));
    const items = await screen.findAllByRole('menuitem');

    expect(items).toHaveLength(3);
    for (const item of items) {
      expect(item).toHaveAttribute('aria-disabled', 'true');
      expect(item).toHaveTextContent('Viewers cannot import references.');
    }
    expect(onSelectImport).not.toHaveBeenCalled();
  });
});
