import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { HeaderShell } from './HeaderShell';

describe('HeaderShell', () => {
  it('declares its own header container and frosted surface', () => {
    render(<HeaderShell><span>child</span></HeaderShell>);
    const header = screen.getByText('child').closest('header');
    expect(header).not.toBeNull();
    expect(header!.className).toContain('@container/headerbar');
    expect(header!.className).toContain('frosted-header');
    // `toContain` is a SUBSTRING match, so an arbitrary-value spelling that
    // wraps the same custom property passes just as readily as the bare
    // `z-header` utility — it cannot tell the two apart, which is exactly what
    // this assertion exists to pin. Match the class token itself.
    // (Spelling that alternative out here would make Tailwind's scanner emit
    // it as a real, dead utility; see the note in frontend/lib/utils.ts.)
    expect(header!.className.split(/\s+/)).toContain('z-header');
  });

  it('is sticky by default and relative when asked', () => {
    const { rerender } = render(<HeaderShell><span>a</span></HeaderShell>);
    expect(screen.getByText('a').closest('header')!.className).toContain('sticky');
    rerender(<HeaderShell position="relative"><span>a</span></HeaderShell>);
    expect(screen.getByText('a').closest('header')!.className).toContain('relative');
  });

  it('adds the elevation shadow only when lifted', () => {
    const { rerender } = render(<HeaderShell><span>a</span></HeaderShell>);
    expect(screen.getByText('a').closest('header')!.className).not.toContain('shadow-elev-header');
    rerender(<HeaderShell lifted><span>a</span></HeaderShell>);
    expect(screen.getByText('a').closest('header')!.className).toContain('shadow-elev-header');
  });

  it('is a fixed 48px single row by default, and wraps into two rows below 40rem with `stack`', () => {
    const {rerender} = render(<HeaderShell><span>a</span></HeaderShell>);
    const row = () => screen.getByText('a').parentElement!;
    expect(row()).toHaveClass('h-12');
    expect(row()).not.toHaveClass('flex-wrap');
    rerender(<HeaderShell stack><span>a</span></HeaderShell>);
    expect(row()).toHaveClass('flex-wrap', 'min-h-12', '@[40rem]/headerbar:h-12', '@[40rem]/headerbar:flex-nowrap');
    expect(row()).not.toHaveClass('h-12');
  });
});
