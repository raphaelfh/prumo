import {describe, it, expect, vi} from 'vitest';
import {act, fireEvent, render, screen} from '@testing-library/react';
import {FileText, Settings} from 'lucide-react';
import {setSingleKeys} from '@/lib/singleKeys';
import {SidebarNavItem} from './SidebarNavItem';

describe('SidebarNavItem', () => {
  it('renders label and shortcut badge', () => {
    render(<SidebarNavItem icon={FileText} label="Articles" shortcut="A" active={false} onClick={vi.fn()} />);
    expect(screen.getByText('Articles')).toBeInTheDocument();
    expect(screen.getByText('A')).toBeInTheDocument();
  });

  it('marks active item with aria-current', () => {
    render(<SidebarNavItem icon={FileText} label="Articles" shortcut="A" active onClick={vi.fn()} />);
    expect(screen.getByRole('button')).toHaveAttribute('aria-current', 'page');
  });

  it('calls onClick when clicked', () => {
    const onClick = vi.fn();
    render(<SidebarNavItem icon={FileText} label="Articles" shortcut="A" active={false} onClick={onClick} />);
    fireEvent.click(screen.getByRole('button'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('exposes aria-keyshortcuts as G then letter', () => {
    render(<SidebarNavItem icon={FileText} label="Articles" shortcut="A" active={false} onClick={vi.fn()} />);
    expect(screen.getByRole('button')).toHaveAttribute('aria-keyshortcuts', 'G A');
  });

  it('hides the shortcut chip at rest and reveals it on hover and keyboard focus', () => {
    render(<SidebarNavItem icon={FileText} label="Articles" shortcut="A" active={false} onClick={vi.fn()} />);
    const chip = screen.getByText('A').parentElement as HTMLElement;
    expect(chip).toHaveClass('hidden', 'group-hover:inline-flex', 'group-focus-visible:inline-flex');
  });

  it('renders no chip and no aria-keyshortcuts when the item owns no sequence', () => {
    render(<SidebarNavItem icon={Settings} label="Settings" active={false} onClick={vi.fn()} />);
    expect(screen.getByRole('button')).not.toHaveAttribute('aria-keyshortcuts');
    expect(screen.queryByText('G')).toBeNull();
  });

  it('still marks a shortcut-less item as current', () => {
    render(<SidebarNavItem icon={Settings} label="Settings" active onClick={vi.fn()} />);
    expect(screen.getByRole('button')).toHaveAttribute('aria-current', 'page');
  });

  it('names no sequence while single keys are off', () => {
    setSingleKeys(false);
    render(<SidebarNavItem icon={FileText} label="Articles" shortcut="A" active={false} onClick={vi.fn()} />);
    expect(screen.getByRole('button')).not.toHaveAttribute('aria-keyshortcuts');
    expect(screen.queryByText('G')).toBeNull();
    act(() => setSingleKeys(true));
    expect(screen.getByRole('button')).toHaveAttribute('aria-keyshortcuts', 'G A');
  });
});
