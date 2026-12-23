import {render, screen} from '@testing-library/react';
import {describe, expect, it, onTestFinished, vi} from 'vitest';

import {TruncatedText} from '@/components/runs/header/TruncatedText';
import {TooltipProvider} from '@/components/ui/tooltip';

/** jsdom has no layout: the box's widths are given to it. */
function boxes(scrollWidth: number, clientWidth: number) {
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(scrollWidth);
  const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(clientWidth);
  onTestFinished(() => {
    scroll.mockRestore();
    client.mockRestore();
  });
}

const mount = () =>
  render(
    <TooltipProvider>
      <TruncatedText text="Heart study" />
    </TooltipProvider>,
  );

describe('TruncatedText', () => {
  it('is a tab stop when the text is cut', () => {
    boxes(200, 40);
    mount();
    expect(screen.getByText('Heart study')).toHaveAttribute('tabindex', '0');
  });

  it('is no tab stop when it is drawn for screen readers only (sr-only: a box of one pixel)', () => {
    boxes(200, 1);
    mount();
    expect(screen.getByText('Heart study')).not.toHaveAttribute('tabindex');
  });
});
