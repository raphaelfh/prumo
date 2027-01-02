import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it} from 'vitest';

import {Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from './tooltip';

function Tip() {
  return (
    <Tooltip>
      <TooltipTrigger>trigger</TooltipTrigger>
      <TooltipContent>Add author</TooltipContent>
    </Tooltip>
  );
}

describe('Tooltip', () => {
  it('opens for a keyboard focus, without an app-level provider too (a component rendered alone in a test)', async () => {
    render(<Tip />);
    await userEvent.tab();
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Add author');
  });

  it('defers to the mounted provider instead of nesting its own', async () => {
    render(
      <TooltipProvider delayDuration={0}>
        <Tip />
      </TooltipProvider>,
    );
    await userEvent.hover(screen.getByText('trigger'));
    // Synchronous: a nested fallback provider would impose the 400 ms default.
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Add author');
  });

  it('defaults the provider to a 400 ms first delay', async () => {
    render(
      <TooltipProvider>
        <Tip />
      </TooltipProvider>,
    );
    await userEvent.hover(screen.getByText('trigger'));
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Add author');
  });

  it('stays closed for a focus given back after a mouse click', async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider delayDuration={0}>
        <button type="button" onClick={() => screen.getByText('trigger').focus()}>
          Close
        </button>
        <Tip />
      </TooltipProvider>,
    );
    await user.click(screen.getByText('Close'));
    expect(screen.getByText('trigger')).toHaveFocus();
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('draws a small raised surface with a hairline border, a plain fade, and never shows on touch', async () => {
    render(<Tip />);
    await userEvent.tab();
    const content = await screen.findByRole('tooltip');
    const classes = content.className.split(/\s+/);
    expect(classes).toEqual(
      expect.arrayContaining(['bg-popover', 'text-popover-foreground', 'border', 'border-border', 'rounded-lg', 'motion-reduce:animate-none', '[@media(pointer:coarse)]:hidden']),
    );
    expect(classes).not.toContain('bg-foreground');
    expect(classes.some((c) => c.includes('zoom-') || c.includes('slide-in'))).toBe(false);
  });
});

describe('tooltip contents', () => {
  it('no component keeps the page-background text colour, which vanishes on the raised surface', () => {
    const sources = import.meta.glob('/frontend/components/**/*.tsx', {query: '?raw', import: 'default', eager: true}) as Record<string, string>;
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    const offenders = Object.entries(sources).filter(([path, src]) => !path.includes('.test.') && src.includes('text-background/')).map(([path]) => path);
    expect(offenders).toEqual([]);
  });
});
