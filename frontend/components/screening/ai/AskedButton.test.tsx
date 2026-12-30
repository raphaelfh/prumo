import {render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {expect, it, vi} from 'vitest';

import {AskedButton} from './AskedButton';

it('does it after the question has given the focus back, and nothing when it is left', async () => {
  const focused = vi.fn();
  render(
    <AskedButton label="Give up" title="Give up?" description="For good." isBusy={false} onConfirm={() => focused(document.activeElement)} />,
  );
  const user = userEvent.setup();
  const button = screen.getByRole('button', {name: 'Give up'});
  await user.click(button);
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(focused).not.toHaveBeenCalled();
  await user.click(button);
  await user.click(within(screen.getByRole('dialog')).getByRole('button', {name: 'Give up'}));
  expect(focused.mock.calls).toEqual([[button]]);
});
