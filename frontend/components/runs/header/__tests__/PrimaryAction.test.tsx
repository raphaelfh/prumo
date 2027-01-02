import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RunHeader } from '@/components/runs/header';
vi.mock('@/lib/copy', () => ({ t: (_n: string, k: string) => k }));

const base = {
  kind: 'extraction' as const, stage: 'extract' as const, isRevision: false,
  role: 'manager' as const, alone: false, isBlind: false, canReveal: false,
  progress: { completed: 3, total: 30 }, reviewers: { count: 0, expected: 0, answered: null, unresolved: 0, toResolve: 0 },
};

describe('RunHeader.PrimaryAction', () => {
  it('labels only the verb and advances when the gate is open', async () => {
    const onAdvance = vi.fn();
    render(<RunHeader value={{ ...base, transition: { to: 'consensus', label: 'Reconcile', gate: { ok: true }, onAdvance } }}>
      <RunHeader.Right><RunHeader.PrimaryAction /></RunHeader.Right>
    </RunHeader>);
    const btn = screen.getByRole('button', { name: 'Reconcile' });
    expect(btn).not.toBeDisabled();
    await userEvent.click(btn);
    expect(onAdvance).toHaveBeenCalledOnce();
  });
  it('a narrow label is for the eye only: the name stays the whole one', () => {
    render(<RunHeader value={{ ...base, transition: { to: 'consensus', label: 'Finish extraction', narrowLabel: 'Finish', gate: { ok: true }, onAdvance: vi.fn() } }}>
      <RunHeader.Right><RunHeader.PrimaryAction /></RunHeader.Right>
    </RunHeader>);
    expect(screen.getByRole('button', { name: 'Finish extraction' })).toBeInTheDocument();
  });
  it('when gated, says the reason in the tooltip and to screen readers, and still runs onAdvance on click', async () => {
    const onAdvance = vi.fn();
    render(<RunHeader value={{ ...base, transition: { to: 'consensus', label: 'Reconcile', gate: { ok: false, reason: 'r' }, onAdvance } }}>
      <RunHeader.Right><RunHeader.PrimaryAction /></RunHeader.Right>
    </RunHeader>);
    const btn = screen.getByRole('button', { name: /Reconcile/ });
    expect(btn).toHaveAttribute('aria-disabled', 'true');
    expect(btn).toHaveAccessibleDescription('r');
    await userEvent.tab();
    expect(btn).toHaveFocus();
    expect(await screen.findByRole('tooltip')).toHaveTextContent('r');
    await userEvent.click(btn);
    expect(onAdvance).toHaveBeenCalledOnce();
  });
  it('renders nothing when there is no transition', () => {
    const { container } = render(<RunHeader value={{ ...base, transition: null }}><RunHeader.Right><RunHeader.PrimaryAction /></RunHeader.Right></RunHeader>);
    expect(container.querySelector('button')).toBeNull();
  });
  it('shows the transition tooltip on focus when provided', async () => {
    render(
      <RunHeader value={{ ...base, transition: { to: 'consensus', label: 'Finish extraction', tooltip: 'Finish extraction and open next', gate: { ok: true }, onAdvance: () => {} } }}>
        <RunHeader.Right><RunHeader.PrimaryAction /></RunHeader.Right>
      </RunHeader>,
    );
    const btn = screen.getByRole('button', { name: 'Finish extraction' });
    await userEvent.tab();
    expect(btn).toHaveFocus();
    // Radix renders tooltip text twice (visible + a11y mirror) — assert ≥1.
    const matches = await screen.findAllByText('Finish extraction and open next');
    expect(matches.length).toBeGreaterThan(0);
  });
});
