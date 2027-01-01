import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {expect, it} from 'vitest';

import {MultiSelectWithOther} from '@/components/ui/MultiSelectWithOther';
import {TooltipProvider} from '@/components/ui/tooltip';

it('puts the focus in the box that Add just made, and in none when opened again', async () => {
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <MultiSelectWithOther
        options={[{value: 'br', label: 'Brazil'}]}
        value={{selected: [], other_texts: ['Chile']}}
        onChange={() => {}}
        allowOther
        ariaLabel="Countries"
      />
    </TooltipProvider>,
  );
  await user.click(screen.getByRole('button', {name: /^Countries/}));
  expect(screen.getByRole('textbox')).not.toHaveFocus();
  await user.click(screen.getByRole('button', {name: 'Add'}));
  const [first, added] = screen.getAllByRole('textbox');
  expect(first).not.toHaveFocus();
  expect(added).toHaveFocus();

  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', {name: /^Countries/}));
  for (const box of screen.getAllByRole('textbox')) expect(box).not.toHaveFocus();
});
