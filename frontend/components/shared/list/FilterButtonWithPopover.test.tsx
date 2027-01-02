import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';

import {TooltipProvider} from '@/components/ui/tooltip';

import {FilterButtonWithPopover} from './FilterButtonWithPopover';

function renderButton(activeCount: number, open = false) {
  return render(
    <TooltipProvider delayDuration={0}>
      <FilterButtonWithPopover open={open} onOpenChange={vi.fn()} activeCount={activeCount} label="Filter">
        <div>panel</div>
      </FilterButtonWithPopover>
    </TooltipProvider>,
  );
}

describe('FilterButtonWithPopover', () => {
  it('names itself, announces the F shortcut and shows it as a chip', async () => {
    renderButton(0);
    const button = screen.getByRole('button', {name: 'Filter'});
    expect(button).toHaveAttribute('aria-keyshortcuts', 'F');
    await userEvent.hover(button);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Filter');
    expect(document.querySelector('kbd')).toHaveTextContent('F');
  });

  it('shows the active filter count on the button', () => {
    renderButton(2);
    expect(screen.getByRole('button', {name: 'Filter'})).toHaveTextContent('2');
  });

  it('lets the panel take the free height, and shows where more follows', () => {
    renderButton(0, true);
    const scroller = screen.getByText('panel').parentElement;
    expect(scroller).toHaveClass('scroll-shadow', 'overflow-y-auto', 'min-h-0');
    expect(screen.getByRole('dialog')).toHaveClass('max-h-(--radix-popover-content-available-height)', 'flex-col');
  });
});
