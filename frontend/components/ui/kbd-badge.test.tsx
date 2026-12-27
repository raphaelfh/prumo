import {describe, expect, it, vi, afterEach} from 'vitest';
import {act, render, screen} from '@testing-library/react';
import {setSingleKeys} from '@/lib/singleKeys';
import {KbdBadge} from './kbd-badge';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('KbdBadge', () => {
  it('renders single-key badge', () => {
    render(<KbdBadge keys={['A']} />);
    expect(screen.getByText('A')).toBeInTheDocument();
  });

  it('renders each sequence key as its own chip', () => {
    const {container} = render(<KbdBadge keys={['G', 'A']} variant="sequence" />);
    const chips = container.querySelectorAll('kbd');
    expect(chips).toHaveLength(2);
    expect(chips[0]).toHaveTextContent('G');
    expect(chips[1]).toHaveTextContent('A');
  });

  it('renders modifier as ⌘ on mac', () => {
    vi.stubGlobal('navigator', {userAgent: 'Mozilla/5.0 (Macintosh)'});
    render(<KbdBadge keys={['mod', 'B']} />);
    expect(screen.getByText('⌘B')).toBeInTheDocument();
  });

  it('renders modifier as Ctrl on non-mac', () => {
    vi.stubGlobal('navigator', {userAgent: 'Mozilla/5.0 (Windows)'});
    render(<KbdBadge keys={['mod', 'B']} />);
    expect(screen.getByText('CtrlB')).toBeInTheDocument();
  });

  it('is aria-hidden by default', () => {
    const {container} = render(<KbdBadge keys={['A']} />);
    expect(container.firstChild).toHaveAttribute('aria-hidden', 'true');
  });

  it('marks sequence container as aria-hidden', () => {
    const {container} = render(<KbdBadge keys={['G', 'A']} variant="sequence" />);
    expect(container.firstChild).toHaveAttribute('aria-hidden', 'true');
  });

  it('with single keys off only the keys that still work have a badge', () => {
    setSingleKeys(false);
    const {container} = render(
      <>
        <KbdBadge keys={['A']} />
        <KbdBadge keys={['?']} />
        <KbdBadge keys={['G', 'S']} variant="sequence" />
        <KbdBadge keys={['Enter']} />
        <KbdBadge keys={['↵']} />
        <KbdBadge keys={['mod', 'B']} />
      </>,
    );
    expect([...container.querySelectorAll('kbd')].map((key) => key.textContent)).toEqual([
      'Enter',
      '↵',
      expect.stringMatching(/B$/),
    ]);
    act(() => setSingleKeys(true));
    expect(container.querySelectorAll('kbd')).toHaveLength(7);
  });
});
