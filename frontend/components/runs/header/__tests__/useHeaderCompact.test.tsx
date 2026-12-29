import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useHeaderCompact } from '../useHeaderCompact';

function Probe({ breakpoint }: { breakpoint?: number }) {
  const { ref, compact } = useHeaderCompact(breakpoint);
  return (
    <header>
      <span ref={ref} />
      <output>{compact ? 'compact' : 'wide'}</output>
    </header>
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

// The CSS folds are `@[40rem]` and `@[64rem]`, which apply from exactly that
// width up: the measured folds must switch at the same pixel.
describe('useHeaderCompact', () => {
  it.each([
    [undefined, 639, 'compact'],
    [undefined, 640, 'wide'],
    [1024, 1023, 'compact'],
    [1024, 1024, 'wide'],
  ])('breakpoint %s at %ipx is %s', (breakpoint, width, expected) => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ width } as DOMRect);
    render(<Probe breakpoint={breakpoint} />);
    expect(screen.getByRole('status')).toHaveTextContent(expected);
  });
});
