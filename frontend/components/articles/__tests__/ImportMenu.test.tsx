import {render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const roleState = vi.hoisted(() => ({role: 'reviewer' as 'manager' | 'reviewer' | 'viewer' | null}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({role: roleState.role, isManager: roleState.role === 'manager', loading: false}),
}));

import {ImportMenu} from '@/components/articles/ImportMenu';

function setup(role: 'manager' | 'reviewer' | 'viewer' | null) {
  roleState.role = role;
  const onSelect = vi.fn();
  render(
    <ImportMenu projectId="p1" onSelect={onSelect}>
      <button type="button">Open import</button>
    </ImportMenu>,
  );
  return onSelect;
}

beforeEach(() => {
  roleState.role = 'reviewer';
});

describe('ImportMenu', () => {
  it('lists PubMed, a RIS file and Zotero with what each takes, reachable by keyboard', async () => {
    const onSelect = setup('reviewer');
    const user = userEvent.setup();

    await user.tab();
    expect(screen.getByRole('button', {name: 'Open import'})).toHaveFocus();
    await user.keyboard('{Enter}');

    const items = await screen.findAllByRole('menuitem');
    const named = [
      ['PubMed file or IDs', '.nbib, .txt, .csv, or pasted PMIDs'],
      ['File from a reference manager', '.ris from EndNote, Mendeley, Zotero or a database'],
      ['Zotero library', 'A collection in your Zotero account'],
    ];
    expect(items).toHaveLength(named.length);
    named.forEach(([name, takes], i) => {
      expect(items[i]).toHaveAccessibleName(name);
      expect(items[i]).toHaveAccessibleDescription(takes);
    });

    await user.keyboard('{ArrowDown}{Enter}');
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('selects the method the user picks', async () => {
    const onSelect = setup('manager');
    await userEvent.click(screen.getByRole('button', {name: 'Open import'}));
    await userEvent.click(await screen.findByRole('menuitem', {name: 'File from a reference manager'}));
    expect(onSelect).toHaveBeenCalledWith('ris');
  });

  it('disables every item with the reason for a viewer', async () => {
    const onSelect = setup('viewer');
    await userEvent.click(screen.getByRole('button', {name: 'Open import'}));

    const items = await screen.findAllByRole('menuitem');
    items.forEach((item) => {
      expect(item).toHaveAttribute('aria-disabled', 'true');
      expect(item).toHaveTextContent('Viewers cannot import references.');
      // The item is not dimmed as a whole: the reason keeps the secondary text's contrast.
      expect(item).toHaveClass('data-[disabled]:opacity-100');
      expect(item).not.toHaveClass('data-[disabled]:opacity-50');
      const reason = within(item).getByText('Viewers cannot import references.');
      expect(reason).toHaveClass('text-muted-foreground');
      expect(reason.closest('[class~="opacity-50"]')).toBeNull();
    });
    await userEvent.click(items[0]);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('leaves the items enabled while the role is unknown (the server decides)', async () => {
    setup(null);
    await userEvent.click(screen.getByRole('button', {name: 'Open import'}));
    expect((await screen.findAllByRole('menuitem'))[0]).not.toHaveAttribute('aria-disabled', 'true');
  });
});
