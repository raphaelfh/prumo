import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/copy', () => ({ t: (_ns: string, key: string) => key }));

import SectionNavRail from './SectionNavRail';
import { RunEditabilityProvider } from '@/components/runs/RunEditabilityContext';
import { progressOf } from '@/test/helpers/formProgress';

const incomplete = [
  { id: 's1', label: 'Participants', progress: progressOf(1, 3), state: 'in_progress' as const, level: 0 as const },
];
const complete = [
  { id: 's1', label: 'Participants', progress: progressOf(3, 3), state: 'complete' as const, level: 0 as const },
];

describe('SectionNavRail jump-to-next-unfilled', () => {
  it('offers the jump control while required fields remain', () => {
    render(<SectionNavRail items={incomplete} activeId={null} onSelect={vi.fn()} onJumpToNextPending={vi.fn()} />);
    expect(screen.getByRole('button', { name: /sectionNavJumpNext/ })).toBeInTheDocument();
  });

  it('invokes the callback on click', async () => {
    const onJump = vi.fn();
    render(<SectionNavRail items={incomplete} activeId={null} onSelect={vi.fn()} onJumpToNextPending={onJump} />);
    await userEvent.click(screen.getByRole('button', { name: /sectionNavJumpNext/ }));
    expect(onJump).toHaveBeenCalledTimes(1);
  });

  it('stays while an optional question is empty, and goes when there is nowhere to go', () => {
    const { rerender } = render(<SectionNavRail items={complete} activeId={null} onSelect={vi.fn()} onJumpToNextPending={vi.fn()} />);
    expect(screen.getByRole('button', { name: /sectionNavJumpNext/ })).toBeEnabled();
    rerender(<SectionNavRail items={complete} activeId={null} onSelect={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /sectionNavJumpNext/ })).not.toBeInTheDocument();
  });

  it('hides the jump control on a read-only run', () => {
    render(
      <RunEditabilityProvider stage="finalized">
        <SectionNavRail items={incomplete} activeId={null} onSelect={vi.fn()} onJumpToNextPending={vi.fn()} />
      </RunEditabilityProvider>,
    );
    expect(screen.queryByRole('button', { name: /sectionNavJumpNext/ })).not.toBeInTheDocument();
  });

  it('omits the control entirely when no handler is wired', () => {
    render(<SectionNavRail items={incomplete} activeId={null} onSelect={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /sectionNavJumpNext/ })).not.toBeInTheDocument();
  });

  it('keeps the jump control in compact mode as an icon-only button', async () => {
    const onJump = vi.fn();
    render(
      <SectionNavRail compact items={incomplete} activeId={null} onSelect={vi.fn()} onJumpToNextPending={onJump} />,
    );
    const jump = screen.getByRole('button', { name: /sectionNavJumpNext/ });
    expect(jump).toHaveAttribute('aria-keyshortcuts', 'Control+Enter');
    await userEvent.click(jump);
    expect(onJump).toHaveBeenCalledTimes(1);
  });

  it('announces the chord SectionNavLayout binds', () => {
    render(<SectionNavRail items={incomplete} activeId={null} onSelect={vi.fn()} onJumpToNextPending={vi.fn()} />);
    // jsdom is not macOS, so `mod` announces as Control.
    expect(screen.getByRole('button', { name: /sectionNavJumpNext/ })).toHaveAttribute('aria-keyshortcuts', 'Control+Enter');
  });

  it('hides the jump control in compact mode on a read-only run', () => {
    render(
      <RunEditabilityProvider stage="finalized">
        <SectionNavRail compact items={incomplete} activeId={null} onSelect={vi.fn()} onJumpToNextPending={vi.fn()} />
      </RunEditabilityProvider>,
    );
    expect(screen.getByRole('button', { name: 'Participants 1/3' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /sectionNavJumpNext/ })).not.toBeInTheDocument();
  });
});
