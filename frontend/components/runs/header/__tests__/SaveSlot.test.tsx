import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { SaveSlot } from '@/components/runs/header/SaveSlot';
vi.mock('@/lib/copy', () => ({ t: (_n: string, k: string) => k }));

const noop = () => {};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('SaveSlot (transient)', () => {
  it('shows Saving… while saving', () => {
    render(<SaveSlot onRetry={noop} state="saving" lastSavedAt={null} />);
    expect(screen.getByText('saving')).toBeInTheDocument();
  });
  it('shows Saved then fades it out', () => {
    render(<SaveSlot onRetry={noop} state="saved" lastSavedAt={new Date(0)} />);
    expect(screen.getByText('saved')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(2500); });
    expect(screen.queryByText('saved')).toBeNull();
  });
  it('keeps "Not saved" visible, with a button that tries again', () => {
    const onRetry = vi.fn();
    render(<SaveSlot onRetry={onRetry} state="error" lastSavedAt={null} />);
    act(() => { vi.advanceTimersByTime(5000); });
    expect(screen.getByText('saveFailed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'saveRetry' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
  it('offers no retry while nothing failed', () => {
    render(<SaveSlot onRetry={noop} state="saving" lastSavedAt={null} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
  it('renders nothing when hidden', () => {
    const { container } = render(<SaveSlot onRetry={noop} state="saved" lastSavedAt={null} hidden />);
    expect(container.firstChild).toBeNull();
  });
});
