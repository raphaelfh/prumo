import {render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {expect, it, vi} from 'vitest';

import {SetupButton} from '@/components/screening/SetupButton';
import {HeaderActionsProvider, useHeaderActions} from '@/contexts/HeaderActionsContext';

const Slot = () => <div data-testid="slot">{useHeaderActions()}</div>;

it('Setup folds to an icon, then leaves under 360; its name stays', async () => {
  const onToggle = vi.fn();
  const tree = (open: boolean) => (
    <HeaderActionsProvider>
      <Slot />
      <SetupButton open={open} onToggle={onToggle} />
    </HeaderActionsProvider>
  );
  const {rerender} = render(tree(false));
  const button = within(screen.getByTestId('slot')).getByRole('button', {name: 'Setup'});
  expect(button).toHaveClass('@max-[22.5rem]/headerbar:hidden');
  // `sr-only`, never `hidden`: the word is the button's name at every width.
  expect(within(button).getByText('Setup').className).toMatch(/^sr-only (\S+:not-sr-only ?)+$/);
  expect(button).toHaveAttribute('aria-pressed', 'false');

  await userEvent.click(button);
  expect(onToggle).toHaveBeenCalledTimes(1);
  rerender(tree(true));
  expect(button).toHaveAttribute('aria-pressed', 'true');
});
